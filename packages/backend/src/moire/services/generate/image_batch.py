"""Which Generation batch an image came from, and the key the grouped gallery
folds it under. SQL over the schema only, so the feed, the scanner and
reprojection can share it without importing Generate.
"""

from __future__ import annotations

import time
from collections.abc import Collection
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert

from ...database import schema as t

_b, _r, _o = t.generation_batches, t.generation_requests, t.generation_outputs

# Test runs are the gate's business, not history: no list, no strip, no group.
NOT_TEST = sa.func.coalesce(sa.func.json_extract(_b.c.inputs, "$.test"), 0) == 0

# Batches of a run (services/generate/runs) are off-setting on purpose: they
# are shown like any other, but never announced, checked or counted as what
# the user usually does.
NOT_RUN = sa.func.json_extract(_b.c.inputs, "$.run.id").is_(None)


# How much newer than its mark a run's image file can be: a download that took
# a while, or a ComfyUI whose clock is off.
RUN_IMAGE_SLACK = 600


def _unmarked(marks: sa.Table, image_id: Any) -> sa.ColumnElement[bool]:
    """``image_id`` (a column) has no mark in ``marks``. A file written long
    after the marked one at the same path is another image."""
    m, im = marks.c, t.images.alias("marked_image")
    return image_id.not_in(
        sa.select(m.image_id)
        .select_from(marks.join(im, im.c._id == m.image_id))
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
    """The image ``old`` is ``new`` from now on (a nested library's copy
    folded into its own row): its batch and its marks follow, on the caller's
    sync transaction."""
    conn.execute(sa.update(_o).where(_o.c.image_id == old).values(image_id=new))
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
    conn.execute(group_outputs([new]))


def image_batch(image_id: Any, *cols: Any) -> sa.Select:
    """``cols`` of the batch and request an image came from: the newest
    request that returned it (a retried one returns it again)."""
    return (
        sa.select(*cols)
        .select_from(
            _o.join(_r, _r.c._id == _o.c.request_id).join(_b, _b.c._id == _r.c.batch_id)
        )
        .where(_o.c.image_id == image_id)
        .order_by(_r.c._id.desc())
        .limit(1)
    )


def made_by() -> sa.Subquery:
    """Every image Moiré queued with the Generator that made it
    (``image_id``, ``generator_id``), by the rule of :func:`image_batch`: the
    newest request that returned it. The gallery's ``generator`` filter and a
    tag's workflow counts both read this, so a count and its link agree."""
    newest = (
        sa.select(_o.c.image_id, sa.func.max(_o.c.request_id).label("request_id"))
        .group_by(_o.c.image_id)
        .subquery("newest_request")
    )
    return (
        sa.select(newest.c.image_id, _b.c.generator_id)
        .select_from(
            newest.join(_r, _r.c._id == newest.c.request_id).join(
                _b, _b.c._id == _r.c.batch_id
            )
        )
        .subquery("made_by")
    )


def batch_id_of_image(image_id: Any) -> sa.ScalarSelect:
    """The id of the Generation batch a Moiré output came from (NULL for any
    other image, and for a test run): the batch its viewer strip shows, one
    press of Queue, not every run of the same prompt. A scalar subquery, so
    the image's own read carries it."""
    return image_batch(image_id, _b.c._id).where(NOT_TEST).scalar_subquery()


def group_key(derived: Any) -> sa.ColumnElement[str | None]:
    """An ``images`` row's ``gen_group_id``: its Generation batch when Moiré
    queued it, else ``derived``, the group its metadata gives it
    (``gen_metadata.group_id``). Stored, not worked out per read, so the
    grouped view stays one indexed column. An image and its batch arrive in
    either order, so whichever is written second sets it: a request's end
    (:func:`group_outputs`), the scan, a reprojection. Whatever drops a
    request's outputs regroups the images in the same transaction
    (:func:`outputs_of`, :func:`regroup`)."""
    batch = sa.literal("batch:").op("||")(batch_id_of_image(t.images.c._id))
    return sa.func.coalesce(batch, derived)


def _regroup():
    return sa.update(t.images).values(gen_group_id=group_key(t.images.c.gen_group_id))


def outputs_of(*where: sa.ColumnElement[bool]) -> sa.Select:
    """The images the matching requests (``generation_requests``) returned."""
    return (
        sa.select(_o.c.image_id)
        .select_from(_o.join(_r, _r.c._id == _o.c.request_id))
        .where(*where)
        .distinct()
    )


def regroup(image_ids: Collection[str]) -> sa.Update:
    """Group these images again once a batch dropped them: under the batch
    that still lists them, else the group their metadata gives, else none."""
    derived = sa.func.json_extract(t.images.c.gen, "$.group_id")
    return (
        sa.update(t.images)
        .values(gen_group_id=group_key(derived))
        .where(t.images.c._id.in_(image_ids))
    )


def group_outputs(image_ids: Collection[str]) -> sa.Update:
    """Put these images under their batch; any Moiré didn't make is left be."""
    made = sa.select(_o.c.image_id).where(_o.c.image_id.in_(image_ids))
    return _regroup().where(t.images.c._id.in_(made))


def group_all_outputs() -> sa.Update:
    """:func:`group_outputs` for every image Moiré made."""
    return _regroup().where(t.images.c._id.in_(sa.select(_o.c.image_id)))
