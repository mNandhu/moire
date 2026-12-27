"""Whether a recipe about to be queued is one the user approved: its batch
inputs held against the baseline's, and against those of the step it builds
on. Whoever proposed it isn't asked. Pure.

Everything not named here must be equal to the baseline's, so an input added
later is locked until it is allowed. ``recipe_diff.diff`` isn't used for
this: it leaves out what one side doesn't record.
"""

from __future__ import annotations

import re
from collections.abc import Collection
from typing import Any

from ...metadata.prompt_parse import parse_prompt
from ...tags.names import canonical_name
from ..inputs import characters_of
from . import model

#: The recipe values each setting of a sweep covers. A sampler goes with its
#: scheduler: many only work well with some.
SETTINGS: dict[str, tuple[str, ...]] = {
    "cfg": ("cfg",),
    "steps": ("steps",),
    "sampler": ("sampler", "scheduler"),
    "checkpoint": ("checkpoint",),
}
NUMBERS = ("cfg", "steps")

#: What an experiment may be allowed to change.
CHANGES = ("prompt", "weights")
#: And one that has reference images to match.
MATCH_CHANGES = (*CHANGES, "checkpoint", "settings", "seed")
#: The most tags one step towards a reference changes.
MAX_TAGS = 6
#: And the step that writes the prompt anew from it, what it takes out too.
MAX_DRAFT = 120

# The inputs a prompt is held in, and the composer's own copy of them
# (``COMPOSER_KEYS`` in the frontend's generateForm.ts).
_PROMPT = (
    "base",
    "extra",
    "negative_base",
    "negative_extra",
    "positive",
    "negative",
    "positive_text",
    "negative_text",
    "composer",
)
_COMPOSER = ("prefix", "blocks", "prompt", "negativePreset", "negative")
# Names the run and the step themselves.
_STAMP = "run"


#: The parts of the composer a lock can hold, by the text each writes.
_SECTIONS = {"Prompt": "positive_text", "Negative": "negative_text"}


class Refused(Exception):
    """The recipe has a change that wasn't approved; says which."""


class Unfit(Refused):
    """The recipe isn't one change of the step's: allowed or not, it was
    never what a step is."""


def locked(locks: Collection[str]) -> tuple[set[str], set[str]]:
    """What ``locks`` hold, as the composer names them: the tags (``tag:blue
    eyes``, or the bare name) by their canonical name, and the sides of the
    prompt held whole (``Prompt``, ``Negative``), by the text each writes."""
    sides = {_SECTIONS[x] for x in locks if x in _SECTIONS}
    names = {
        canonical_name(x.removeprefix("tag:")).lower()
        for x in locks
        if x not in _SECTIONS
    }
    return names, sides


def value_of(inputs: dict[str, Any], setting: str) -> Any:
    """What a batch's inputs set for ``setting`` (None: left to the
    workflow). A sampler is ``{sampler, scheduler}``."""
    if setting == "checkpoint":
        return inputs.get("checkpoint")
    sampling = inputs.get("sampling") or {}
    if setting == "sampler":
        return {k: sampling.get(k) for k in SETTINGS["sampler"]}
    return sampling.get(setting)


def with_value(body: dict[str, Any], setting: str, value: Any) -> dict[str, Any]:
    """``body`` with ``setting`` at ``value``."""
    if setting == "checkpoint":
        return {**body, "checkpoint": value}
    put = value if setting == "sampler" else {setting: value}
    return {**body, "sampling": {**(body.get("sampling") or {}), **put}}


def _apart(a: dict[str, Any], b: dict[str, Any], but: tuple[str, ...]) -> str | None:
    """The first input the two don't share, ``but`` aside."""
    for key in sorted({*a, *b} - {_STAMP, *but}):
        if a.get(key) != b.get(key):
            return key
    return None


def check(
    run: model.Run,
    parent: dict[str, Any] | None,
    inputs: dict[str, Any],
    draft: bool = False,
) -> None:
    """Raises :class:`Refused` unless ``inputs`` is what ``run`` may queue:
    the baseline itself with no ``parent``, else one approved change from
    the ``parent``'s inputs, and nothing but approved ones from the
    baseline's. A ``draft`` is the prompt written anew from the references:
    many tags at once, held to the same locks."""
    base = run.baseline["inputs"]
    if "Negative" in run.locks and base.get("negative_text") != inputs.get(
        "negative_text"
    ):
        raise Refused("The negative prompt is locked")
    if parent is None:
        if key := _apart(base, inputs, ()):
            raise Refused(f"The baseline changed ({key})")
        return
    if run.kind == model.SWEEP:
        _sweep(run, base, parent, inputs)
    else:
        _experiment(run, base, parent, inputs, MAX_DRAFT if draft else MAX_TAGS * 2)


