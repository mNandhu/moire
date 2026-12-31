"""What the user picked in a calibration, kept per checkpoint and workflow,
and the offer to calibrate one that has none.

A finding is one prompt and one seed: what the user picked there, nothing
wider. Nothing reads one to change a default; using it is the user's act.
Kept and cleared apart from the trial history, which it isn't part of.
"""

from __future__ import annotations

import time
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncConnection

from ....database import schema as t
from ....database.db import async_conn, async_tx
from ...metadata.model_names import ckpt_key
from ..errors import Invalid
from ..generator_discovery import base_settings
from ..clip_skip import with_clip_skip
from ..generator_graph import SAMPLING, slot_value
from ..generators_store import load_generator
from ..recipe_diff import graph_hash
from . import sweeps, views
from .single import one_image
from .model import Run, Step

_F, _D = t.calibration_findings, t.calibration_dismissals


def checkpoint_of(gen: dict[str, Any], inputs: dict[str, Any]) -> str | None:
    """The checkpoint a recipe runs on: its own, the workflow's, or the one
    a workflow without the setting loads itself."""
    if gen["slots"].get("checkpoint"):
        return sweeps.current(gen, inputs, "checkpoint")
    return base_settings(gen["graph"])["checkpoint"]


def effective(gen: dict[str, Any], inputs: dict[str, Any]) -> dict[str, Any]:
    """What a recipe comes to on this workflow as it is now: its checkpoint,
    size and settings, the workflow's own where it says nothing."""
    graph, slots = gen["graph"], with_clip_skip(gen["graph"], gen["slots"])

    def of(key: str, given: Any) -> Any:
        return slot_value(graph, slots.get(key)) if given is None else given

    sampling = inputs.get("sampling") or {}
    settings = {k: of(k, sampling.get(k)) for k in SAMPLING}
    return {
        "checkpoint": checkpoint_of(gen, inputs),
        "width": of("width", inputs.get("width")),
        "height": of("height", inputs.get("height")),
        "sampling": {k: v for k, v in settings.items() if v is not None},
    }


async def finding(run: Run, steps: list[Step], index: int, pick: int) -> dict[str, Any]:
    """The row to keep for the pick of stage ``index``. A closer look at a
    setting replaces what its first stage kept."""
    stages = run.progress["stages"]
    root = stages[index]["of"] if stages[index]["closer"] else index
    values = sweeps.tried(run, steps, index)
    by_n = {s.n: s for s in steps}
    inputs, recipe = by_n[pick].inputs, by_n[pick].recipe
    checkpoint = recipe["checkpoint"]
    seconds = await views.seconds_of([by_n[n] for n in values])
    return {
        "_id": f"{run.id}:{root}",
        "run_id": run.id,
        "checkpoint": ckpt_key(checkpoint),
        "checkpoint_name": checkpoint,
        "workflow": run.baseline["generator_id"],
        "graph": run.baseline["graph"],
        "setting": stages[root]["setting"],
        "conditions": {
            "prompt": inputs.get("positive_text"),
            "negative": inputs.get("negative_text"),
            "seed": run.baseline["seed"],
            "width": recipe["width"],
            "height": recipe["height"],
            "sampling": recipe["sampling"],
        },
        "tried": [
            {"value": v, "image_id": by_n[n].image_id, **seconds[n]}
            for n, v in values.items()
        ],
        # `kept`: the one the stage began from.
        "pick": {"value": values[pick], "kept": pick == next(iter(values))},
        "created_at": time.time(),
    }


async def keep(conn: AsyncConnection, row: dict[str, Any]) -> None:
    ins = sqlite_insert(_F).values(**row)
    await conn.execute(ins.on_conflict_do_update(index_elements=[_F.c._id], set_=row))


async def _target(
    workflow: str, checkpoint: str | None
) -> tuple[dict[str, Any], str | None]:
    gen = await load_generator(workflow)
    if gen is None:
        raise Invalid("Unknown workflow")
    return gen, checkpoint_of(gen, {"checkpoint": checkpoint})


async def findings(workflow: str, checkpoint: str | None) -> dict[str, Any]:
    """What was picked for this checkpoint in this workflow, latest first,
    and whether to offer a calibration: only when no setting was calibrated
    on the workflow as it is now (which of two checkpoints was picked says
    nothing of its settings), the offer wasn't turned down, and there is
    something to try."""
    gen, name = await _target(workflow, checkpoint)
    key, graph = ckpt_key(name), graph_hash(gen)
    q = (
        sa.select(_F)
        .where(_F.c.checkpoint == key, _F.c.workflow == workflow)
        .order_by(_F.c.created_at.desc())
    )
    async with async_conn() as conn:
        rows = [dict(r._mapping) for r in await conn.execute(q)]
        dismissed = (
            await conn.execute(
                sa.select(_D.c.at).where(
                    _D.c.checkpoint == key, _D.c.workflow == workflow
                )
            )
        ).first() is not None
    kept = [
        {
            "id": r["_id"],
            "run_id": r["run_id"],
            "setting": r["setting"],
            "tried": r["tried"],
            "pick": r["pick"],
            "conditions": r["conditions"],
            # The workflow was edited since: tested on another graph.
            "outdated": r["graph"] != graph,
            "created_at": r["created_at"],
        }
        for r in rows
    ]
    calibrated = any(f["setting"] != "checkpoint" and not f["outdated"] for f in kept)
    possible = any(
        sweeps.missing(gen, s) is None for s in sweeps.SETTINGS if s != "checkpoint"
    )
    return {
        "checkpoint": name,
        "workflow": workflow,
        "findings": kept,
        "dismissed": dismissed,
        "offer": bool(key)
        and possible
        and not calibrated
        and not dismissed
        and await one_image(gen) is None,
    }


async def dismiss(workflow: str, checkpoint: str | None) -> None:
    _, name = await _target(workflow, checkpoint)
    values = {"checkpoint": ckpt_key(name), "workflow": workflow}
    async with async_tx() as conn:
        await conn.execute(
            sqlite_insert(_D).values(**values, at=time.time()).on_conflict_do_nothing()
        )


async def forget(finding_id: str) -> int:
    async with async_tx() as conn:
        done = await conn.execute(sa.delete(_F).where(_F.c._id == finding_id))
    return done.rowcount or 0


async def clear() -> dict[str, int]:
    """Every finding and every offer turned down."""
    async with async_tx() as conn:
        f = await conn.execute(sa.delete(_F))
        d = await conn.execute(sa.delete(_D))
    return {"findings": f.rowcount or 0, "dismissals": d.rowcount or 0}
