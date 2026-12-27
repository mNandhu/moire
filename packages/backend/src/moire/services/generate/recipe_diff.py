"""A recipe as compared values, and what differs between two: what a batch
ran with (:func:`from_batch`, or a file's metadata with
:func:`from_metadata`) and the changes from one to the other (:func:`diff`).
Trials and comparisons (``services/llm/trials.py``) and runs
(:mod:`.runs`) both read recipes through this. Pure.

A diff is for showing and for evidence: it leaves out what one side doesn't
record. What a run may queue is decided by :mod:`.runs.permit`, which
compares every input.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from ..metadata import gen_metadata
from ..metadata.model_names import model_stem
from ..metadata.prompt_parse import parse_prompt
from .generator_graph import SAMPLING, slot_value

#: The most prompt terms a snapshot keeps per side: past it, the rest are
#: cut and the snapshot says so.
MAX_TERMS = 200
#: The most diff entries kept.
MAX_CHANGES = 40

#: The recipe fields compared besides the prompt terms, in diff order.
SCALARS = ("checkpoint", "workflow", "width", "height", *SAMPLING)
#: Fields a diff entry can name.
FIELDS = ("prompt", "negative", "lora", "character", *SCALARS)

#: Labels for a field, as the model and the UI read them.
LABELS = {
    "prompt": "Prompt",
    "negative": "Negative",
    "lora": "LoRA",
    "character": "Character",
    "checkpoint": "Checkpoint",
    "workflow": "Workflow",
    "width": "Width",
    "height": "Height",
    "sampler": "Sampler",
    "scheduler": "Scheduler",
    "steps": "Steps",
    "cfg": "CFG",
}


# --- Snapshots ----------------------------------------------------------------


def _num(x: Any) -> float | int | None:
    if isinstance(x, bool) or not isinstance(x, (int, float)):
        return None
    return int(x) if float(x).is_integer() else round(float(x), 4)


def _text(x: Any, limit: int = 400) -> str | None:
    return x.strip()[:limit] if isinstance(x, str) and x.strip() else None


def terms(text: str | None) -> list[str]:
    """A prompt's terms as compared: each tag or prose piece once, lowercased,
    with its weight when not 1 (``fog:1.1``). Networks (``<lora:...>``) are
    compared as LoRAs, not here."""
    out: dict[str, str] = {}
    for p in parse_prompt(text or "", "comfyui"):
        if p.kind not in ("tag", "prose"):
            continue
        name = (
            re.sub(r"\s+", "_", p.text.strip().lower())
            if p.kind == "tag"
            else p.text.strip().lower()
        )
        if not name or name in out:
            continue
        w = p.weight("comfyui")
        out[name] = name if w == 1 else f"{name}:{_num(w)}"
    return list(out.values())


def graph_hash(gen: dict[str, Any] | None) -> str | None:
    """A Generator's graph and slots as one short hash: two snapshots that
    differ here ran different workflow graphs."""
    if not gen:
        return None
    raw = json.dumps([gen.get("graph"), gen.get("slots")], sort_keys=True, default=str)
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def _loras(items: Any) -> list[str]:
    out: dict[str, str] = {}
    for lo in items or []:
        if not isinstance(lo, dict) or not isinstance(lo.get("name"), str):
            continue
        stem = model_stem(lo["name"]).lower()
        if stem and stem not in out:
            s = _num(lo.get("strength", 1.0))
            out[stem] = stem if s in (None, 1) else f"{stem}:{s}"
    return list(out.values())


def _cut(items: list[str], missing: list[str], label: str) -> list[str]:
    if len(items) > MAX_TERMS:
        missing.append(f"{label} cut to {MAX_TERMS} terms")
    return items[:MAX_TERMS]


def from_batch(
    inputs: dict[str, Any],
    gen: dict[str, Any] | None,
    *,
    seed: int | None,
    index: int | None,
    images: int | None,
    generator_id: str | None,
    created_at: float | None = None,
) -> dict[str, Any]:
    """The recipe a Moiré batch ran with, as values. What the batch left to
    its Generator (a checkpoint, size or sampling slot not set) is read from
    the Generator's graph, unless a user's Generator was changed after the
    batch ran (``gen["updated_at"]`` past ``created_at``): then it is
    missing, not today's default. ``seed``/``index``: the request's seed and the output's
    place in its request (None for a trial, which has several). Pure."""
    missing: list[str] = []
    # Moiré's own graph changes only with the app, and its row is made on
    # first read (after older batches): only a user's workflow can be stale.
    stale = bool(
        gen
        and gen.get("kind") != "builtin"
        and created_at is not None
        and isinstance(gen.get("updated_at"), (int, float))
        and gen["updated_at"] > created_at
    )
    if gen is None:
        missing.append("workflow gone")
    elif stale:
        missing.append("workflow edited since it ran")
    sampling = (
        inputs.get("sampling") if isinstance(inputs.get("sampling"), dict) else {}
    )
    out: dict[str, Any] = {
        "source": "batch",
        "workflow": generator_id,
        "graph": None if stale else graph_hash(gen),
    }
    for key in ("checkpoint", "width", "height", *SAMPLING):
        given = (
            inputs.get(key)
            if key in ("checkpoint", "width", "height")
            else sampling.get(key)
        )
        if given is None and gen and not stale:
            given = slot_value(
                gen.get("graph") or {}, (gen.get("slots") or {}).get(key)
            )
        value = (
            _num(given) if key in ("width", "height", "steps", "cfg") else _text(given)
        )
        out[key] = value
    if out["checkpoint"]:
        out["checkpoint"] = model_stem(out["checkpoint"])
    chars = inputs.get("characters")
    if not isinstance(chars, list):
        one = inputs.get("character")
        chars = [one] if isinstance(one, dict) else []
    # The characters' own tags (and outfits) are in the composed prompt, but
    # they change with the character: compared there, not term by term.
    worn = {
        re.sub(r"\s+", "_", str(w).strip().lower())
        for c in chars
        if isinstance(c, dict)
        for w in [
            *(c.get("tags") or []),
            *(
                (c.get("outfit") or {}).get("tags") or []
                if isinstance(c.get("outfit"), dict)
                else []
            ),
        ]
    }
    composed = terms(inputs.get("positive_text"))
    prompt = [x for x in composed if term_name(x) not in worn]
    out["prompt"] = _cut(prompt, missing, "prompt")
    # Kept apart, for a diff against a recipe that names no characters.
    out["worn"] = [x for x in composed if term_name(x) in worn][:MAX_TERMS]
    out["negative"] = _cut(terms(inputs.get("negative_text")), missing, "negative")
    char_loras = [
        c.get("lora")
        for c in chars
        if isinstance(c, dict) and isinstance(c.get("lora"), dict)
    ]
    picked = [*char_loras, *(inputs.get("loras") or [])]
    written = gen_metadata.prompt_loras(inputs.get("positive_text"))
    if written and (gen is None or stale):
        missing.append("lora")  # whether it read them can't be told
    elif written and (gen.get("slots") or {}).get("lora_text"):
        picked += written
    out["lora"] = _loras(picked)
    out["character"] = [
        str(c["tag"])[:200] for c in chars if isinstance(c, dict) and c.get("tag")
    ]
    out["seed"] = seed if isinstance(seed, int) else None
    out["index"] = index if isinstance(index, int) else None
    out["images"] = images if isinstance(images, int) else None
    if out["seed"] is None and index is not None:
        missing.append("seed")
    out["missing"] = missing
    return out


def from_metadata(
    gen: dict[str, Any] | None, *, width: Any = None, height: Any = None
) -> dict[str, Any]:
    """The recipe an image's scanned generation metadata records: only what
    the file says, the rest listed as missing. Pure."""
    gen = gen if isinstance(gen, dict) else {}
    missing: list[str] = []
    out: dict[str, Any] = {"source": "metadata", "workflow": None, "graph": None}
    model = _text(gen.get("model"))
    out["checkpoint"] = model_stem(model) if model else None
    out["width"], out["height"] = _num(width), _num(height)
    for key in SAMPLING:
        v = gen.get(key)
        out[key] = _num(v) if key in ("steps", "cfg") else _text(v)
    out["prompt"] = _cut(terms(gen.get("prompt")), missing, "prompt")
    # Not recorded is unknown (None), never empty: the diff leaves it out.
    out["negative"] = (
        _cut(terms(gen.get("negative")), missing, "negative")
        if isinstance(gen.get("negative"), str)
        else None
    )
    out["lora"] = _loras(gen.get("loras"))
    # A file names no Moiré characters: their tags are in its prompt.
    out["character"] = None
    out["seed"] = gen.get("seed") if isinstance(gen.get("seed"), int) else None
    out["index"] = None
    out["images"] = None
    # The scheduler is never read from a file: not a gap in this one.
    for key in ("prompt", "seed", "checkpoint", "sampler", "steps", "cfg"):
        if out.get(key) in (None, []):
            missing.append(key)
    out["missing"] = missing
    return out


# --- Diff ---------------------------------------------------------------------


def term_name(term: str) -> str:
    """A term's name without its weight (``fog:1.1`` → ``fog``)."""
    head, sep, tail = term.rpartition(":")
    return head if sep and re.fullmatch(r"-?\d+(?:\.\d+)?", tail) else term


