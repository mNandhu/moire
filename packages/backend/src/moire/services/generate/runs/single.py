"""Whether a workflow makes one image per request: a run counts its images
before it asks for them, so it can't use one that may make more."""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa

from ....database import schema as t
from ....database.db import async_conn
from ..generator_graph import is_link, is_save_image, node_inputs, upstream
from ..recipe_diff import graph_hash

_b, _r, _o = t.generation_batches, t.generation_requests, t.generation_outputs


async def _returned(gen: dict[str, Any]) -> int | None:
    """The most images a request for one returned on exactly this graph, its
    test run's among them. None with none to go by."""
    made = (
        sa.select(sa.func.count()).where(_o.c.request_id == _r.c._id).scalar_subquery()
    )
    q = (
        sa.select(made)
        .select_from(_r.join(_b, _b.c._id == _r.c.batch_id))
        .where(
            _b.c.generator_id == gen["_id"],
            _r.c.graph == graph_hash(gen),
            _r.c.state == "done",
            sa.func.coalesce(_r.c.images, 1) == 1,
        )
        .order_by(_r.c._id.desc())
        .limit(20)
    )
    async with async_conn() as conn:
        counts = list((await conn.execute(q)).scalars())
    return max(counts, default=None)


def _number(graph: dict[str, Any], value: Any) -> float | None:
    """A number input's value, one that comes from a number node too."""
    if is_link(value):
        inputs = node_inputs(graph, value[0]).values()
        numbers = [v for v in inputs if _is_number(v)]
        return numbers[0] if len(numbers) == 1 else None
    return value if _is_number(value) else None


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def several(gen: dict[str, Any]) -> str | None:
    """Why the graph itself makes more than one image a request, if it shows
    that: several nodes that save, or a batch or a repeat on the way to the
    one that does. The batch size Moiré sets counts as one. Pure."""
    graph = gen["graph"]
    if slot := gen["slots"].get("batch_size"):
        node, name = str(slot[0]), slot[1]
        at = graph.get(node) or {}
        one = {**at, "inputs": {**(at.get("inputs") or {}), name: 1}}
        graph = {**graph, node: one}
    saves = [k for k, n in graph.items() if is_save_image(n.get("class_type"))]
    if len(saves) > 1:
        return "This workflow saves more than one image each time"
    for node in {k for save in saves for k in upstream(graph, save)}:
        inputs = node_inputs(graph, node)
        size = _number(graph, inputs.get("batch_size"))
        if size is not None and size > 1:
            return f"This workflow makes {size:g} images each time"
        repeats = "repeat" in str(graph[node].get("class_type") or "").lower()
        amount = _number(graph, inputs.get("amount")) if repeats else None
        if amount is not None and amount > 1:
            return f"This workflow makes {amount:g} images each time"
    return None


async def one_image(gen: dict[str, Any]) -> str | None:
    """Why ``gen`` can't be held to one image per request, None when it can.
    What its graph shows and what it returned decide; with neither, one
    without a batch size to set can't be known to make one."""
    returned = await _returned(gen)
    if returned is not None and returned > 1:
        return f"This workflow makes {returned} images each time"
    if why := several(gen):
        return why
    if returned is None and not gen["slots"].get("batch_size"):
        return "Test this workflow again to see how many images it makes"
    return None
