"""The image a batch starts from: Hires and Image to image.

The batch keeps ``inputs.start``: ``{of, denoise}`` (the image, how much of it
is drawn anew), with ``scale`` when Hires made it. The size is the batch's own.

The picture itself goes to ComfyUI, which may be someone else's machine: one
with no level yet, or past ``sensitive``, goes only once the user said so
(:class:`Unconfirmed`).
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import os
from typing import TYPE_CHECKING, Any, NamedTuple

import sqlalchemy as sa
from PIL import Image, ImageOps

from ...database import schema as t
from ...database.db import async_conn
from ..images import visibility as image_visibility
from ..tags.image_tags import find_image
from ..tags.sensitivity import LEVEL_OF, level_name
from . import redraw
from .batches import private_image
from .comfy_client import ComfyError
from .errors import GraphInvalid, Invalid
from .generator_graph import Graph, slot_value

if TYPE_CHECKING:
    from .comfy_client import ComfyClient

DENOISE_RANGE = (0.05, 1.0)
#: The picture a workflow's test run starts from: nobody's image.
TEST_SIZE = (832, 1216)


class Unconfirmed(Exception):
    """The picture's level asks for the user's word before it is sent."""


def needs_word(level: int | None) -> str | None:
    """Why the picture isn't sent unasked; None when it may be. Pure."""
    if level is None:
        return "This image has no rating yet."
    if level > LEVEL_OF["sensitive"]:
        return f"This image is rated {level_name(level)}."
    return None


async def level_of(image_id: str) -> int | None:
    async with async_conn() as conn:
        return (
            await conn.execute(
                sa.select(image_visibility.image_level()).where(
                    t.images.c._id == image_id
                )
            )
        ).scalar()


async def checked(
    image_id: str, denoise: float, *, confirmed: bool, **more: Any
) -> tuple[dict[str, Any], bool]:
    """A batch's ``start`` for this image (``confirmed`` in it when the user had
    to be asked: the batch queued again doesn't ask twice), and whether the batch is private
    because the image is. Raises :class:`Unconfirmed`, or Invalid without the
    image."""
    img = await find_image(image_id, ())
    if img is None:
        raise Invalid("The starting image isn't in the library")
    if why := needs_word(await level_of(img["_id"])):
        if not confirmed:
            raise Unconfirmed(why)
        more["confirmed"] = True
    async with async_conn() as conn:
        private = await private_image(conn, img["_id"])
    return {"of": img["_id"], "denoise": denoise, **more}, private


async def again(inputs: dict[str, Any], *, confirmed: bool) -> dict[str, Any] | None:
    """The ``start`` of a batch queued again. Its picture may have been rated
    since: :func:`checked` anew, unless the user said so then."""
    if not (start := inputs.get("start")):
        return None
    of, denoise = start["of"], start["denoise"]
    more = {"scale": start["scale"]} if "scale" in start else {}
    said = confirmed or bool(start.get("confirmed"))
    return (await checked(of, denoise, confirmed=said, **more))[0]


def refuse(gen: dict[str, Any], start: dict[str, Any] | None) -> None:
    """Raise Invalid when the Generator and the batch's ``start`` don't go
    together."""
    how = redraw.starts(gen["graph"], gen["slots"])
    if start and how is None:
        raise Invalid("This workflow can't start from an image")
    if not start and how == "needs":
        raise Invalid("This workflow needs a starting image")


def _png(img: Image.Image) -> bytes:
    out = io.BytesIO()
    img.save(out, "PNG", compress_level=1)
    return out.getvalue()


def _picture(path: str) -> tuple[bytes, tuple[int, int]]:
    """The image as a PNG of its pixels alone (no prompt, no workflow), and
    its size."""
    with Image.open(path) as img:
        pixels = ImageOps.exif_transpose(img).convert("RGB")
        clean = Image.new("RGB", pixels.size)
        clean.paste(pixels)
    return _png(clean), clean.size


class Picture(NamedTuple):
    """A picture ComfyUI has: what its Load Image calls it, and its size."""

    name: str
    size: tuple[int, int]


async def send_picture(client: ComfyClient, image_id: str | None) -> Picture:
    """Upload the image to ComfyUI's input folder, once while it stays there:
    every request of a batch starts from the same one. Named by content, so
    sending it again replaces itself. None: the test run's plain grey. Raises
    GraphInvalid when the file can't be read or ComfyUI won't have it, and
    ComfyError / ComfyUnreachable when it can't take it just now."""
    key = None
    try:
        if image_id is None:
            size = TEST_SIZE
            data = _png(Image.new("RGB", TEST_SIZE, (128, 128, 128)))
        else:
            # Not within the filter: what was queued is made, seen or not.
            img = await find_image(image_id, ("path",), within_filter=False)
            if not img or not img.get("path"):
                raise OSError("no such image")
            stat = await asyncio.to_thread(os.stat, img["path"])
            key = (img["path"], stat.st_mtime_ns, stat.st_size)
            sent = client.pictures.get(key)
            if sent and await client.has_input(sent[0]):
                return Picture(*sent)
            data, size = await asyncio.to_thread(_picture, img["path"])
    except (OSError, ValueError, Image.DecompressionBombError) as e:
        raise GraphInvalid("The starting image can't be read") from e
    try:
        name = await client.upload_image(
            f"{hashlib.sha256(data).hexdigest()[:24]}.png", data
        )
    except ComfyError as e:
        # Anything else (a proxy's 502, a login) may pass: the queue waits.
        if e.status not in (400, 413, 415, 422):
            raise
        raise GraphInvalid(f"ComfyUI didn't take the starting image: {e}") from e
    if key:
        client.pictures[key] = (name, size)
    return Picture(name, size)


def start_from(
    graph: Graph,
    gen: dict[str, Any],
    picture: Picture,
    start: dict[str, Any],
    values: dict[str, Any],
) -> Graph:
    """The request's graph, rewired to draw over ``picture``. One with a slot
    for it had both written by ``build_prompt``. Raises GraphError."""
    slots = gen["slots"]
    if slots.get("image"):
        return graph
    # What the batch leaves unset is the workflow's own size; one whose size
    # isn't a value (a ratio picker) keeps the picture's.
    width, height = (
        values.get(k) or slot_value(gen["graph"], slots.get(k))
        for k in ("width", "height")
    )
    if not (isinstance(width, int) and isinstance(height, int)):
        width, height = (max(8, n // 8 * 8) for n in picture.size)
    return redraw.rewired(
        graph,
        picture.name,
        denoise=start["denoise"],
        width=width,
        height=height,
        images=values.get("batch_size"),
    )