# --- A sweep ------------------------------------------------------------------


def approved_values(run: model.Run, setting: str) -> list[Any]:
    """The values ``run`` may give ``setting``: those approved at Start, and
    the closer ones since asked for, which lie between them."""
    values = [
        v
        for s in run.plan.get("stages") or []
        if s["setting"] == setting
        for v in s["values"]
    ]
    if setting not in NUMBERS or not values:
        return values
    start = next(s["start"] for s in run.plan["stages"] if s["setting"] == setting)
    ends = [*values, *([start] if start is not None else [])]
    low, high = min(ends), max(ends)
    return values + [
        v
        for s in run.progress.get("stages") or []
        if s["setting"] == setting and s.get("closer")
        for v in s["values"]
        if low <= v <= high
    ]


def _sweep(
    run: model.Run,
    base: dict[str, Any],
    parent: dict[str, Any],
    inputs: dict[str, Any],
) -> None:
    if key := _apart(base, inputs, ("checkpoint", "sampling")):
        raise Refused(f"A calibration doesn't change the {_plain(key)}")
    sampling, was = inputs.get("sampling") or {}, base.get("sampling") or {}
    known = {k for keys in SETTINGS.values() for k in keys}
    if any(sampling.get(k) != was.get(k) for k in {*sampling, *was} - known):
        raise Refused("A setting outside the calibration changed")
    for setting in SETTINGS:
        value = value_of(inputs, setting)
        if value == value_of(base, setting):
            continue
        if value not in approved_values(run, setting):
            raise Refused(f"That {_plain(setting)} wasn't approved")
    changed = [s for s in SETTINGS if value_of(inputs, s) != value_of(parent, s)]
    if len(changed) != 1:
        raise Refused("A step changes one setting")


# --- An experiment ------------------------------------------------------------

_Piece = tuple[str, str, float]


def _pieces(text: str | None) -> list[_Piece]:
    """A prompt's pieces in order: kind, name and weight."""
    return [
        (
            p.kind,
            canonical_name(p.text).lower()
            if p.kind == "tag"
            else re.sub(r"\s+", " ", p.text.strip().lower()),
            p.weight("comfyui"),
        )
        for p in parse_prompt(text or "", "comfyui")
    ]


def _terms(pieces: list[_Piece]) -> dict[str, float]:
    return {name: w for kind, name, w in pieces if kind in ("tag", "prose")}


def _edits(before: str | None, after: str | None) -> list[tuple[str, str, bool]]:
    """What changed between two prompts, as ``(kind, name, weighted)`` with
    kind ``add``, ``remove`` or ``weigh``. Raises when anything else did: a
    network, the order, a piece said twice."""
    was, now = _pieces(before), _pieces(after)
    a, b = _terms(was), _terms(now)
    edits = [
        *(("remove", n, a[n] != 1) for n in a if n not in b),
        *(("add", n, b[n] != 1) for n in b if n not in a),
        *(("weigh", n, True) for n in a if n in b and a[n] != b[n]),
    ]
    touched = {n for _, n, _ in edits}

    def rest(pieces: list[_Piece]) -> list[_Piece]:
        return [p for p in pieces if p[0] == "network" or p[1] not in touched]

    if rest(was) != rest(now):
        raise Unfit("More of the prompt changed than its tags")
    return edits


def _within(
    run: model.Run, before: dict[str, Any], after: dict[str, Any]
) -> list[tuple[str, str, bool]]:
    names, sides = locked(run.locks)
    out = []
    for side in ("positive_text", "negative_text"):
        for kind, name, weighted in _edits(before.get(side), after.get(side)):
            shown = name.replace("_", " ")
            if side in sides:
                raise Refused(f"The {_plain(side)} is locked")
            if name in names:
                raise Refused(f"{shown} is locked")
            if kind != "weigh" and "prompt" not in run.allowed:
                raise Refused("Only weights may change")
            if weighted and kind != "remove" and "weights" not in run.allowed:
                raise Refused("Weights may not change")
            out.append((side, name, kind))
    return out


