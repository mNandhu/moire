from __future__ import annotations

import os
import shutil
import stat
import threading
import uuid
from io import BytesIO
from pathlib import Path

from PIL import Image as PILImage

from ...core.config import settings

# The small copy's short side: enough for a crop-filled preview of ~100px at
# 2x pixel density, a fraction of the full thumbnail's bytes.
SMALL_SIDE = 256
_SMALL_QUALITY = 80


def _root() -> Path:
    return settings.thumb_root_path


def ensure_thumb_root() -> None:
    """Create the thumbnail root dir. Run at startup (lifespan)."""
    _root().mkdir(parents=True, exist_ok=True)


def _safe_path(key: str) -> Path:
    """Resolve a thumb key to an absolute path, guarding against traversal.

    ``key`` is DB-controlled today, but this assertion keeps a malformed or
    hostile ``thumb_key`` from escaping ``thumb_root``.
    """
    if not key or not key.strip("/"):
        # Empty/`/`-only key would resolve to the root itself; refuse, so a
        # future caller can't trigger `rmtree(root)` and wipe the whole store.
        raise ValueError(f"empty thumb key: {key!r}")
    root = _root().resolve()
    p = (root / key).resolve()
    if root not in p.parents:
        raise ValueError(f"thumb key escapes root: {key!r}")
    return p


def put_thumb(library_id: str, image_id: str, data: bytes) -> str:
    """Write thumbnail bytes to disk atomically; returns the object key.

    The image id is ``{library_id}:{relpath}``; the ``:`` separator was fine for
    the old MinIO object store but is reserved on Windows (the NTFS Alternate-
    Data-Stream separator), so it's replaced here. The key is `thumb_key(image_id)`,
    the one formula: readers that only have an id (thumb URLs) derive the same
    key, and the stored `thumb_key` is that literal on-disk path.
    """
    if image_id.split(":", 1)[0] != library_id:
        raise ValueError(f"image {image_id!r} is not in library {library_id!r}")
    key = thumb_key(image_id)
    dst = _safe_path(key)
    try:
        # A rescan that makes the same bytes leaves the file, so its mtime
        # (and the thumbnail's versioned URL) stays put.
        if dst.stat().st_size == len(data) and dst.read_bytes() == data:
            return key
    except FileNotFoundError:
        pass
    _write_atomic(dst, data)
    _forget(key)
    # A rescan rewrites the thumbnail: its small copy is remade on next ask.
    _safe_path(small_key(key)).unlink(missing_ok=True)
    return key


def thumb_key(image_id: str) -> str:
    """The key `put_thumb` writes an image's thumbnail under."""
    return f"{image_id.split(':', 1)[0]}/{image_id}.webp".replace(":", "_")


def _write_atomic(dst: Path, data: bytes, mtime_ns: int | None = None) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    # Temp file in the SAME dir → same filesystem → os.replace is atomic. Unique
    # per write: two requests may make the same small copy at once.
    tmp = dst.with_name(f"{dst.name}.tmp.{os.getpid()}.{uuid.uuid4().hex}")
    try:
        tmp.write_bytes(data)
        if mtime_ns is not None:
            os.utime(tmp, ns=(mtime_ns, mtime_ns))
        os.replace(tmp, dst)
    finally:
        tmp.unlink(missing_ok=True)


def small_key(key: str) -> str:
    """Where a thumbnail's small copy lives: beside it, so `delete_by_prefix`
    takes both. Thumb keys end `.<image ext>.webp`, so `.small.webp` can't be
    another image's key."""
    return f"{key.removesuffix('.webp')}.small.webp"


def thumb_path(key: str) -> Path | None:
    """Return the on-disk path for a thumb key, or None if it doesn't exist."""
    p = _safe_path(key)
    return p if p.is_file() else None


# Thumbnails Pillow couldn't read, by key, with the thumbnail's mtime then:
# served as themselves without another try until the thumbnail changes.
_unreadable: dict[str, int] = {}


