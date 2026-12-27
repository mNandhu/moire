"""Finding the outline of a thing in a picture from a rough box around it, so
AI insights can lift it off the picture instead of framing it.

The model is MobileSAM (MIT) as ONNX (``Acly/MobileSAM``), on the onnxruntime
the tagger already uses: about 45 MB, on the CPU. Reading the picture is most
of the work, each box after that little. It is optional, like the face
detector (:mod:`face_detect`): nothing downloads until the user asks (setup,
or Settings > Tagging), and without it insights light a soft window instead.

It knows shapes, not names: handed a box, it returns the most object-like
thing in it with a score of its own. Low scores are mostly boxes with no
object (a smile) or in the wrong place, so those count as no outline.
"""

from __future__ import annotations

import asyncio
import base64
import io
import logging
import os
from typing import Any

import numpy as np

from .optional_model import OptionalModel
from .tagger_download import RemoteFile, hf_url

logger = logging.getLogger("moire.outlines")

REPO = "Acly/MobileSAM"
MODEL = REPO
ENCODER = "mobile_sam_image_encoder.onnx"
DECODER = "sam_mask_decoder_multi.onnx"
#: The encoder's square: the picture's long side is scaled to it.
INPUT = 1024
#: Under this score of the model's own there is no clean outline.
MIN_SCORE = 0.9
#: A part this much smaller than the largest is a speck.
SPECK = 0.12
#: A gap this much smaller than the rest of the picture is a pinhole.
PINHOLE = 0.002
#: How far the model's jagged edge is smoothed, in pixels of :data:`INPUT`.
SMOOTH = 2.5
#: Kept loaded this long after the last picture.
IDLE_SECONDS = 60

Box = list[float]


# --- Model files ---------------------------------------------------------------


def files(cache_dir: str) -> list[RemoteFile]:
    folder = os.path.join(cache_dir, REPO.replace("/", "_"))
    return [
        RemoteFile(name, hf_url(REPO, name), os.path.join(folder, name), size)
        for name, size in ((ENCODER, 28_157_093), (DECODER, 16_496_559))
    ]


model = OptionalModel(
    MODEL,
    kind="outline_download",
    setting="insight_outlines",
    files=files,
    idle_seconds=IDLE_SECONDS,
)


# --- Inference (pure parts first) ---------------------------------------------


def large_parts(mask: np.ndarray, share: float) -> np.ndarray:
    """The parts of ``mask`` (bool; joined through sides or corners) at least
    ``share`` of the largest one's size. Pure."""
    # Runs of set pixels, row by row; runs that touch in the next row join.
    parent: list[int] = []

    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    runs: list[tuple[int, int, int]] = []
    above: range = range(0)
    for y, row in enumerate(mask):
        edges = np.flatnonzero(np.diff(row.astype(np.int8), prepend=0, append=0))
        first = len(runs)
        for start, end in edges.reshape(-1, 2).tolist():
            here = len(runs)
            runs.append((y, start, end))
            parent.append(here)
            for i in above:
                if runs[i][1] <= end and start <= runs[i][2]:
                    parent[root(i)] = root(here)
        above = range(first, len(runs))
    sizes = [0] * len(runs)
    for i, (_, start, end) in enumerate(runs):
        sizes[root(i)] += end - start
    least = max(sizes, default=0) * share
    out = np.zeros_like(mask)
    for i, (y, start, end) in enumerate(runs):
        if sizes[root(i)] >= least:
            out[y, start:end] = True
    return out


def soft_shape(mask: np.ndarray) -> np.ndarray:
    """The model's mask (bool) as 0 to 1: specks gone, pinholes filled, the
    edge smooth and a little soft. Solid inside, even where the model
    was unsure. Pure."""
    from PIL import Image, ImageFilter

    shape = large_parts(mask, SPECK)
    shape = ~large_parts(~shape, PINHOLE)
    solid = Image.fromarray(shape.astype(np.uint8) * 255)
    blurred = np.asarray(solid.filter(ImageFilter.GaussianBlur(SMOOTH)), np.float32)
    return np.clip((blurred / 255 - 0.35) * 3.3, 0, 1)


def silhouette(alpha: np.ndarray) -> dict[str, Any] | None:
    """An outline as the UI draws it: a white PNG, see-through outside the
    shape, cropped to it, with where it sits as ``bounds`` fractions
    ``[left, top, right, bottom]``. None when nothing is inside. ``alpha`` is
    0 to 1 over the whole picture. Pure."""
    from PIL import Image

    solid = alpha > 0.02
    ys, xs = np.nonzero(solid.any(1))[0], np.nonzero(solid.any(0))[0]
    if not len(ys):
        return None
    top, bottom, left, right = ys[0], ys[-1] + 1, xs[0], xs[-1] + 1
    a = Image.fromarray(np.round(alpha[top:bottom, left:right] * 255).astype(np.uint8))
    buf = io.BytesIO()
    Image.merge("LA", (Image.new("L", a.size, 255), a)).save(buf, "PNG", optimize=True)
    h, w = alpha.shape
    return {
        "bounds": [
            round(float(v), 5) for v in (left / w, top / h, right / w, bottom / h)
        ],
        "mask": "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode(),
    }


def trace(
    image_path: str | bytes, boxes: list[Box], cache_dir: str
) -> list[dict[str, Any] | None]:
    """The outline in each box (``[left, top, right, bottom]`` fractions) of an
    image file, as :func:`silhouette` gives it, or None without a clean one.
    Blocking: run it in a thread."""
    from PIL import Image

    enc, dec = model.loaded(cache_dir)
    with Image.open(
        io.BytesIO(image_path) if isinstance(image_path, bytes) else image_path
    ) as img:
        img = img.convert("RGB")
        r = INPUT / max(img.size)
        w, h = (max(1, round(x * r)) for x in img.size)
        pixels = np.asarray(
            img.resize((w, h), Image.Resampling.BICUBIC), dtype=np.float32
        )
    (embedding,) = enc.run(None, {"input_image": pixels})
    out: list[dict[str, Any] | None] = []
    for left, top, right, bottom in boxes:
        masks, scores, _ = dec.run(
            None,
            {
                "image_embeddings": embedding,
                "point_coords": np.array(
                    [[[left * w, top * h], [right * w, bottom * h]]], np.float32
                ),
                # A box is given as its two corners.
                "point_labels": np.array([[2, 3]], np.float32),
                "mask_input": np.zeros((1, 1, 256, 256), np.float32),
                "has_mask_input": np.zeros(1, np.float32),
                "orig_im_size": np.array([h, w], np.float32),
            },
        )
        best = int(np.argmax(scores[0]))
        if scores[0, best] < MIN_SCORE:
            out.append(None)
            continue
        # The masks are logits: over 0 is inside.
        out.append(silhouette(soft_shape(masks[0, best] > 0)))
    return out


# --- One picture at a time ------------------------------------------------------

_busy = asyncio.Lock()


def busy() -> asyncio.Lock:
    """Held while a picture is traced: the encoder is heavy enough for one."""
    return _busy


async def trace_image(
    image_path: str | bytes, boxes: list[Box]
) -> list[dict[str, Any] | None]:
    """:func:`trace` off the event loop, under :func:`busy`."""
    cache_dir = await model.cache_dir()
    with model.in_use():
        return await asyncio.to_thread(trace, image_path, boxes, cache_dir)


def reset_for_tests() -> None:
    """A lock belongs to the event loop that first used it."""
    global _busy
    _busy = asyncio.Lock()
    model.reset_for_tests()
