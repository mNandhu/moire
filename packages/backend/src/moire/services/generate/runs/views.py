"""A run as the API answers it: all a card needs to draw it, read now, so an
image hidden or deleted since says so."""

from __future__ import annotations

from typing import Any, TYPE_CHECKING

import sqlalchemy as sa

from ....database import schema as t
from ....database.db import async_conn
from ...images import visibility
from ...library import thumb_version
from .. import estimate
from ..generator_graph import render_prompt_text
from ..generators_store import load_generator
from ..inputs import prompt_values
from ...tags import sensitivity_filter
from ..recipe_diff import describe
from . import experiments, model, store, sweeps
from .model import Run, Step

if TYPE_CHECKING:
    from ..jobs import GenerationManager


async def seconds_of(steps: list[Step]) -> dict[int, dict[str, Any]]:
    """ComfyUI's seconds for each step's image, by step. One that loaded its
    checkpoint has that taken off when earlier runs tell how long it takes;
    ``loading`` says it is still in there."""
    cost = await estimate.load_costs() if any(s.cold for s in steps) else None
    out = {}
    for s in steps:
        seconds, loading = s.seconds, bool(s.cold)
        if seconds is not None and s.cold and cost is not None:
            load = cost(s.inputs.get("checkpoint"))
            if load is not None and load < seconds:
                seconds, loading = round(seconds - load, 2), False
        out[s.n] = {"seconds": seconds, "loading": loading and seconds is not None}
    return out


async def _images(ids: list[str]) -> dict[str, dict[str, Any]]:
    """The library's view of these images, by id: only those it has."""
    im = t.images
    q = sa.select(
        im.c._id, im.c.width, im.c.height, visibility.visible().label("shown")
    ).where(im.c._id.in_(ids))
    async with async_conn() as conn:
        rows = (await conn.execute(q)).all()
    thumbs = await thumb_version.urls(r._id for r in rows if r.shown)
    return {
        r._id: {
            "width": r.width,
            "height": r.height,
            "shown": bool(r.shown),
            "thumb_url": thumbs.get(r._id),
        }
        for r in rows
    }


def _worded(changes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{**c, "text": describe(c)} for c in changes]


def _reading(step: Step, image: dict[str, Any] | None) -> dict[str, Any] | None:
    """How the image compares, without a remark the filter hides now or one
    on an image that isn't shown."""
    reading = step.data.get("reading")
    if reading and not (
        image and image["shown"] and sensitivity_filter.text_allowed(reading["remark"])
    ):
        return {**reading, "remark": ""}
    return reading


