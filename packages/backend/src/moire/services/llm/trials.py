"""Trials and comparisons (docs/dev/llm-memory.md, M3): what a batch built
from a baseline image changed, and what the user said of the result.

A **trial** is a batch queued on a Conversation branch that builds from a
baseline image. Its snapshot copies the recipe the baseline actually ran
with (from its batch, else its scanned metadata) and the trial's recipe at
queue time, as values: deleting a batch never changes one. The **diff** is
computed here from the two snapshots, never from the model's proposal, since
the user can edit after applying; an entry the applied proposal doesn't
explain is marked as the user's.

A **comparison** is the user's judgment of two images: their preference
(first, second, both, neither, or split by aspect) kept apart from the
trial's intended effect (better, worse, unchanged, mixed). Only such an
explicit judgment is an **outcome**; applying, queueing again, deleting,
silence and the model's own reading never are.

:func:`assess` says what one outcome can teach (a change-level lead, a
recipe-level result only, or nothing, with the reasons confidence is
lower) and :func:`observations` derives, at read time, what several teach
together. Neither is stored, so forgetting the events leaves nothing
behind. Everything here is pure; storage lives in ``trial_store``.

Not the ``strengths`` module's "trials" (each prompted tag of a generated
image the tagger read): a trial here is a whole batch built on purpose.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Literal

from ..generate.generator_graph import SAMPLING, slot_value
from ..metadata.model_names import model_stem
from ..metadata.prompt_parse import parse_prompt
from .strengths import ckpt_key

PREFERENCES = ("first", "second", "both", "neither", "split")
SIDES = ("first", "second", "both", "neither")
EFFECTS = ("better", "worse", "unchanged", "mixed")
ROLES = ("baseline", "trial", "other")
Level = Literal["change", "recipe", "none", "preference"]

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
    out["lora"] = _loras([*char_loras, *(inputs.get("loras") or [])])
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
    setting. A field the baseline doesn't record is left out (its snapshot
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
        if base.get(f) is None or trial.get(f) is None or f in base.get("missing", []):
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


# --- What one outcome can teach ---------------------------------------------


def roles(
    first: dict[str, Any],
    second: dict[str, Any],
    baseline: str | None,
    batch: int | None,
) -> tuple[str, str]:
    """Each compared image's part in the trial: the baseline, an output of
    the trial batch, or another image."""

    def role(img: dict[str, Any]) -> str:
        if baseline and img.get("image") == baseline:
            return "baseline"
        if batch is not None and img.get("batch") == batch:
            return "trial"
        return "other"

    return role(first), role(second)


def assess(
    trial: dict[str, Any] | None,
    first: dict[str, Any],
    second: dict[str, Any],
) -> dict[str, Any]:
    """What a comparison of ``first`` and ``second`` can teach about
    ``trial`` (its ``baseline``/``trial`` snapshots and ``diff``): a
    change-level lead only for one change, the same seed, the same output
    in its request, the same workflow graph and nothing missing; a
    recipe-level result otherwise, with each reason confidence is lower;
    nothing when nothing changed; preference only when the pair isn't the
    baseline and a trial output. Pure."""
    if not trial:
        return {"level": "preference", "changes": [], "reasons": ["not a trial"]}
    base, run = trial.get("baseline") or {}, trial.get("trial") or {}
    r1, r2 = roles(first, second, trial.get("baseline_image"), trial.get("batch"))
    if {r1, r2} != {"baseline", "trial"}:
        return {
            "level": "preference",
            "changes": trial.get("diff") or [],
            "reasons": ["not the baseline beside one of the trial's outputs"],
        }
    out_img = first if r1 == "trial" else second
    changes = list(trial.get("diff") or [])
    reasons: list[str] = []
    if base.get("source") == "metadata":
        reasons.append("baseline recipe read from its file's metadata")
    elif base.get("source") != "batch":
        reasons.append("baseline recipe unknown")
    lacks = [m for m in base.get("missing") or [] if not m.startswith("workflow")]
    reasons += [m for m in base.get("missing") or [] if m.startswith("workflow")]
    if lacks:
        reasons.append("baseline lacks " + ", ".join(lacks))
    for m in run.get("missing") or []:
        reasons.append(f"trial {m}")
    bseed, tseed = base.get("seed"), out_img.get("seed")
    if bseed is None:
        if "seed" not in lacks:
            reasons.append("baseline seed unknown")
    elif tseed is None:
        reasons.append("trial output's seed unknown")
    elif bseed != tseed:
        reasons.append("different seed")
    bi, ti = base.get("index"), out_img.get("index")
    if bi is not None and ti is not None and bi != ti:
        reasons.append("different output in its batch")
    elif (bi is None) != (ti is None) and bseed is not None:
        reasons.append("output position unknown")
    if base.get("graph") and run.get("graph") and base["graph"] != run["graph"]:
        reasons.append("different workflow graph")
    if not changes:
        return {
            "level": "none",
            "changes": [],
            "reasons": ["nothing changed from the baseline", *reasons],
        }
    reasons = list(dict.fromkeys(reasons))
    level: Level = "change" if len(changes) == 1 and not reasons else "recipe"
    if len(changes) > 1:
        reasons.insert(0, f"{len(changes)} changes at once")
    return {"level": level, "changes": changes, "reasons": reasons}


# --- What several teach together --------------------------------------------


def _signature(changes: list[dict[str, Any]]) -> tuple:
    return tuple(
        sorted(
            (c.get("field"), str(c.get("before")), str(c.get("after"))) for c in changes
        )
    )


def _trial_effect(effects: list[str]) -> str:
    uniq = set(effects)
    return effects[0] if len(uniq) == 1 else "mixed"


def observations(outcomes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """What ``outcomes`` teach, derived on every read and never stored.

    Each outcome: ``trial`` (a key for its trial batch), ``first``/``second``
    images, ``branch`` it was judged on, ``effect`` (None for a preference only), ``preferred`` (whether
    the trial's output was the one preferred: True, False or None),
    ``aspect``, ``checkpoint``, ``workflow``, ``at`` and its :func:`assess`
    result (``level``, ``changes``, ``reasons``).

    A trial counts once: for each pair only its latest judgment on each
    branch (one branch's never replaces another's), and
    siblings of one batch together (mixed when they disagree). Trials group
    by checkpoint (:func:`.strengths.ckpt_key`: each version is its own),
    workflow, aspect, level and changes (an unknown checkpoint never merges
    with another). "Better" supports, "worse"
    contradicts, unchanged and mixed count only in the total. Preference
    is counted apart and never implies an effect. The group judged last
    comes last. Pure."""
    latest: dict[tuple, dict[str, Any]] = {}
    for o in sorted(outcomes, key=lambda o: o.get("at") or 0):
        pair = tuple(sorted((str(o.get("first")), str(o.get("second")))))
        latest[(o.get("trial"), o.get("branch"), pair)] = o
    by_trial: dict[Any, list[dict[str, Any]]] = {}
    for (trial, _, _), o in latest.items():
        if trial is None or o.get("level") not in ("change", "recipe"):
            continue
        by_trial.setdefault(trial, []).append(o)
    groups: dict[tuple, dict[str, Any]] = {}
    for trial, outs in by_trial.items():
        effects = [o["effect"] for o in outs if o.get("effect") in EFFECTS]
        prefs = [o.get("preferred") for o in outs if o.get("preferred") is not None]
        head = outs[-1]
        ckpt = head.get("checkpoint")
        key = (
            ckpt_key(ckpt) or ("unknown", trial),
            head.get("workflow"),
            head.get("aspect") or "",
            head["level"],
            _signature(head.get("changes") or []),
        )
        g = groups.setdefault(
            key,
            {
                "checkpoint": ckpt,
                "workflow": head.get("workflow"),
                "aspect": head.get("aspect") or None,
                "level": head["level"],
                "changes": head.get("changes") or [],
                "supporting": [],
                "conflicting": [],
                "other": [],
                "preferred": 0,
                "judged": 0,
                "reasons": [],
                "at": 0,
            },
        )
        g["at"] = max(g["at"], *(o.get("at") or 0 for o in outs))
        images = {tuple(sorted((str(o["first"]), str(o["second"])))) for o in outs}
        entry = {
            "trial": trial,
            "effect": _trial_effect(effects) if effects else None,
            "outputs": len(images),
            "reasons": list(
                dict.fromkeys(r for o in outs for r in o.get("reasons") or [])
            ),
        }
        if len(images) > 1:
            entry["reasons"].append(f"{len(images)} outputs of one batch, counted once")
        if prefs:
            g["judged"] += 1
            g["preferred"] += int(all(prefs))
        if entry["effect"] == "better":
            g["supporting"].append(entry)
        elif entry["effect"] == "worse":
            g["conflicting"].append(entry)
        else:
            g["other"].append(entry)
        g["reasons"] = list(dict.fromkeys([*g["reasons"], *entry["reasons"]]))
    out = []
    for g in groups.values():
        rated = [
            e for e in g["supporting"] + g["conflicting"] + g["other"] if e["effect"]
        ]
        g["helped"], g["hurt"], g["total"] = (
            len(g["supporting"]),
            len(g["conflicting"]),
            len(rated),
        )
        g["lead"] = g["helped"] == 1
        g["confidence"] = "lower" if g["reasons"] else "normal"
        g["summary"] = summary(g)
        out.append(g)
    return sorted(out, key=lambda g: g["at"])


def summary(o: dict[str, Any]) -> str:
    """An observation as counts: "helped in 2 of 3 on modelA"."""
    where = f" on {o['checkpoint']}" if o.get("checkpoint") else " (checkpoint unknown)"
    if not o.get("total"):
        head = "no effect verdict yet"
    elif o["helped"] and o["hurt"]:
        head = f"helped in {o['helped']} of {o['total']}, made it worse in {o['hurt']}"
    elif o["helped"]:
        head = f"helped in {o['helped']} of {o['total']}"
    elif o["hurt"]:
        head = f"made it worse in {o['hurt']} of {o['total']}"
    elif any(e.get("effect") == "mixed" for e in o.get("other") or []):
        head = f"mixed (partly better, partly worse) in {o['total']}"
    else:
        head = f"no clear effect in {o['total']}"
    return head + where
