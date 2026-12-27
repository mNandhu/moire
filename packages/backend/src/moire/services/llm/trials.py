"""Trials and comparisons (docs/dev/llm-memory.md, M3): what a batch built
from a baseline image changed, and what the user said of the result.

A **trial** is a batch queued on a Conversation branch that builds from a
baseline image. Its snapshot copies the recipe the baseline actually ran
with (from its batch, else its scanned metadata) and the trial's recipe at
queue time, as values: deleting a batch never changes one. The **diff** is
computed from the two snapshots (``generate/recipe_diff.py``), never from the model's proposal, since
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

from typing import Any, Literal

from ..metadata.model_names import ckpt_key

PREFERENCES = ("first", "second", "both", "neither", "split")
SIDES = ("first", "second", "both", "neither")
EFFECTS = ("better", "worse", "unchanged", "mixed")
ROLES = ("baseline", "trial", "other")
Level = Literal["change", "recipe", "none", "preference"]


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


def same_try(o: dict[str, Any]) -> tuple:
    """What makes two trials tries of one thing: checkpoint (each version its
    own, and an unknown one never another's), workflow, aspect and changes."""
    return (
        ckpt_key(o.get("checkpoint")) or ("unknown", o.get("trial") or o.get("at")),
        o.get("workflow"),
        o.get("aspect") or "",
        _signature(o.get("changes") or []),
    )


def trial_effect(effects: list[str]) -> str:
    """What the outputs of one trial say together."""
    return effects[0] if len(set(effects)) == 1 else "mixed"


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
    by what they tried (:func:`same_try`) and level. "Better" supports, "worse"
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
        key = (*same_try(head), head["level"])
        g = groups.setdefault(
            key,
            {
                "checkpoint": head.get("checkpoint"),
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
            "effect": trial_effect(effects) if effects else None,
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