def _checks(step: Step, image: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Which of the run's traits the image has, under the same rule."""
    if not (image and image["shown"]):
        return []
    return [
        c if sensitivity_filter.text_allowed(c["shows"]) else {**c, "shows": ""}
        for c in step.data.get("checks") or []
    ]


def _state(step: Step, image: dict[str, Any] | None) -> str:
    """A made image is shown, hidden or missing as the library has it now."""
    if step.state not in model.MADE:
        return step.state
    if image is None:
        return "missing"
    return "done" if image["shown"] else "hidden"


def traits(run: Run) -> list[str]:
    """What it looks for, one the filter hides emptied."""
    return [
        x if sensitivity_filter.text_allowed(x) else ""
        for x in run.progress.get("traits") or []
    ]


async def _references(run: Run) -> list[dict[str, Any]]:
    """The images it is to match, one of the library that isn't shown any more
    marked ``gone``."""
    out = run.plan.get("references") or []
    images = await _images([r["library"] for r in out if "library" in r])
    return [
        {**r, "gone": True}
        if "library" in r and not images.get(r["library"], {}).get("shown")
        else r
        for r in out
    ]


async def view(run: Run, manager: GenerationManager) -> dict[str, Any]:
    steps = await store.steps_of(run.id)
    images = await _images([s.image_id for s in steps if s.image_id])
    seconds = await seconds_of(steps)
    gen = await load_generator(run.baseline["generator_id"])
    out = []
    for s in steps:
        image = images.get(s.image_id) if s.image_id else None
        job = await store.job(run.id, s) if s.state == "queued" else None
        pid = job["prompt_id"] if job else None
        out.append(
            {
                "n": s.n,
                "state": _state(s, image),
                "parent": s.parent,
                "baseline": s.parent is None,
                # From the baseline, and from the step it builds on.
                "changes": _worded(s.changes),
                "change": _worded(s.change),
                "data": {
                    k: v for k, v in s.data.items() if k not in ("reading", "checks")
                },
                "reading": _reading(s, image),
                "checks": _checks(s, image),
                "images": s.images,
                "batch_id": s.batch_id,
                "image_id": s.image_id,
                "thumb_url": image["thumb_url"] if image else None,
                # The image's own, else what was asked for.
                "width": (image or {}).get("width") or s.inputs.get("width"),
                "height": (image or {}).get("height") or s.inputs.get("height"),
                **seconds[s.n],
                "error": s.error,
                "progress": manager.progress.get(pid) if pid else None,
                "elapsed": manager.running_for(pid),
                "created_at": s.created_at,
                "settled_at": s.settled_at,
            }
        )
    held = next((s for s in steps if s.state == "proposed"), None)
    parent = (
        experiments.step_of(steps, held.parent)
        if held and held.parent is not None
        else None
    )

    def text(step: Step | None) -> tuple[str | None, str | None]:
        """Its prompts as they are sent, with any LoRA written into them."""
        if step is None:
            return None, None
        return render_prompt_text(
            gen["slots"] if gen else {}, prompt_values(step.inputs)
        )

    now, before = text(held), text(parent)
    left = next((s for s in steps if s.state == "queued"), None)
    experiment = run.kind == model.EXPERIMENT
    return {
        "id": run.id,
        "kind": run.kind,
        "mode": run.mode,
        "thread": run.thread,
        "state": run.state,
        "reason": run.reason,
        "detail": run.detail,
        "goal": run.goal,
        "generator": {
            "_id": run.baseline["generator_id"],
            "name": gen["name"] if gen else None,
        },
        "checkpoint": run.baseline.get(
            "checkpoint",
            next(
                (s.recipe.get("checkpoint") for s in steps if s.parent is None),
                run.baseline["inputs"].get("checkpoint"),
            ),
        ),
        "seed": run.baseline["seed"],
        # The output it started from, if any.
        "image_id": run.baseline["image"],
        # The images an experiment is to match.
        "references": await _references(run),
        # What the model looks for in them, most telling first.
        "traits": traits(run),
        "allowed": run.allowed,
        "locks": run.locks,
        "lock_negative": "Negative" in run.locks,
        "images": {"used": model.used(steps), "cap": run.max_images},
        "seconds": {"used": round(run.seconds(), 1), "cap": run.max_seconds},
        "steps": out,
        "stages": _stages(run),
        "pick": offered(run, steps),
        # An experiment's: the step built on, the one asked about, and what
        # it came to.
        "best": experiments.best(run) if experiment else None,
        "asking": experiments.asking(run) if experiment else None,
        "summary": experiments.summary(run, steps, _worded) if experiment else None,
        "held": {
            "n": held.n,
            "change": _worded(held.change),
            "positive": now[0],
            "negative": now[1],
            "before_positive": before[0],
            "before_negative": before[1],
        }
        if held and run.state == model.WAITING and run.reason == "approve"
        else None,
        # Ended with a job ComfyUI wouldn't confirm it stopped.
        "unstopped": {"n": left.n, "batch_id": left.batch_id}
        if left and run.state == model.ENDED
        else None,
        "created_at": run.created_at,
        "ended_at": run.ended_at,
    }


def _stages(run: Run) -> list[dict[str, Any]]:
    """A sweep's stages: those begun, then those still to come."""
    if run.kind != model.SWEEP:
        return []
    begun = run.progress["stages"]
    have = {s["setting"] for s in begun}
    return [
        *({**s, "begun": True} for s in begun),
        *(
            {**sweeps.begin(s, None), "begun": False}
            for s in run.plan["stages"]
            if s["setting"] not in have
        ),
    ]


def _pickable(run: Run) -> bool:
    """The last stage can be picked: it waits for it, or the run ended before
    it was (then the pick only records what the user found)."""
    return run.kind == model.SWEEP and (
        (run.state == model.WAITING and run.reason == "pick")
        or (run.state == model.ENDED and run.reason in ("budget", "time", "stopped"))
    )


def offered(run: Run, steps: list[Step]) -> dict[str, Any] | None:
    """What the user is asked after a stage: the steps to pick among, and
    what can follow (``closer`` per step, as it depends on the pick)."""
    if not _pickable(run):
        return None
    index = len(run.progress["stages"]) - 1
    choices = sweeps.tried(run, steps, index)
    picked = run.progress["stages"][index]["pick"] is not None
    if picked or (run.state == model.ENDED and len(choices) < 2):
        return None
    room = run.state == model.WAITING and model.used(steps) < run.max_images
    upcoming = sweeps.upcoming(run) if room else None
    return {
        "stage": index,
        "steps": [{"n": n, "value": v} for n, v in choices.items()],
        "next": upcoming["setting"] if upcoming else None,
        "closer": {str(n): sweeps.closer(run, steps, n) for n in choices}
        if room
        else {},
    }
