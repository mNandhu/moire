"""A step's recipe: the batch it makes, what it is compared as, and whether the
image it began from still stands for it."""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa

from ....database import schema as t
from ....database.db import async_conn
from ..clip_skip import with_clip_skip
from ..generator_graph import SAMPLING, slot_value
from ..inputs import BatchPlan, build_batch_inputs, characters_of
from ..recipe_diff import diff, from_batch
from . import experiments
from .model import Run, Step


def one_plan(
    gen: dict[str, Any],
    body: dict[str, Any],
    seed: int,
    stamp: tuple[str, int] | None = None,
) -> BatchPlan:
    """A queue body as one image with the run's seed."""
    return build_batch_inputs(
        {
            **body,
            "count": 1,
            "per_request": 1 if gen["slots"].get("batch_size") else None,
            "seed": {"mode": "fixed", "value": seed},
        },
        gen,
        {},
        run={"id": stamp[0], "step": stamp[1]} if stamp else None,
    )


def unfit(gen: dict[str, Any] | None) -> str:
    return "Its workflow was deleted" if gen is None else "Its workflow was edited"


def snapshot(run: Run, gen: dict[str, Any], inputs: dict[str, Any]) -> dict[str, Any]:
    return from_batch(
        inputs,
        gen,
        seed=(inputs.get("seed") or {}).get("value", run.baseline["seed"]),
        index=0,
        images=1,
        generator_id=run.baseline["generator_id"],
    )


def said_changes(steps: list[Step], step: Step) -> list[dict[str, Any]]:
    """The changes the planner named for ``step`` and the ones it builds on,
    in order: a swap is one change, not a removal and an addition."""
    parent = experiments.step_of(steps, step.parent) if step.parent else None
    before = said_changes(steps, parent) if parent else []
    return [*before, *(step.data.get("proposed") or [])]


def changes_between(
    base: dict[str, Any], mine: dict[str, Any], said: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    found = diff(base, mine, said) if said else diff(base, mine)
    return [{k: v for k, v in c.items() if k != "by"} for c in found]


def same_change(a: Step, b: Step) -> bool:
    """The same change, whichever step it was made to. A new seed has none
    to tell it by."""
    return bool(a.change) and a.change == b.change


def told_comfyui(gen: dict[str, Any], inputs: dict[str, Any]) -> dict[str, Any]:
    """All that ComfyUI is told of a recipe but its seed, what it leaves to
    the workflow filled in."""
    graph, slots = gen["graph"], with_clip_skip(gen["graph"], gen["slots"])
    sampling = inputs.get("sampling") or {}
    given = {
        **{k: inputs.get(k) for k in ("checkpoint", "width", "height")},
        **{k: sampling.get(k) for k in SAMPLING},
    }
    return {
        "positive": inputs.get("positive_text"),
        "negative": inputs.get("negative_text"),
        "start": inputs.get("start"),
        "loras": [
            *(c["lora"] for c in characters_of(inputs) if c.get("lora")),
            *(inputs.get("loras") or []),
        ],
        **{
            k: slot_value(graph, slots.get(k)) if v is None else v
            for k, v in given.items()
        },
    }


async def alone(image: str | None, source: dict[str, Any]) -> bool:
    """``image`` is the one image of the request it came from."""
    r, o = t.generation_requests, t.generation_outputs
    if source["index"] != 0 or (source["images"] or 1) != 1:
        return False
    newest = (
        sa.select(r.c._id)
        .join(o, o.c.request_id == r.c._id)
        .where(o.c.image_id == image, r.c.batch_id == source["id"])
        .order_by(r.c._id.desc())
        .limit(1)
        .scalar_subquery()
    )
    async with async_conn() as conn:
        made = await conn.execute(
            sa.select(sa.func.count()).where(o.c.request_id == newest)
        )
        return made.scalar() == 1


async def edited_since(gen: dict[str, Any], batch_id: int) -> bool:
    """A user's workflow changed after the batch ran (Moiré's own only
    changes with the app)."""
    if gen["kind"] == "builtin":
        return False
    b = t.generation_batches
    async with async_conn() as conn:
        at = (
            await conn.execute(sa.select(b.c.created_at).where(b.c._id == batch_id))
        ).scalar()
    return at is None or (gen.get("updated_at") or 0) > at
