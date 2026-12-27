"""Calibration: which settings a workflow lets a run try, the values to
propose around its own, and what a sweep does next. One setting per stage,
all else as it was; after a stage the user picks. Pure but for
:meth:`SweepPlanner.approve`, which reads what ComfyUI has installed.

A sweep's plan is ``{stages: [{setting, start, values}]}``, ``start`` being
the baseline's own value, which is never in ``values``: its image is the
baseline's. Its ``progress`` is ``{stages: [...]}``, the stages begun:
``{setting, values, start, base, pick, closer, of}``. ``base`` is the step
the stage changes (None: the baseline), ``pick`` the step picked, ``of`` the
stage a closer one looks closer at.
"""

from __future__ import annotations

from typing import Any

from .. import comfy_models
from ..batches import checkpoint_default
from ..errors import Invalid
from ..generator_graph import sampling_defaults
from ..inputs import replay_body
from ..limits import CFG_RANGE, STEPS_RANGE
from . import model, permit
from .model import Run, Step

SETTINGS = tuple(permit.SETTINGS)
NUMBERS = permit.NUMBERS
LIMITS = {"cfg": CFG_RANGE, "steps": STEPS_RANGE}
NAMES = {
    "cfg": "CFG",
    "steps": "Steps",
    "sampler": "Sampler",
    "checkpoint": "Checkpoint",
}
#: The most values one setting can be given.
MAX_VALUES = 12

#: Two values either side of the workflow's own: enough to see a trend and
#: which way to go on, at four images a setting. A CFG 1.5 apart is told apart
#: by eye; a distilled model's (under 3) shows it at 0.5. Steps go by their
#: share, so 4 and 28 both get sensible ones.
CFG_APART, CFG_APART_LOW, CFG_LOW = 1.5, 0.5, 3
STEPS_SHARES = (0.6, 0.8, 1.25, 1.5)
#: Under CFG 1 a sampler turns away from the prompt.
CFG_LEAST = 1
#: Pairs known to work together on most models, unlike each other first. Only
#: those installed are proposed.
SAMPLERS = (
    ("euler_ancestral", "normal"),
    ("dpmpp_2m", "karras"),
    ("euler", "normal"),
    ("dpmpp_2m_sde", "karras"),
    ("dpmpp_sde", "karras"),
    ("uni_pc", "simple"),
)
MAX_SAMPLERS = 4


def current(gen: dict[str, Any], inputs: dict[str, Any], setting: str) -> Any:
    """What ``setting`` is in this recipe: its own, else the workflow's."""
    if setting == "checkpoint":
        return inputs.get("checkpoint") or checkpoint_default(gen) or None
    own = sampling_defaults(gen["graph"], gen["slots"])
    given = {**own, **(inputs.get("sampling") or {})}
    if setting == "sampler":
        return {k: given.get(k) for k in permit.SETTINGS["sampler"]}
    return given.get(setting)


def missing(gen: dict[str, Any], setting: str) -> str | None:
    """Why this workflow can't try ``setting``; None when it can."""
    slot = {"sampler": "sampler"}.get(setting, setting)
    if not gen["slots"].get(slot):
        return f"This workflow has no {_name(setting)} setting"
    return None


def _name(setting: str) -> str:
    return "CFG" if setting == "cfg" else setting


def _tidy(setting: str, value: float) -> float | int:
    if setting == "steps":
        return int(value + 0.5)
    value = round(value, 2)
    return int(value) if float(value).is_integer() else value


def around(setting: str, own: float) -> list[float | int]:
    """The values proposed around the workflow's own CFG or steps."""
    if setting == "cfg":
        apart = CFG_APART_LOW if own < CFG_LOW else CFG_APART
        raw = [own + k * apart for k in (-2, -1, 1, 2)]
        low, high = CFG_LEAST, CFG_RANGE[1]
    else:
        raw = [own * share for share in STEPS_SHARES]
        low, high = STEPS_RANGE
    tidy = [_tidy(setting, v) for v in raw]
    return list(dict.fromkeys(v for v in tidy if low <= v <= high and v != own))