def _others(inputs: dict[str, Any]) -> list[Any]:
    """The prompt's parts that aren't text: a character, an embedding."""
    return [
        p
        for side in ("positive", "negative")
        for p in inputs.get(side) or []
        if p.get("kind") != "text"
    ]


def _composed(side: str, inputs: dict[str, Any], base: dict[str, Any]) -> bool:
    """The composer's own ``prompt`` (or ``negative``) is the text that goes
    out under that role; one that isn't in use is as it was."""

    def said(text: Any) -> str:
        return " ".join(str(text or "").split())

    mine = (inputs.get("composer") or {}).get(side)
    parts = inputs.get("positive" if side == "prompt" else "negative") or []
    texts = [p["text"] for p in parts if p.get("role") == "prompt"]
    if mine is None or not texts:
        return mine == (base.get("composer") or {}).get(side)
    # Cut as a part is (inputs._parts).
    return all(said(text) == said(mine[:8000]) for text in texts)


#: What a step towards a reference can change in place of tags.
_OTHERS = ("checkpoint", "sampling", "seed")


def _other(
    run: model.Run,
    base: dict[str, Any],
    parent: dict[str, Any],
    inputs: dict[str, Any],
) -> str | None:
    """The one thing beside the prompt a step towards a reference changed
    from its ``parent``, None for none. Raises unless it, and all the steps
    before it changed, was approved."""
    if inputs.get("seed") != base.get("seed") and "seed" not in run.allowed:
        raise Refused("The seed may not change")
    now, was = inputs.get("checkpoint"), base.get("checkpoint")
    if now != was and now not in (run.plan.get("checkpoints") or []):
        raise Refused("That checkpoint wasn't approved")
    sampling, own = inputs.get("sampling") or {}, base.get("sampling") or {}
    known = {k for s in SETTINGS for k in SETTINGS[s]}
    if any(sampling.get(k) != own.get(k) for k in {*sampling, *own} - known):
        raise Refused("A setting outside the experiment changed")
    for setting in (*NUMBERS, "sampler"):
        value = value_of(inputs, setting)
        if value != value_of(base, setting) and {
            "setting": setting,
            "value": value,
        } not in (run.plan.get("settings") or []):
            raise Refused(f"That {_plain(setting)} wasn't approved")
    changed = [
        *(k for k in ("checkpoint", "seed") if inputs.get(k) != parent.get(k)),
        *(
            s
            for s in (*NUMBERS, "sampler")
            if value_of(inputs, s) != value_of(parent, s)
        ),
    ]
    if len(changed) > 1:
        raise Unfit("A step changes one setting")
    return changed[0] if changed else None


def _experiment(
    run: model.Run,
    base: dict[str, Any],
    parent: dict[str, Any],
    inputs: dict[str, Any],
    most: int,
) -> None:
    matching = bool(run.plan.get("references"))
    other = _other(run, base, parent, inputs) if matching else None
    if key := _apart(base, inputs, (*_PROMPT, *_OTHERS) if matching else _PROMPT):
        raise Refused(f"An experiment doesn't change the {_plain(key)}")
    mine, theirs = inputs.get("composer") or {}, base.get("composer") or {}
    if _apart(theirs, mine, _COMPOSER) or _others(base) != _others(inputs):
        raise Refused("An experiment changes tags only")
    worn = {
        canonical_name(x).lower()
        for c in characters_of(base)
        for x in [*(c.get("tags") or []), *((c.get("outfit") or {}).get("tags") or [])]
    }
    for side in ("prompt", "negative"):
        if not _composed(side, inputs, base):
            raise Refused("The composer doesn't say what the prompt does")
    if any(name in worn for _, name, _ in _within(run, base, inputs)):
        raise Refused("An experiment doesn't change a character")
    edits = _within(run, parent, inputs)
    if other:
        if edits:
            raise Unfit(f"A step changes the {_plain(other)} or the prompt")
        return
    if matching:
        if not 0 < len(edits) <= most:
            raise Unfit("A step changes a few tags")
        return
    kinds = sorted(kind for _, _, kind in edits)
    one_side = len({side for side, _, _ in edits}) == 1
    if not (len(edits) == 1 or (kinds == ["add", "remove"] and one_side)):
        raise Unfit("A step changes one tag" if edits else "The step changes nothing")


_NAMES = {
    "cfg": "CFG",
    "loras": "LoRAs",
    "positive_text": "prompt",
    "negative_text": "negative prompt",
}


def _plain(key: str) -> str:
    return _NAMES.get(key, key.replace("_", " "))
