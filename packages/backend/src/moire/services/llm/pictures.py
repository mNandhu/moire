"""Images the user adds to a conversation that aren't in the library: pasted,
dropped or picked (docs/dev/llm-integration-plan.md, "Images of your own").

:func:`prepare` makes any image a small WebP with nothing but its pixels,
named by its content, and keeps nothing. The browser holds it, and sends it
with each request that shows it to the model (:func:`checked`,
:func:`attach`): a private turn's image goes no further than that.

Only an image a turn saved on the server names is kept here (:func:`keep`),
and only while one does (:func:`settle`): the turn is written first, so what
the server refuses of a conversation decides its images too.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import io
import logging
import re
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

import sqlalchemy as sa
from PIL import Image, ImageOps, UnidentifiedImageError

from ...core.config import settings
from ...database import schema as t
from ...database.db import async_conn
from ..library import storage_fs
from . import client, feedback, memory

log = logging.getLogger(__name__)
_P = t.conversation_parts

#: The largest file taken.
MAX_BYTES = 25_000_000
#: The most pixels decoded (a JPEG's as it is read, already scaled down).
MAX_PIXELS = 64_000_000
#: The largest a prepared one can be: far past what :func:`prepare` makes.
MAX_PREPARED = 2_000_000
#: By what the file holds, never by its name.
FORMATS = ("PNG", "JPEG", "WEBP", "GIF", "BMP", "AVIF")
_QUALITY = 85
#: The most images one message takes (``MAX_ATTACHED`` in the frontend).
MAX_ATTACHED = 6
_ID = re.compile(r"[0-9a-f]{32}")

#: Said with the image, in place of what a library one says of its prompt.
NOTE = (
    "The user attached this image to the message as their own reference. It is "
    "from outside the library and was not made by this recipe: it has no prompt, "
    "and what it shows is not a fault to fix. Use it only for what the request "
    "asks of it."
)

#: The same for several.
NOTE_MANY = (
    "The user attached these {n} images to the message as their own references. "
    "They were not made by this recipe, and what they show is not a fault to fix. "
    "They may show one subject several times, or a different thing each: the "
    "request says what to take from them. Use them only for that."
)

# A file is written, or dropped as unused, one at a time: neither acts on a
# look at the turns the other has made stale.
_files = asyncio.Lock()


class BadPicture(ValueError):
    """Not an image that can be used: says why, for the user."""


class TooBig(BadPicture):
    pass


def is_id(x: Any) -> bool:
    return isinstance(x, str) and _ID.fullmatch(x) is not None


def id_of(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:32]


def prepare(raw: bytes) -> bytes:
    """``raw``, an image file, as the model is shown one: upright, scaled to
    the thumbnails' size, its first frame alone, on white where it was
    transparent, and nothing else the file said."""
    if len(raw) > MAX_BYTES:
        raise TooBig(f"That image is over {MAX_BYTES // 1_000_000} MB.")
    size = max(16, settings.thumb_max_size)
    try:
        with Image.open(io.BytesIO(raw), formats=FORMATS) as img:
            img.draft("RGB", (size, size))
            if img.width * img.height > MAX_PIXELS:
                raise TooBig("That image has too many pixels. Scale it down first.")
            img = ImageOps.exif_transpose(img)
            img.thumbnail((size, size))
            rgba = img.convert("RGBA")
    except BadPicture:
        raise
    except Image.DecompressionBombError as e:
        raise TooBig("That image has too many pixels. Scale it down first.") from e
    except UnidentifiedImageError as e:
        raise BadPicture(
            "That isn’t an image Moiré can read. Use PNG, JPEG, WebP, GIF, BMP or AVIF."
        ) from e
    except Exception as e:  # a damaged file fails in any of a decoder's ways
        raise BadPicture("That image is damaged and can’t be read.") from e
    # Painted on a new one: nothing the file carried comes along.
    clean = Image.new("RGB", rgba.size, "white")
    clean.paste(rgba, mask=rgba.getchannel("A"))
    buf = io.BytesIO()
    clean.save(buf, format="WEBP", quality=_QUALITY)
    return buf.getvalue()


def checked(data: bytes) -> bytes:
    """``data`` if it is what :func:`prepare` makes (one plain WebP frame,
    no metadata, small), left as it is so that its id holds."""
    n = len(data)
    chunk = int.from_bytes(data[16:20], "little")
    if (
        n > MAX_PREPARED
        or data[:4] != b"RIFF"
        or data[8:16] != b"WEBPVP8 "
        or int.from_bytes(data[4:8], "little") + 8 != n
        or 20 + chunk + chunk % 2 != n
    ):
        raise BadPicture("That image can’t be used. Add it again.")
    try:
        with Image.open(io.BytesIO(data), formats=("WEBP",)) as img:
            side = max(img.size)
            if side <= max(2048, settings.thumb_max_size):
                img.load()
                return data
    except Exception as e:
        raise BadPicture("That image is damaged and can’t be read.") from e
    raise TooBig("That image is too large. Add it again.")


def decoded(text: str) -> bytes:
    """The prepared image a request carries as base64."""
    try:
        return checked(base64.b64decode(text, validate=True))
    except binascii.Error as e:
        raise BadPicture("That image can’t be used. Add it again.") from e


async def attach(
    cfg: client.LlmConfig,
    images: Sequence[bytes | str],
    vision: bool,
    also: Callable[[], Awaitable[None]] | None,
) -> tuple[list[dict[str, Any]], Callable[[], Awaitable[None]]]:
    """The message parts that show ``images`` (each the bytes of one of the
    user's own, or a library image's id) to the model, and the check to run
    before each send (``also``, the memory's own, with it). The user's
    choice of whether pictures go to this kind of provider holds for these
    too, but nothing is left out in silence."""
    ctx = memory.Context(hosted=client.hosted(cfg.provider))
    library = [x for x in dict.fromkeys(images) if isinstance(x, str)]

    async def allowed() -> bool:
        side = "hosted" if ctx.hosted else "local"
        return (await memory.get_settings())[f"pixels_{side}"]

    if not vision:
        raise client.LlmError("The selected model cannot see images.")
    if not await allowed():
        raise client.LlmError(
            "Sending images to this provider is off (Settings, LLM, Memory)."
        )
    if library and await memory.attachable(library, ctx) != library:
        raise client.CannotAttach(
            "An attached image is no longer here. Remove it, or add it again."
        )
    shown = [x if isinstance(x, bytes) else await thumbnail(x) for x in images]
    if None in shown:
        raise client.CannotAttach(
            "An attached image is still being scanned. Try again in a moment."
        )

    async def check() -> None:
        if also:
            await also()
        gone = library and await memory.attachable(library, ctx) != library
        if gone or not await allowed() or client.config() != cfg:
            raise client.ContextChanged(
                "The model or its image sharing changed. Send the turn again."
            )

    parts: list[dict[str, Any]] = []
    for i, data in enumerate(shown, 1):
        if len(shown) > 1:
            parts.append({"type": "text", "text": f"Attached image {i}:"})
        parts.append(client.image_part(data, "image/webp"))
    note = NOTE if len(shown) == 1 else NOTE_MANY.format(n=len(shown))
    return [*parts, {"type": "text", "text": note}], check


async def thumbnail(image_id: str) -> bytes | None:
    """A library image as it is sent: its thumbnail, None without one."""
    row = await feedback.find_image(image_id, ["thumb_key"])
    shot = await feedback.thumbnail_snapshot(row.get("thumb_key") if row else None)
    return shot[1] if shot else None


# --- Kept with a conversation -------------------------------------------------


def attachments(turn: Any) -> list[Any]:
    """What a saved turn has attached, its own and that of the earlier turn
    it keeps for taking it back. Pure."""
    if not isinstance(turn, dict):
        return []
    before = turn.get("reopens")
    held = attachments(before.get("turn")) if isinstance(before, dict) else []
    own = turn.get("attachments")
    if own is None:
        # A turn from when a message took one image.
        own = [turn["attachment"]] if "attachment" in turn else []
    return [*(own if isinstance(own, list) else [own]), *held]


def named(turn: Any) -> set[str]:
    return {
        a["picture"]
        for a in attachments(turn)
        if isinstance(a, dict) and is_id(a.get("picture"))
    }


async def _in_use(key: str) -> set[str]:
    """Those a turn of ``key`` names, and those its runs work towards."""
    q = sa.select(_P.c.data).where(
        _P.c.conversation_id == key,
        _P.c.part.like("turn:%"),
        sa.func.instr(_P.c.data, '"picture"') > 0,
    )
    runs = sa.select(t.runs.c.plan).where(t.runs.c.thread_key == key)
    async with async_conn() as conn:
        rows = (await conn.execute(q)).scalars().all()
        plans = (await conn.execute(runs)).scalars().all()
    held = {r.get("picture") for p in plans for r in p.get("references") or []}
    if starting := _held.get(key):
        starting -= held
        held |= starting
    return {i for data in rows for i in named(data)} | (held - {None})


async def missing(key: str) -> list[str]:
    """The images conversation ``key`` names that aren't here: a browser that
    has one sends it."""
    used = await _in_use(key)
    if not used:
        return []
    return sorted(used - await asyncio.to_thread(storage_fs.chat_images, key))


async def settle(key: str) -> list[str]:
    """Drops the images of ``key`` no turn names any more; the ones named
    but not here."""
    async with _files:
        have = await asyncio.to_thread(storage_fs.chat_images, key)
        used = await _in_use(key)
        await asyncio.to_thread(storage_fs.drop_chat_images, key, have - used)
    return sorted(used - have)


async def keep(key: str, picture: str, data: bytes) -> bool:
    """Keeps ``data`` as image ``picture`` of ``key``. False when no turn
    here names it: then it isn't the server's to have."""
    if not is_id(picture) or id_of(data) != picture:
        raise BadPicture("That image isn’t the one it says it is.")
    async with _files:
        if picture not in await _in_use(key):
            return False
        await asyncio.to_thread(storage_fs.put_chat_image, key, picture, data)
    return True


#: Written for a run about to start, which isn't in the database yet.
_held: dict[str, set[str]] = {}


async def hold(key: str, data: bytes) -> str:
    """Keeps ``data`` for a run of ``key`` that is about to start; its id.
    Left without one, it goes with the next start of the app."""
    picture = id_of(data)
    async with _files:
        _held.setdefault(key, set()).add(picture)
        await asyncio.to_thread(storage_fs.put_chat_image, key, picture, data)
    return picture


async def let_go(key: str) -> None:
    """Drops all of ``key``'s images: its conversation was deleted."""
    async with _files:
        _held.pop(key, None)
    await settle(key)


async def sweep() -> None:
    """Drops what a stop between a write and its cleanup left behind."""
    for key in await asyncio.to_thread(storage_fs.chats_with_images):
        await settle(key)