def pairs(own: dict[str, Any], scheduler: bool, installed: dict[str, list[str]]):
    """The samplers proposed beside the workflow's own, each with its
    scheduler (None when the workflow has no setting for it)."""
    out: list[dict[str, Any]] = []
    for s, c in SAMPLERS:
        if s not in installed["sampler"]:
            continue
        if scheduler and c not in installed["scheduler"]:
            continue
        value = {"sampler": s, "scheduler": c if scheduler else own.get("scheduler")}
        if value != own and value not in out:
            out.append(value)
    return out[:MAX_SAMPLERS]


async def proposals(
    gen: dict[str, Any], inputs: dict[str, Any], checkpoints: list[str]
) -> list[dict[str, Any]]:
    """Every setting with its value now, the values proposed, and why it
    can't be tried when it can't. A checkpoint is only the user's to name."""
    out = []
    for setting in SETTINGS:
        why = missing(gen, setting)
        own = None if why else current(gen, inputs, setting)
        values: list[Any] = []
        if why is None:
            if setting == "checkpoint":
                values = [c for c in dict.fromkeys(checkpoints) if c != own]
            elif setting == "sampler":
                values = pairs(
                    own,
                    bool(gen["slots"].get("scheduler")),
                    await comfy_models.sampling(),
                )
                if not values:
                    why = "ComfyUI has none of the samplers to compare"
            elif not isinstance(own, (int, float)):
                why = f"This workflow doesn't say its {_name(setting)}"
            else:
                values = around(setting, own)
        out.append({"setting": setting, "start": own, "values": values, "why": why})
    return out


async def checked(
    gen: dict[str, Any], inputs: dict[str, Any], stages: Any, locks: list[str]
) -> list[dict[str, Any]]:
    """The stages the user approves, checked: settings the workflow has, each
    once and unlocked, with values it can take. Raises Invalid."""
    if not isinstance(stages, list) or not stages:
        raise Invalid("Choose a setting to calibrate")
    out: list[dict[str, Any]] = []
    for stage in stages:
        setting = stage.get("setting")
        if setting not in SETTINGS:
            raise Invalid("Unknown setting")
        if any(s["setting"] == setting for s in out):
            raise Invalid(f"{NAMES[setting]} is there twice")
        if why := missing(gen, setting):
            raise Invalid(why)
        if setting in locks:
            raise Invalid(f"{NAMES[setting]} is locked")
        own = current(gen, inputs, setting)
        values: list[Any] = []
        for raw in stage.get("values") or []:
            value = await _value(gen, setting, raw)
            if value != own and value not in values:
                values.append(value)
        if not values:
            raise Invalid(f"Choose another value for {NAMES[setting]}")
        if len(values) > MAX_VALUES:
            raise Invalid(f"At most {MAX_VALUES} values for one setting")
        out.append({"setting": setting, "start": own, "values": values})
    return out


async def _value(gen: dict[str, Any], setting: str, raw: Any) -> Any:
    name = NAMES[setting]
    if setting in NUMBERS:
        if isinstance(raw, bool) or not isinstance(raw, (int, float)):
            raise Invalid(f"{name} is a number")
        low, high = LIMITS[setting]
        if not low <= raw <= high:
            raise Invalid(f"{name} goes from {low} to {high}")
        return _tidy(setting, raw)
    if setting == "checkpoint":
        if raw not in (await comfy_models.installed())["checkpoint"]:
            raise Invalid("ComfyUI doesn't have that checkpoint")
        return raw
    if not isinstance(raw, dict):
        raise Invalid("Unknown sampler")
    have = await comfy_models.sampling()
    sampler, scheduler = raw.get("sampler"), raw.get("scheduler")
    if not gen["slots"].get("scheduler"):
        scheduler = None
    elif scheduler not in have["scheduler"]:
        raise Invalid("ComfyUI doesn't have that scheduler")
    if sampler not in have["sampler"]:
        raise Invalid("ComfyUI doesn't have that sampler")
    return {"sampler": sampler, "scheduler": scheduler}


def label(setting: str, value: Any) -> str:
    """A value in words: ``CFG 7``."""
    if setting == "sampler":
        return " ".join(str(x) for x in (value or {}).values() if x)
    if setting == "checkpoint":
        return str(value)
    return f"{NAMES[setting]} {value}" if setting == "cfg" else f"{value} steps"


# --- Where a sweep is ---------------------------------------------------------


