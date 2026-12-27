"""The outlines of what a check found (:mod:`feedback`): its regions, traced by
the outline model (``ai/outline_model``) and kept in ``image_outlines``, apart
from the check so nothing that passes a check on carries the pictures.

Made right after a check, and on the first look at a check that has none yet
(made before the model was downloaded).
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.exc import IntegrityError

from ...database import schema as t
from ...database.db import async_conn, async_tx
from ..ai import outline_model
from ..tags.image_tags import find_image

log = logging.getLogger(__name__)

NOT_READY: dict[str, Any] = {"ready": False, "outlines": []}


def boxes_of(result: dict[str, Any]) -> list[list[float]]:
    """Every region of a check, once. Pure."""
    found: list[list[float]] = []
    for row in [*(result.get("missed") or []), *(result.get("unwanted") or [])]:
        found += [b for b in row.get("regions") or [] if b not in found]
    return found


async def of_check(result: dict[str, Any]) -> dict[str, Any]:
    """``{ready, outlines}`` for a check: one entry a region, ``{box, bounds,
    mask}``, with a null mask where there is no clean outline. Only the
    regions ``result`` still has: hand it the check as shown, and what the
    sensitivity filter hides has no outline either."""
    if not await outline_model.model.ready():
        return NOT_READY
    boxes = boxes_of(result)
    if not boxes:
        return {"ready": True, "outlines": []}
    known = await _kept(result)
    if any(tuple(b) not in known for b in boxes):
        async with outline_model.busy():
            # While this one waited, another look may have traced them, or the
            # switch gone off.
            if not await outline_model.model.ready():
                return NOT_READY
            known = await _kept(result)
            todo = [b for b in boxes if tuple(b) not in known]
            traced = await _trace(result, todo) if todo else []
            if traced:
                known.update((tuple(e["box"]), e) for e in traced)
                await _save(result, list(known.values()))
    return {"ready": True, "outlines": [known.get(tuple(b)) or _none(b) for b in boxes]}


def only(found: dict[str, Any], result: dict[str, Any] | None) -> dict[str, Any]:
    """``found`` held to the regions ``result`` has now: tracing takes a
    moment, and the sensitivity filter may have been turned on in it. Pure."""
    boxes = boxes_of(result or {})
    return {**found, "outlines": [o for o in found["outlines"] if o["box"] in boxes]}


def _none(box: list[float]) -> dict[str, Any]:
    return {"box": box, "bounds": None, "mask": None}


async def _trace(
    result: dict[str, Any], boxes: list[list[float]]
) -> list[dict[str, Any]]:
    """What the model says of each box; nothing when it couldn't be asked (no
    thumbnail, a broken model file), which is logged and never kept: only its
    own "no clean outline" is an answer."""
    from . import feedback

    image_id = result["image_id"]
    doc = await find_image(image_id, feedback._FIELDS)
    if doc is None:
        return []
    thumbnail = await feedback.thumbnail_snapshot(doc.get("thumb_key"))
    if thumbnail is None:
        return []
    version, data = thumbnail
    if result.get("input") != feedback.fingerprint(doc, version):
        return []
    try:
        found = await outline_model.trace_image(data, boxes)
    except Exception:
        log.exception("Couldn't trace the findings of %s", image_id)
        return []
    return [{**_none(b), **(f or {})} for b, f in zip(boxes, found)]


async def _kept(result: dict[str, Any]) -> dict[tuple[float, ...], dict[str, Any]]:
    o = t.image_outlines
    async with async_conn() as conn:
        rows = (
            await conn.execute(
                sa.select(o.c.outlines).where(
                    o.c.image_id == result["image_id"],
                    o.c.at == result["at"],
                    o.c.model == outline_model.MODEL,
                )
            )
        ).scalar()
    return {tuple(e["box"]): e for e in rows or []}


async def _save(result: dict[str, Any], entries: list[dict[str, Any]]) -> None:
    o = t.image_outlines
    stmt = insert(o).values(
        image_id=result["image_id"],
        at=result["at"],
        model=outline_model.MODEL,
        outlines=entries,
    )
    try:
        async with async_tx() as conn:
            await conn.execute(
                stmt.on_conflict_do_update(
                    index_elements=[o.c.image_id],
                    set_={k: stmt.excluded[k] for k in ("at", "model", "outlines")},
                    # A newer check's outlines stay.
                    where=o.c.at <= stmt.excluded.at,
                )
            )
    except IntegrityError:
        log.info("Not keeping outlines of %s: the image is gone", result["image_id"])


_making: set[asyncio.Task] = set()


def make_soon(result: dict[str, Any]) -> None:
    """Trace a new check's findings in the background, so they are there when
    someone points at one. The check doesn't wait."""

    async def run() -> None:
        try:
            await of_check(result)
        except Exception:
            log.exception("Couldn't make outlines for %s", result.get("image_id"))

    task = asyncio.create_task(run(), name="insight-outlines")
    _making.add(task)
    task.add_done_callback(_making.discard)


async def idle() -> None:
    """Wait for the background tracing to finish (tests)."""
    await asyncio.gather(*_making)