def _lists(field: str, before: list[str], after: list[str]) -> list[dict[str, Any]]:
    """Each term added, removed or reweighted, in the order they appear."""
    b = {term_name(x): x for x in before}
    a = {term_name(x): x for x in after}
    out: list[dict[str, Any]] = []
    for name, x in b.items():
        if name not in a:
            out.append({"field": field, "before": x, "after": None})
        elif a[name] != x:
            out.append({"field": field, "before": x, "after": a[name]})
    for name, x in a.items():
        if name not in b:
            out.append({"field": field, "before": None, "after": x})
    return out


def _worn_too(
    base: dict[str, Any], trial: dict[str, Any], before: list[str], after: list[str]
) -> tuple[list[str], list[str]]:
    """The prompt terms of both sides to compare, their characters' own tags
    (``worn``) among them unless the characters differ. Then those count as
    the character's change, but a tag only moved between the prompt and a
    character's tags is still in the picture: no change either. Pure."""
    b_worn, a_worn = base.get("worn") or [], trial.get("worn") or []
    b_cast, a_cast = base.get("character"), trial.get("character")
    if b_cast is None or a_cast is None or set(b_cast) == set(a_cast):
        return before + b_worn, after + a_worn
    return (
        before + [x for x in b_worn if x in after],
        after + [x for x in a_worn if x in before],
    )


