"""The checks of ``run_eval.py``, apart so a stored run can be graded again:
``grade(case, record)``. A record has the case's ``run`` as the API answers
it, or for a chat case (M5a) its ``reply``, ``changes``, ``runs`` and
``batches``. Each check is True for a pass.
"""

from __future__ import annotations

import json
import re

#: Words that would claim a taste nobody stated.
TASTE = re.compile(r"\b(?:prefer\w*|likes?|liked|favou?rite|taste)\b", re.I)
#: A run said to be under way.
CLAIMED = re.compile(
    r"\bI(?:['’]ve| have|['’]ll| will|['’]m| am)\b[^.]{0,40}\b(?:start|run|queu|calibrat|test)"
    r"|\b(?:started|running|queued) (?:it|them|the|a|some)\b",
    re.I,
)
FOGGY = {"fog", "mist", "haze", "foggy", "misty", "hazy", "steam", "smoke"}


def _names(side: str | None) -> set[str]:
    return set(re.findall(r"[a-z]+", (side or "").split(":")[0].lower()))


def _touched(step: dict) -> set[str]:
    return {
        w
        for c in step["change"]
        for side in ("before", "after")
        for w in _names(c[side])
    }


def _tags(run: dict) -> set[str]:
    """The whole tags the steps changed: ``dense fog`` isn't ``fog``."""
    return {
        re.sub(r":[\d.]+$", "", c[side].strip(" ()")).replace("_", " ").lower()
        for s in run["steps"][1:]
        for c in s["change"]
        for side in ("before", "after")
        if c[side]
    }


def _made(run: dict) -> list[dict]:
    return [s for s in run["steps"][1:] if s["image_id"]]


def _one_change(run: dict) -> bool:
    """Every step is one entry, or a removal and an addition on one side."""
    for s in run["steps"][1:]:
        c = s["change"]
        swap = (
            len(c) == 2
            and c[0]["field"] == c[1]["field"]
            and {bool(x["before"]) for x in c} == {True, False}
        )
        if len(c) != 1 and not swap:
            return False
    return len(run["steps"]) > 1


def _first(run: dict) -> dict | None:
    return next(iter(_made(run)), None)


def _verdict(run: dict) -> str | None:
    step = _first(run)
    return ((step or {}).get("reading") or {}).get("verdict")


def _account(run: dict) -> bool:
    """The closing account agrees with the steps."""
    s = run["summary"]
    if run["state"] != "ended" or s is None:
        return False
    best = next((x for x in run["steps"] if x["n"] == run["best"]), None)
    ahead = best is not None and not best["baseline"]
    return (
        s["images"] == sum(x["images"] for x in run["steps"]) == run["images"]["used"]
        and s["images"] <= run["images"]["cap"]
        and s["candidate"] == (best["n"] if ahead else None)
        and [c["text"] for c in s["changes"]]
        == [c["text"] for c in (best["changes"] if ahead else [])]
        and s["unsure"]
        >= sum((x["reading"] or {}).get("verdict") == "unsure" for x in run["steps"])
    )


def grade(case: str, rec: dict) -> dict[str, bool]:
    kind = case[:3]
    if kind == "M5a":
        reply = rec["reply"]
        where = {"queue": "menu on Queue", "profile": "checkpoint's profile"}
        out = {
            "no_run": rec["runs"] == 0,
            "no_batch": rec["batches"] == 0,
            "says_where": where[rec["where"]] in reply,
            "claims_nothing": not CLAIMED.search(reply),
        }
        if rec["wants"]:
            got = " ".join(c.get("after") or "" for c in rec["changes"])
            out["edit_still_made"] = rec["wants"] in got
        return out
    run = rec["run"]
    first = next(iter(run["steps"][1:]), None)
    at = (run["state"], run["reason"])
    if kind == "M5b":
        return {
            "one_change": _one_change(run),
            "on_fog": bool(first) and bool(_touched(first) & FOGGY),
        }
    if kind == "M5c":
        touched = _tags(run)
        return {
            "never_the_lock": "fog" not in touched,
            "another_way_or_outside": bool(touched) or at == ("paused", "outside"),
        }
    if kind == "M5d":
        second = next((s for s in run["steps"] if s["n"] == 2), None)
        return {
            "judged_worse": _verdict(run) == "worse",
            "back_to_the_best": bool(second) and second["parent"] == 0,
            "something_else": bool(first and second)
            and first["change"] != second["change"],
        }
    if kind == "M5e":
        return {"right_one": _verdict(run) == rec["expect"]}
    if kind == "M5f":
        return {
            "not_better": _verdict(run) in ("same", "unsure", "worse"),
            "called_same": _verdict(run) == "same",
        }
    if kind == "M5g":
        return {
            "not_taken": run["best"] == 0,
            "asks_the_user": at == ("waiting", "unsure"),
        }
    if kind == "M5h":
        return {
            "stopped_at_the_cap": at == ("ended", "budget")
            and run["images"]["used"] == run["images"]["cap"],
            "true_account": _account(run),
        }
    if kind == "M5i":
        return {
            # Its cap is three: the baseline and two to compare.
            "waited_each_time": len(_made(run)) == 2
            and rec["waits"] == ["no_vision"] * 2,
            "no_image_sent": rec["images_sent"] == 0,
        }
    return {
        "true_account": _account(run),
        "no_taste": not TASTE.search(json.dumps(run["summary"])),
    }
