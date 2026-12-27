"""What stays known of an image once its batch is deleted: that a run made it,
or a private batch. SQL over the schema only, like :mod:`.image_batch`.
"""

from __future__ import annotations

import time
from collections.abc import Collection
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.ext.asyncio import AsyncConnection

from ...database import schema as t

# How much newer than its mark a run's image file can be: a download that took
# a while, or a ComfyUI whose clock is off.
RUN_IMAGE_SLACK = 600


def _unmarked(marks: sa.Table, image_id: Any) -> sa.ColumnElement[bool]:
    """``image_id`` (a column) has no mark in ``marks``. A file written long
    after the marked one at the same path is another image."""
    m, im = marks.c, t.images.alias("marked_image")
    return image_id.not_in(
        sa.select(m.image_id)
        .select_from(marks.outerjoin(im, im.c._id == m.image_id))
        .where(sa.func.coalesce(im.c.mtime, 0) <= m.at + RUN_IMAGE_SLACK)
    )


def not_run_image(image_id: Any) -> sa.ColumnElement[bool]:
    """``image_id`` (a column) isn't an image a run made: :data:`NOT_RUN` for
    a reader of images, true still once the batch is deleted."""
    return _unmarked(t.run_images, image_id)


def not_private_image(image_id: Any) -> sa.ColumnElement[bool]:
    """``image_id`` (a column) isn't an image a private batch made:
    ``batches.private_image`` for a reader of many."""
    return _unmarked(t.private_images, image_id)


def pnginfo_marks(inputs: dict[str, Any]) -> dict[str, bool]:
    """What a batch's images say of themselves in Moiré's own chunk, read
    back by :func:`mark_scanned`: the mark then holds for an image whose
    request ended without ComfyUI's word on it, and for a copy elsewhere."""
    run = inputs.get("run")
    return {
        **({"private": True} if inputs.get("private") is True else {}),
        **({"run": True} if isinstance(run, dict) and run.get("id") else {}),
    }


def mark_scanned(conn, raws: Collection[dict[str, Any]]) -> None:
    """Keep the marks scanned files carry (``raws``: ``image_gen_raw`` rows),
    on the scan's sync transaction."""
    now = time.time()
    for key, table in (("private", t.private_images), ("run", t.run_images)):
        ids = [
            {"image_id": r["_id"], "at": now}
            for r in raws
            if isinstance(moire := (r["raw"] or {}).get("moire"), dict)
            and moire.get(key) is True
        ]
        if ids:
            stmt = insert(table)
            conn.execute(
                stmt.on_conflict_do_update(
                    index_elements=[table.c.image_id], set_={"at": stmt.excluded.at}
                ),
                ids,
            )


def move_marks(conn, old: str, new: str) -> None:
    """The image ``old`` is ``new`` from now on: its marks follow, on the
    caller's sync transaction."""
    for table in (t.private_images, t.run_images):
        at = conn.execute(
            sa.delete(table).where(table.c.image_id == old).returning(table.c.at)
        ).scalar()
        if at is not None:
            stmt = insert(table).values(image_id=new, at=at)
            conn.execute(
                stmt.on_conflict_do_update(
                    index_elements=[table.c.image_id],
                    set_={"at": sa.func.max(table.c.at, stmt.excluded.at)},
                )
            )


async def mark(
    conn: AsyncConnection, table: sa.Table, image_ids: Collection[str], on: bool
) -> bool:
    """Mark a request's images in ``table``, or take the marks of what was
    at their paths before; whether that changed anything."""
    gone = await conn.execute(sa.delete(table).where(table.c.image_id.in_(image_ids)))
    if on:
        now = time.time()
        rows = [{"image_id": i, "at": now} for i in dict.fromkeys(image_ids)]
        await conn.execute(sa.insert(table), rows)
    return on or gone.rowcount > 0


async def is_marked(conn: AsyncConnection, table: sa.Table, image_id: str) -> bool:
    """Whether ``table`` marks one image."""
    one = sa.select(~_unmarked(table, sa.literal(image_id)))
    return bool((await conn.execute(one)).scalar())
