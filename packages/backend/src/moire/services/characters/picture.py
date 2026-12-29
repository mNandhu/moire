"""The picture a new character was made from, their avatar until they have
images of their own.

The tagger reads a picture given in New character (``/ai/tag-image``); what it
saw decides the picture's level, so the sensitivity filter covers it like any
image. A small copy is held in memory under an id (:func:`hold`) and kept only
when a character is made with it (:func:`save`): a file beside the thumbnails
(``storage_fs``), described by the ``characters`` row's ``picture`` column.
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections import OrderedDict
from io import BytesIO
from typing import Any

import sqlalchemy as sa
from PIL import Image, ImageOps
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from ...database import schema as t
from ...database.db import async_conn, async_tx
from ..ai import face_detect
from ..library import storage_fs
from ..tags import (
    image_tags,
    index as tag_index,
    sensitivity as tag_sensitivity,
    sensitivity_filter,
)

logger = logging.getLogger(__name__)

_SIDE = 768
# Pictures tagged and not yet used: the last few, each a ~100 KB copy.
_HELD_MAX = 16
_held: OrderedDict[str, dict[str, Any]] = OrderedDict()
# Saving and sweeping take turns: a file is written before its row names it.
_lock = asyncio.Lock()


def level_of(result: dict[str, Any]) -> int | None:
    """A picture's level from what the tagger saw: the higher of its rating
    and its tags' (None when it saw nothing). Pure."""
    rating = image_tags.ai_rating_label(result.get("rating"))
    tags = [
        name
        for kind in ("general_tags", "character_tags")
        for name, _p in result.get(kind) or []
    ]
    found = [tag_sensitivity.LEVEL_OF.get(rating), tag_sensitivity.tag_level(tags)]
    return max((x for x in found if x is not None), default=None)


def _render(img: Image.Image) -> tuple[bytes, float]:
    img = ImageOps.exif_transpose(img)
    img.thumbnail((_SIDE, _SIDE))
    buf = BytesIO()
    img.save(buf, format="WEBP", quality=85)
    return buf.getvalue(), img.width / img.height


async def hold(img: Image.Image, result: dict[str, Any]) -> str:
    """Keep a small copy of a tagged picture for a while; returns its id."""
    data, aspect = await asyncio.to_thread(_render, img)
    key = uuid.uuid4().hex
    _held[key] = {"data": data, "aspect": aspect, "level": level_of(result)}
    while len(_held) > _HELD_MAX:
        _held.popitem(last=False)
    return key


async def _face(path: str) -> list[float] | None:
    if not await face_detect.model.ready():
        return None
    try:
        cache_dir = await face_detect.model.cache_dir()
        face = await asyncio.to_thread(face_detect.detect, path, cache_dir)
    except Exception:
        logger.exception("Face detection failed for a character's picture")
        return None
    return [float(x) for x in face[:4]] if face else None


async def save(tag: str, held: str) -> bool:
    """Make a held picture the character's; False when it is held no more."""
    got = _held.get(held)
    if got is None:
        return False
    async with _lock:
        await asyncio.to_thread(storage_fs.put_character_picture, held, got["data"])
        path = storage_fs.character_picture_path(held)
        picture = {
            "id": held,
            "aspect": got["aspect"],
            "level": got["level"],
            "face": await _face(str(path)),
        }
        now = time.time()
        async with async_tx() as conn:
            await conn.execute(
                sqlite_insert(t.characters)
                .values(tag=tag, picture=picture, updated_at=now)
                .on_conflict_do_update(
                    index_elements=[t.characters.c.tag],
                    set_={"picture": picture, "updated_at": now},
                )
            )
        await _sweep()
    _held.pop(held, None)
    tag_index.invalidate()
    return True


async def sweep() -> None:
    """Delete the pictures no character has any more."""
    async with _lock:
        await _sweep()


async def _sweep() -> None:
    c = t.characters.c.picture
    async with async_conn() as conn:
        rows = (await conn.execute(sa.select(c).where(c.isnot(None)))).scalars()
        used = {p["id"] for p in rows if p}
    await asyncio.to_thread(storage_fs.keep_character_pictures, used)


def shown(row: dict[str, Any]) -> dict[str, Any]:
    """The avatar fields of a character with no image, from their row: the
    picture's, or empty ones when there is none or the sensitivity filter
    hides it."""
    p = row.get("picture")
    top = sensitivity_filter.max_level()
    if not p or (top is not None and (p["level"] is None or p["level"] > top)):
        return {"thumb_url": None, "face": None, "aspect": None}
    return {
        "thumb_url": f"/api/v1/tags/character-pictures/{p['id']}",
        "face": p["face"],
        "aspect": p["aspect"],
    }
