"""Finding the face in a character's avatar, so it can be cropped to it.

The detector is a small YOLOv8 face model trained on anime art
(``deepghs/anime_face_detection``, MIT), shipped as ONNX so it runs on the
onnxruntime the tagger already uses: about 12 MB and 0.15 s an image on CPU.
It is optional. Nothing downloads until the user asks (Settings > Characters);
without it avatars keep their default framing.

It runs only on avatar images (a character's cover), in a background worker
off the event loop (:mod:`face_worker`), and keeps what it found in ``image_faces``: one row per
image, a NULL ``conf`` for "ran, no face". Several faces in one image: the
largest of the confident ones wins; telling which face is the character would
need recognition, so a hand-set centre on the character page is the fix.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
from collections.abc import Callable
from typing import Any

import numpy as np
import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from ...database.db import async_conn, async_tx
from ...database import schema as t
from ..library import storage_fs
from ..tags.image_tags import find_image
from .optional_model import OptionalModel, open_session
from .tagger_download import ModelDownloadState, RemoteFile, hf_url

logger = logging.getLogger("moire.faces")

REPO = "deepghs/anime_face_detection"
VARIANT = "face_detect_v1.4_n"
MODEL = f"{REPO}:{VARIANT}"
INPUT = 640
# Faces this close to the most confident one compete on size.
NEAR_BEST = 0.6


# --- Model files ---------------------------------------------------------------


def files(cache_dir: str) -> list[RemoteFile]:
    folder = os.path.join(cache_dir, REPO.replace("/", "_"), VARIANT)
    return [
        RemoteFile(name, hf_url(REPO, f"{VARIANT}/{name}"), os.path.join(folder, name))
        for name in ("model.onnx", "threshold.json")
    ]


def _load(files: list[RemoteFile]) -> tuple[Any, float]:
    """Its session and the confidence a face starts at."""
    onnx, threshold = files
    with open(threshold.dst_path, encoding="utf-8") as f:
        return open_session(onnx), float(json.load(f)["threshold"])


class _FaceModel(OptionalModel):
    async def start_download(
        self, on_done: Callable[[], None] | None = None
    ) -> ModelDownloadState:
        """Once it is on disk every avatar is queued (``face_worker``)."""
        from .face_worker import get_face_worker  # imports this module

        on_done = on_done or get_face_worker().start_avatars
        st = await super().start_download(on_done)
        if st.status == "done":
            # Already on disk: no download ran to say so.
            on_done()
        return st

    async def status(self) -> dict[str, Any]:
        """And how many images wait. Only reads: avatars are queued by
        ``face_worker``."""
        from .face_worker import get_face_worker  # imports this module

        return {**await super().status(), "pending": get_face_worker().pending}


model = _FaceModel(
    MODEL, kind="face_download", setting="face_detect", files=files, load=_load
)


# --- Inference (pure parts first) ---------------------------------------------


def letterbox(w: int, h: int, size: int = INPUT) -> tuple[float, int, int, int, int]:
    """Scale and padding to fit a ``w`` x ``h`` image in a ``size`` square:
    ``(ratio, new_w, new_h, pad_x, pad_y)``. Pure."""
    r = size / max(w, h)
    nw, nh = round(w * r), round(h * r)
    return r, nw, nh, (size - nw) // 2, (size - nh) // 2


def boxes(
    out: np.ndarray, threshold: float, w: int, h: int, size: int = INPUT
) -> list[tuple[float, float, float, float, float]]:
    """Faces from the model's raw output (``(5, N)`` or ``(N, 5)``: centre x,
    centre y, width, height, confidence, in letterbox pixels) as
    ``(cx, cy, bw, bh, conf)`` fractions of the image. Overlapping boxes keep
    the most confident. Pure."""
    rows = out if out.shape[-1] == 5 else out.T
    rows = rows[rows[:, 4] >= threshold]
    r, _, _, px, py = letterbox(w, h, size)
    found: list[tuple[float, float, float, float, float]] = []
    for cx, cy, bw, bh, conf in rows[np.argsort(-rows[:, 4])]:
        face = (
            float((cx - px) / r / w),
            float((cy - py) / r / h),
            float(bw / r / w),
            float(bh / r / h),
            float(conf),
        )
        if all(not _overlaps(face, other) for other in found):
            found.append(face)
    return found


def _overlaps(a, b) -> bool:
    return abs(a[0] - b[0]) < (a[2] + b[2]) / 2 and abs(a[1] - b[1]) < (a[3] + b[3]) / 2


def pick(faces: list[tuple[float, float, float, float, float]]):
    """The avatar's face: the largest of those near the best confidence."""
    if not faces:
        return None
    best = max(f[4] for f in faces)
    return max(
        (f for f in faces if f[4] >= best * NEAR_BEST), key=lambda f: f[2] * f[3]
    )


