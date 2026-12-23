"""Whether a workflow makes one image per request: a run counts its images
before it asks for them, so it can't use one that may make more."""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa

from ....database import schema as t
from ....database.db import async_conn
from ..generator_graph import is_save_image

_b, _r, _o = t.generation_batches, t.generation_requests, t.generation_outputs


async def _returned(gen: dict[str, Any]) -> int | None:
    """The most images a request for one returned, on the workflow as it is
    now: its test run always tells. None with none to go by."""
    test = (gen.get("test") or {}).get("batch_id")
    made = (
        sa.select(sa.func.count()).where(_o.c.request_id == _r.c._id).scalar_subquery()
    )
    q = (
        sa.select(made)
        .select_from(_r.join(_b, _b.c._id == _r.c.batch_id))
        .where(
            _b.c.generator_id == gen["_id"],
            _r.c.state == "done",
            sa.func.coalesce(_r.c.images, 1) == 1,
            sa.or_(_b.c._id == test, _b.c.created_at > (gen.get("updated_at") or 0)),
        )
        .order_by(_r.c._id.desc())
        .limit(20)
    )
    async with async_conn() as conn:
        counts = list((await conn.execute(q)).scalars())
    return max(counts, default=None)


async def one_image(gen: dict[str, Any]) -> str | None:
    """Why ``gen`` can't be held to one image per request, None when it can.
    What it returned decides; without that, a workflow with no batch size, or
    with several nodes saving, can't be known to make one."""
    returned = await _returned(gen)
    if returned is not None and returned > 1:
        return f"This workflow makes {returned} images each time"
    if returned == 1:
        return None
    if not gen["slots"].get("batch_size"):
        return "This workflow doesn't say how many images it makes"
    saves = [n for n in gen["graph"].values() if is_save_image(n.get("class_type"))]
    if len(saves) > 1:
        return "This workflow saves more than one image each time"
    return None