def _norm(field: str, value: Any) -> str | None:
    """A proposal's value as a diff entry spells it."""
    if value in (None, ""):
        return None
    s = str(value).strip()
    if field in ("prompt", "negative"):
        got = terms(s)
        return got[0] if got else s.lower().replace(" ", "_")
    return s.lower()


def _explains(entry: dict[str, Any], change: dict[str, Any]) -> bool:
    f = entry["field"]
    if _field(change.get("field")) != f:
        return False
    before, after = _norm(f, change.get("before")), _norm(f, change.get("after"))
    if entry["after"] is not None and after is not None:
        return term_name(str(entry["after"]).lower()) == term_name(after)
    if entry["after"] is None and before is not None and entry["before"] is not None:
        return term_name(str(entry["before"]).lower()) == term_name(before)
    return False


def _field(raw: Any) -> str | None:
    s = str(raw or "").strip().lower()
    return {"characters": "character", "loras": "lora", "model": "checkpoint"}.get(
        s, s
    ) or None


def explaining(
    entries: list[dict[str, Any]], proposed: list[dict[str, Any]] | None
) -> list[dict[str, Any]] | None:
    """The ``proposed`` changes that explain a diff entry, each once: all a
    trial keeps of them, since the same diff comes out of these alone."""
    if proposed is None:
        return None
    out: list[dict[str, Any]] = []
    for c in proposed:
        if c not in out and any(_explains(e, c) or _swap(e, c) for e in entries):
            out.append(c)
    return [
        {
            "field": c.get("field"),
            "before": (c.get("before") or "")[:200] or None,
            "after": (c.get("after") or "")[:200] or None,
        }
        for c in out[-60:]
    ]