def _lexical_path(key: str) -> str:
    """The file path of a thumb key, refusing any that leave the root."""
    root = os.path.abspath(_root())
    p = os.path.normpath(os.path.join(root, key))
    if not key.strip("/") or not p.startswith(root + os.sep):
        raise ValueError(f"thumb key escapes root: {key!r}")
    return p


# Each thumbnail's (mtime_ns, size) as last seen, or None for no file, by
# root and key: a list of thumbnail URLs (a feed page, the Tags page's ~5k
# covers) would otherwise stat every file, every time, and build its path,
# which costs more than the stat. Only this module writes thumbnails, and
# every write or delete drops its entry (`_forget`); a stat that a write
# overlapped is not kept. A thumbnail changed behind the app's back keeps
# its old URL until a restart. Relies on the GIL for lock-free reads.
_stamps: dict[tuple[str, str], tuple[int, int] | None] = {}
_STAMPS_MAX = 200_000
_stamps_lock = threading.Lock()
_writes = 0


def stamp_root() -> str:
    """The root `thumb_stamp` keys by: resolve it once per list, not per row."""
    return os.path.abspath(_root())


def _forget(key: str | None = None) -> None:
    """Drop one thumbnail's stamp, or every stamp (None), after it changed on
    disk."""
    global _writes
    slot = None if key is None else (stamp_root(), key)
    with _stamps_lock:
        _writes += 1
        if slot is None:
            _stamps.clear()
        else:
            _stamps.pop(slot, None)


