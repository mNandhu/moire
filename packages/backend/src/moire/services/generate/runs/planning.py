"""What a run could be, before Start: read only."""

from __future__ import annotations

from typing import Any

from .. import estimate
from ..errors import Invalid
from ..inputs import replay_body
from . import permit, store, sweeps
from .engine import get_run_engine, judge
from .single import one_image


async def plan(asked: dict[str, Any]) -> dict[str, Any]:
    """Every setting with the values proposed or why it can't be tried, and
    for the stages asked about (all of them, unless narrowed): the images,
    the baseline's among them, and the seconds from past runs (None with none
    to go by). ``refused`` says why Start would refuse the workflow."""
    if asked.get("private"):
        raise Invalid("A private turn can't start a run")
    engine = get_run_engine()
    gen = await engine.workflow(asked["body"])
    baseline, first = await engine.baseline(gen, asked["body"], asked.get("image"))
    inputs = baseline["inputs"]
    settings = await sweeps.proposals(gen, inputs, asked.get("checkpoints") or [])
    if asked.get("stages") is not None:
        stages = await sweeps.checked(gen, inputs, asked["stages"], [])
    else:
        stages = [
            {k: s[k] for k in ("setting", "start", "values")}
            for s in settings
            if s["why"] is None and s["values"]
        ]
    base = replay_body(inputs)
    bodies = [base] if first is None else []
    for stage in stages:
        bodies += [
            permit.with_value(base, stage["setting"], v) for v in stage["values"]
        ]
    seconds = await estimate.for_inputs(gen["_id"], bodies)
    other = await store.active()
    return {
        "settings": settings,
        "stages": stages,
        # Its image is there already: the one it starts from.
        "baseline_made": first is not None,
        "images": len(bodies),
        "seconds": None if None in seconds else round(sum(seconds), 1),
        "refused": await one_image(gen),
        "active": other.id if other else None,
    }


async def experiment(asked: dict[str, Any]) -> dict[str, Any]:
    """Whether an experiment can be had on this recipe and why not, an
    image's seconds from past runs (None with none to go by), and whether
    the model may compare the images."""
    if asked.get("private"):
        raise Invalid("A private turn can't start a run")
    engine, planner = get_run_engine(), judge()
    gen = await engine.workflow(asked["body"])
    baseline, _ = await engine.baseline(gen, asked["body"], asked.get("image"))
    body = replay_body(baseline["inputs"])
    # The second of two: the first may load the checkpoint.
    seconds = await estimate.for_inputs(gen["_id"], [body, body])
    able = await planner.ready() if planner else {"why": "No model is set up"}
    why = able["why"] or await one_image(gen) or ""
    return {
        "kind": "experiment",
        "available": not why,
        "why": why,
        "seconds_per_image": seconds[-1],
        "vision": able.get("vision", "no_vision"),
    }