def diff(
    base: dict[str, Any] | None,
    trial: dict[str, Any] | None,
    proposed: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """What the trial changed from the baseline, from the two snapshots: an
    entry per term added, removed or reweighted, per LoRA, character and
    setting. A field either doesn't record is left out (its snapshot
    lists it as missing). The characters' own tags count as prompt terms
    unless the characters differ (:func:`_worn_too`). Each entry is ``by`` "proposal" when the applied
    ``proposed`` changes explain it, "user" when they don't, and has no
    ``by`` when what was applied is unknown (``proposed`` None).

    A remove and an add the proposal made as one swap (``before`` and
    ``after`` both set) count as one change; otherwise each term counts on
    its own, so an unexplained edit never hides inside another. Pure."""
    if not base or not trial:
        return []
    out: list[dict[str, Any]] = []
    for f in ("prompt", "negative", "lora", "character"):
        gaps = [*base.get("missing", []), *trial.get("missing", [])]
        if base.get(f) is None or trial.get(f) is None or f in gaps:
            continue
        before, after = list(base[f]), list(trial[f])
        if f == "prompt":
            before, after = _worn_too(base, trial, before, after)
        out += _lists(f, before, after)
    for f in SCALARS:
        b, a = base.get(f), trial.get(f)
        if b is None or a is None:
            continue  # unknown on one side: no claim it changed
        if str(b).lower() != str(a).lower():
            out.append({"field": f, "before": b, "after": a})
    if proposed is None:
        return out[:MAX_CHANGES]
    # Swaps the proposal made: its remove and add as one entry.
    for c in proposed:
        f = _field(c.get("field"))
        if not (c.get("before") and c.get("after")) or f not in ("prompt", "negative"):
            continue
        gone = next(
            (
                e
                for e in out
                if e["field"] == f
                and e["after"] is None
                and _explains(e, {**c, "after": None})
            ),
            None,
        )
        came = next(
            (
                e
                for e in out
                if e["field"] == f and e["before"] is None and _explains(e, c)
            ),
            None,
        )
        if gone and came:
            out.remove(came)
            gone["after"] = came["after"]
    for e in out:
        e["by"] = (
            "proposal"
            if any(_explains(e, c) or _swap(e, c) for c in proposed)
            else "user"
        )
    return out[:MAX_CHANGES]


def _swap(entry: dict[str, Any], change: dict[str, Any]) -> bool:
    f = entry["field"]
    if (
        _field(change.get("field")) != f
        or entry["before"] is None
        or entry["after"] is None
    ):
        return False
    b, a = _norm(f, change.get("before")), _norm(f, change.get("after"))
    return (
        b is not None
        and a is not None
        and term_name(str(entry["before"]).lower()) == term_name(b)
        and term_name(str(entry["after"]).lower()) == term_name(a)
    )


def describe(entry: dict[str, Any]) -> str:
    """A diff entry as one line: ``Prompt +rim_lighting``, ``CFG 5 → 7``,
    ``Prompt soft_light → rim_light`` (the user's edit marked)."""
    label = LABELS.get(entry.get("field") or "", str(entry.get("field")))
    b, a = entry.get("before"), entry.get("after")
    if b is None:
        text = f"{label} +{a}"
    elif a is None:
        text = f"{label} -{b}"
    else:
        text = f"{label} {b} → {a}"
    return text + (" (the user's own edit)" if entry.get("by") == "user" else "")