def thumb_stamp(key: str, root: str | None = None) -> tuple[int, int] | None:
    """The thumbnail file's (mtime_ns, size), or None if it isn't on disk.
    Run for every thumbnail URL in a list (pass `stamp_root()` as `root`),
    so a file already seen isn't stat'ed again, and the traversal guard is
    lexical (`resolve()` walks each path component and costs ~15x the
    stat)."""
    slot = (root or stamp_root(), key)
    try:
        return _stamps[slot]
    except KeyError:
        pass
    seen = _writes
    try:
        st = os.stat(_lexical_path(key))
        got: tuple[int, int] | None = (st.st_mtime_ns, st.st_size)
    except FileNotFoundError:
        got = None
    with _stamps_lock:
        if seen == _writes:
            if len(_stamps) >= _STAMPS_MAX:
                # Oldest half out (dicts keep insertion order).
                for old in list(_stamps)[: _STAMPS_MAX // 2]:
                    del _stamps[old]
            _stamps[slot] = got
    return got


def read_thumb(
    key: str, limit: int, need_body=None
) -> tuple[os.stat_result, bytes | None] | None:
    """Stat a thumbnail and read its bytes in one go, for a caller that runs
    this in a single worker thread. The bytes are None when `need_body(stat)`
    says they aren't wanted (a 304). None when this can't serve it: missing,
    not a regular file, over `limit`, or a key that is not a plain path under
    the root. The key may come from a URL's id, so a `..` part is refused as
    well as an escape, in either slash (Windows treats both as separators),
    and no such key is ever an error: the caller falls back to the DB's key."""
    if ".." in key.replace("\\", "/").split("/"):
        return None
    try:
        # O_BINARY: without it Windows reads in text mode and mangles the bytes.
        fd = os.open(_lexical_path(key), os.O_RDONLY | getattr(os, "O_BINARY", 0))
    except (OSError, ValueError):
        return None
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            return None
        if st.st_size > limit:
            return None
        if need_body is not None and not need_body(st):
            return st, None
        chunks = []
        while chunk := os.read(fd, 1 << 20):
            chunks.append(chunk)
        return st, b"".join(chunks)
    finally:
        os.close(fd)


def small_thumb_path(key: str) -> Path | None:
    """The small copy of a thumbnail, for postage-stamp previews: made from the
    thumbnail on first ask, and again when the thumbnail changes. The thumbnail
    itself when it is already that small or can't be read; None if it isn't on
    disk. Raises only when the copy can't be written."""
    src = thumb_path(key)
    if src is None:
        return None
    made = src.stat().st_mtime_ns
    dst = _safe_path(small_key(key))
    # The copy carries the thumbnail's mtime: a copy made from an older
    # thumbnail (one a rescan replaced mid-encode) never matches.
    try:
        if dst.stat().st_mtime_ns == made:
            return dst
    except FileNotFoundError:
        pass
    if _unreadable.get(key) == made:
        return src
    try:
        with PILImage.open(src) as img:
            w, h = img.size
            if min(w, h) <= SMALL_SIDE:
                return src
            scale = SMALL_SIDE / min(w, h)
            img.thumbnail((round(w * scale), round(h * scale)))
            buf = BytesIO()
            img.save(buf, format="WEBP", quality=_SMALL_QUALITY)
    except (OSError, ValueError, SyntaxError):
        if len(_unreadable) > 10_000:
            _unreadable.clear()
        _unreadable[key] = made
        return src
    _write_atomic(dst, buf.getvalue(), mtime_ns=made)
    return dst


def delete_thumb(key: str) -> None:
    """Delete a single thumbnail file and its small copy (best-effort)."""
    _safe_path(key).unlink(missing_ok=True)
    _forget(key)
    _safe_path(small_key(key)).unlink(missing_ok=True)


def delete_by_prefix(prefix: str) -> None:
    """Delete all thumbnails under a prefix (e.g. `library_id/`)."""
    target = _safe_path(prefix.rstrip("/"))
    shutil.rmtree(target, ignore_errors=True)
    _forget()


# Images added to a conversation (services/llm/pictures.py), by conversation
# and content id. Beside the libraries' folders, which are named by generated
# hex ids, so none is called this. Not thumbnails: no small copy, no stamp.
_CHATS = "_conversations"


def _chat_image_key(chat: str, image: str) -> str:
    return f"{_CHATS}/{chat}/{image}.webp"


def put_chat_image(chat: str, image: str, data: bytes) -> None:
    _write_atomic(_safe_path(_chat_image_key(chat, image)), data)


def chat_image_path(chat: str, image: str) -> Path | None:
    return thumb_path(_chat_image_key(chat, image))


def chat_images(chat: str) -> set[str]:
    """The ids of the images kept for a conversation."""
    folder = _safe_path(f"{_CHATS}/{chat}")
    return {p.stem for p in folder.glob("*.webp")} if folder.is_dir() else set()


def chats_with_images() -> list[str]:
    folder = _safe_path(_CHATS)
    return [p.name for p in folder.iterdir() if p.is_dir()] if folder.is_dir() else []


def drop_chat_images(chat: str, images: set[str]) -> None:
    """Deletes these images of a conversation, with any write a stop cut off,
    and its folder once empty."""
    folder = _safe_path(f"{_CHATS}/{chat}")
    if not folder.is_dir():
        return
    for half in folder.glob("*.tmp.*"):
        half.unlink(missing_ok=True)
    for image in images:
        _safe_path(_chat_image_key(chat, image)).unlink(missing_ok=True)
    try:
        folder.rmdir()
    except OSError:
        pass  # Others are still there.


# The pictures characters with no images yet were made from
# (services/characters/picture.py), by a generated id. As with _CHATS.
_CHARACTERS = "_characters"


def put_character_picture(picture: str, data: bytes) -> None:
    _write_atomic(_safe_path(f"{_CHARACTERS}/{picture}.webp"), data)


def character_picture_path(picture: str) -> Path | None:
    return thumb_path(f"{_CHARACTERS}/{picture}.webp")


def keep_character_pictures(used: set[str]) -> None:
    """Deletes every character picture but ``used``, with any write a stop
    cut off."""
    folder = _safe_path(_CHARACTERS)
    for p in folder.iterdir() if folder.is_dir() else ():
        if p.name.removesuffix(".webp") not in used:
            p.unlink(missing_ok=True)