def begin(plan_stage: dict[str, Any], base: int | None) -> dict[str, Any]:
    return {**plan_stage, "base": base, "pick": None, "closer": False, "of": None}


def stage_steps(steps: list[Step], index: int) -> list[Step]:
    return [s for s in steps if s.data.get("stage") == index]


def base_of(steps: list[Step], stage: dict[str, Any]) -> Step | None:
    """The step a stage changes: the baseline's, or an earlier pick."""
    if stage["base"] is None:
        return model.baseline_step(steps)
    return next((s for s in steps if s.n == stage["base"]), None)


def tried(run: Run, steps: list[Step], index: int) -> dict[int, Any]:
    """The images a stage is picked among, by step: its own, those of the
    stages it looks closer at, and the one it began from; each its value."""
    stages = run.progress["stages"]
    root = stages[index]["of"] if stages[index]["closer"] else index
    out: dict[int, Any] = {}
    first = base_of(steps, stages[root])
    if first is not None:
        out[first.n] = stages[root]["start"]
    for i in range(root, index + 1):
        for s in stage_steps(steps, i):
            if s.state in model.MADE:
                out[s.n] = s.data["value"]
    return out


def closer(run: Run, steps: list[Step], pick: int) -> list[float | int]:
    """The values halfway from the picked one to its neighbours among those
    tried in the last stage."""
    index = len(run.progress["stages"]) - 1
    setting = run.progress["stages"][index]["setting"]
    if setting not in NUMBERS:
        return []
    values = tried(run, steps, index)
    at = values.get(pick)
    known = sorted(v for v in values.values() if isinstance(v, (int, float)))
    if at not in known:
        return []
    below = [v for v in known if v < at][-1:]
    above = [v for v in known if v > at][:1]
    halves = [_tidy(setting, (at + v) / 2) for v in (*below, *above)]
    return [v for v in dict.fromkeys(halves) if v not in known]


def upcoming(run: Run) -> dict[str, Any] | None:
    """The approved stage after those begun, if any."""
    begun = {s["setting"] for s in run.progress["stages"]}
    return next((s for s in run.plan["stages"] if s["setting"] not in begun), None)


def following(
    run: Run, steps: list[Step], picked: int, then: str
) -> dict[str, Any] | None:
    """The stage after the last one's pick: ``then`` is the ``next`` setting,
    ``closer`` values, or ``finish`` for none."""
    if then == "finish":
        return None
    if run.state == model.ENDED:
        raise Invalid("This run has ended")
    if model.used(steps) >= run.max_images:
        raise Invalid("Its images are used up")
    if then == "next":
        plan_stage = upcoming(run)
        if plan_stage is None:
            raise Invalid("There is no other setting")
        return begin(plan_stage, picked)
    if then != "closer":
        raise Invalid("Unknown answer")
    values = closer(run, steps, picked)
    if not values:
        raise Invalid("There are no closer values to try")
    index = len(run.progress["stages"]) - 1
    last = run.progress["stages"][index]
    return {
        "setting": last["setting"],
        "start": tried(run, steps, index)[picked],
        "values": values,
        "base": picked,
        "pick": None,
        "closer": True,
        "of": last["of"] if last["closer"] else index,
    }


class SweepPlanner:
    async def approve(self, asked: model.Asked) -> model.Approved:
        stages = await checked(
            asked.generator, asked.inputs, asked.plan.get("stages"), asked.locks
        )
        return model.Approved(
            plan={"stages": stages},
            allowed=[s["setting"] for s in stages],
            progress={"stages": [begin(stages[0], None)]},
        )

    async def next(self, run: Run, steps: list[Step]) -> model.Move:
        index = len(run.progress["stages"]) - 1
        stage = run.progress["stages"][index]
        base = base_of(steps, stage)
        assert base is not None  # the engine asks once the baseline is made
        setting = stage["setting"]
        done = [
            s.data["value"] for s in stage_steps(steps, index) if model.spent(s, run)
        ]
        for value in stage["values"]:
            if value not in done:
                return model.Next(
                    body=permit.with_value(replay_body(base.inputs), setting, value),
                    parent=base.n,
                    label=label(setting, value),
                    data={"stage": index, "setting": setting, "value": value},
                )
        return model.Wait("pick")