def detect(image_path: str, cache_dir: str):
    """The avatar face in an image file, ``(cx, cy, w, h, conf)`` fractions,
    or ``None``. Blocking: run it in a thread."""
    from PIL import Image

    sess, threshold = model.loaded(cache_dir)
    with Image.open(image_path) as img:
        img = img.convert("RGB")
        w, h = img.size
        _, nw, nh, px, py = letterbox(w, h)
        canvas = Image.new("RGB", (INPUT, INPUT), (114, 114, 114))
        canvas.paste(img.resize((nw, nh), Image.Resampling.BILINEAR), (px, py))
    x = np.asarray(canvas, dtype=np.float32).transpose(2, 0, 1)[None] / 255.0
    out = sess.run(None, {sess.get_inputs()[0].name: x})[0][0]
    return pick(boxes(out, threshold, w, h))


# --- What was found -------------------------------------------------------------


def _current():
    """Face rows still true of their image: this model, this file."""
    f, im = t.image_faces, t.images
    return f.join(
        im,
        sa.and_(
            im.c._id == f.c.image_id,
            f.c.model == MODEL,
            sa.or_(
                im.c.mtime == f.c.mtime,
                sa.and_(im.c.mtime.is_(None), f.c.mtime.is_(None)),
            ),
        ),
    )


async def faces_for(
    image_ids: list[str],
) -> dict[str, tuple[float, float, float, float]]:
    """The faces already found for ``image_ids`` (none for no face)."""
    ids = [i for i in image_ids if i]
    if not ids:
        return {}
    f = t.image_faces
    async with async_conn() as conn:
        rows = (
            await conn.execute(
                sa.select(f.c.image_id, f.c.cx, f.c.cy, f.c.w, f.c.h)
                .select_from(_current())
                .where(f.c.image_id.in_(ids), f.c.conf.isnot(None))
            )
        ).fetchall()
    return {r.image_id: (r.cx, r.cy, r.w, r.h) for r in rows}


async def face_of(image_id: str) -> dict[str, Any] | None:
    """``{face, aspect}`` of one image (:func:`detect_now` first), or None
    when there's no such image."""
    shape = await find_image(image_id, ["width", "height"])
    if shape is None:
        return None
    image_id = shape["_id"]
    await detect_now(image_id)
    face = (await faces_for([image_id])).get(image_id) if await model.ready() else None
    w, h = shape["width"], shape["height"]
    return {"face": list(face) if face else None, "aspect": w / h if w and h else None}


async def unchecked(image_ids: list[str]) -> list[str]:
    f = t.image_faces
    async with async_conn() as conn:
        done = set(
            (
                await conn.execute(
                    sa.select(f.c.image_id)
                    .select_from(_current())
                    .where(f.c.image_id.in_(image_ids))
                )
            ).scalars()
        )
    return [i for i in image_ids if i not in done]


async def detect_now(image_id: str) -> None:
    """Look at one image before answering (a newly pinned avatar). Never
    fails the caller: a failure is logged and stored as no face."""
    if await model.ready() and await unchecked([image_id]):
        await detect_and_store(image_id, await model.cache_dir())


async def detect_and_store(image_id: str, cache_dir: str) -> None:
    """Look at one image and remember the answer at once (:func:`look`,
    :func:`store`)."""
    row = await look(image_id, cache_dir)
    if row is not None:
        await store([row])


_FACE_COLUMNS = ("cx", "cy", "w", "h", "conf", "model", "mtime")


async def look(image_id: str, cache_dir: str) -> dict[str, Any] | None:
    """Look at one image: its ``image_faces`` row to :func:`store`, or None
    if the image is gone. An image that can't be read, or makes the model
    fail, gets a no-face row, so it isn't tried again until its file
    changes."""
    async with async_conn() as conn:
        row = (
            await conn.execute(
                sa.select(t.images.c.thumb_key, t.images.c.mtime).where(
                    t.images.c._id == image_id
                )
            )
        ).first()
    if row is None:
        return
    path = storage_fs.thumb_path(row.thumb_key) if row.thumb_key else None
    face = None
    if path is not None:
        try:
            face = await asyncio.to_thread(detect, str(path), cache_dir)
        except Exception:
            logger.exception("Face detection failed for %s", image_id)
    return {
        "image_id": image_id,
        **dict(zip(("cx", "cy", "w", "h", "conf"), face or (None,) * 5)),
        "model": MODEL,
        "mtime": row.mtime,
    }


async def store(rows: list[dict[str, Any]]) -> None:
    """Remember what :func:`look` found, a batch in one transaction (the
    worker's: one short hold of the writer slot for several images, not one
    each). An image deleted since it was looked at is left out."""
    if not rows:
        return
    async with async_tx() as conn:
        ids = [r["image_id"] for r in rows]
        alive = set(
            (
                await conn.execute(
                    sa.select(t.images.c._id).where(t.images.c._id.in_(ids))
                )
            ).scalars()
        )
        rows = [r for r in rows if r["image_id"] in alive]
        if not rows:
            return
        stmt = sqlite_insert(t.image_faces)
        await conn.execute(
            stmt.on_conflict_do_update(
                index_elements=[t.image_faces.c.image_id],
                set_={c: stmt.excluded[c] for c in _FACE_COLUMNS},
            ),
            rows,
        )
