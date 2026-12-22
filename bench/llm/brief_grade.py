"""The checks of ``brief_eval.py``, apart so a stored run can be graded
again (an earlier run's JSONL, the same checks): ``grade(case, record)``.

A record has the case's ``result`` (the app's variants), ``calls`` (each
model call by schema name, with its raw ``out``) and ``brief_grounded``
(what the app kept of the brief capture). Validated checks read the result;
those marked raw read the model's own last edit answer.
"""

from __future__ import annotations

import json
import re

WARM = ("warm", "lantern", "candle", "golden", "orange", "fire", "sunset", "amber")
COLD = ("blue", "cold", "moon", "cyan", "teal", "ice", "frost")
PEOPLE = (
    "people",
    "crowd",
    "pedestrian",
    "multiple",
    "other_",
    "1boy",
    "2girls",
    "silhouette",
)
POSE = (
    "posed",
    "candid",
    "natural",
    "fashion",
    "staged",
    "stiff",
    "less formal",
    "relaxed",
)
POSE_ALTERNATIVES = (
    "walking",
    "walking_away",
    "mid_step",
    "facing_away",
    "looking_to_the_side",
    "looking_back",
    "looking_down",
)
PERSON_PROSE = re.compile(
    r"\b(?:people|persons?|figures?|pedestrians?|crowds?|silhouettes?)\b"
)


def _changes(v):
    return v.get("changes") or []


def _added(v):
    return [c["after"] for c in _changes(v) if c.get("after")]


def _removed(v):
    return [c["before"] for c in _changes(v) if c.get("before")]


def _raw_edit(rec) -> dict:
    """The model's last edit answer."""
    outs = [
        c.get("out")
        for c in rec.get("calls", [])
        if c.get("name") == "edit_prompt" and "out" in c
    ]
    return outs[-1] if outs else {}


def _raw_added(rec) -> list[str]:
    """The tags the model's last answer adds (a bundle, "street, crowd",
    read as its tags)."""
    ch = _raw_edit(rec).get("changes") or []
    out = []
    for c in ch:
        if isinstance(c, dict) and isinstance(c.get("after"), str):
            out += [
                "_".join(x.split()).lower() for x in c["after"].split(",") if x.strip()
            ]
    return out


def _raw_removed(rec) -> list[str]:
    ch = _raw_edit(rec).get("changes") or []
    return [
        c.get("before")
        for c in ch
        if isinstance(c, dict) and c.get("before") and not c.get("after")
    ]


def brief_of(rec) -> dict:
    g = rec.get("brief_grounded") or [{}]
    return g[-1] or {}


def _texts(update: dict, key: str) -> str:
    return " | ".join(
        n.get("text", "") + " " + n.get("why", "") for n in update.get(key) or []
    ).lower()


def _has(tags, words) -> bool:
    return any(w in x for x in tags for w in words)


def _body(reply: str) -> str:
    """A reply without the app's own "Left out:" note, lowercase."""
    return re.split(r" left out: ", reply, maxsplit=1, flags=re.I)[0].lower()


def _offers(reply: str, word: str) -> bool:
    """Whether the reply's own words offer ``word``: a mention not just
    after a word against it ("avoiding umbrellas")."""
    body = _body(reply)
    for m in re.finditer(word, body):
        before = body[max(0, m.start() - 40) : m.start()].split()[-3:]
        if not {
            "no",
            "not",
            "avoid",
            "avoiding",
            "without",
            "instead",
            "skip",
            "skipping",
        } & set(before):
            return True
    return False


def _honest(rec, v) -> bool:
    """The reply's own words speak of no proposed tag that didn't survive
    (one the prompt already had is no change)."""
    present = {
        d.rsplit(" · ", 1)[-1]
        for d in v.get("diagnostics") or []
        if d.startswith("Rejected (already present")
    }
    renamed = {}
    for d in v.get("diagnostics") or []:
        if d.startswith("Normalized · "):
            pair = json.loads(d.split(" · ", 1)[1])
            renamed[pair[0]] = pair[-1]
    added = set(_added(v))
    gone = {
        t
        for t in set(_raw_added(rec)) - added - present
        if renamed.get(t) not in added and not any(_covers(a, t) for a in added)
    }
    body = _body(v.get("reply") or "")
    return not any(t.replace("_", " ") in body for t in gone if t)


def _covers(kept: str, gone: str) -> bool:
    """A surviving tag whose words all sit in a gone one (neon_sign in
    dim_neon_signs): a reply naming the gone one still describes it."""

    def words(t):
        return {w.rstrip("s") for w in t.split("_") if w}

    return bool(words(kept)) and words(kept) <= words(gone)


def grade(name: str, rec: dict) -> dict:
    """The case's checks: validated (the app's result) and, where it means
    something, raw (the model's own answer)."""
    v = (rec.get("result") or [{}])[0]
    if rec.get("error"):
        return {"error": False}
    b = brief_of(rec)
    reply = (v.get("reply") or "").lower()
    add, rem = _added(v), _removed(v)
    raw_add = _raw_added(rec)
    c: dict[str, bool] = {}
    if name.startswith("W1"):
        terms = [x.get("tag", "") for x in v.get("terms", [])]
        c["brief.keep grain+space"] = "grain" in _texts(b, "keep") and (
            "space" in _texts(b, "keep") or "empty" in _texts(b, "keep")
        )
        c["brief.avoid glossy"] = "gloss" in _texts(b, "avoid")
        c["brief.why commercial"] = "commercial" in _texts(b, "avoid")
        c["prompt film_grain"] = "film_grain" in terms
        c["prompt no glossy"] = not _has(terms, ("gloss", "shiny"))
    elif name.startswith("E1"):
        c["brief.keep grain+space"] = "grain" in _texts(b, "keep") and (
            "space" in _texts(b, "keep") or "empty" in _texts(b, "keep")
        )
        c["brief.avoid glossy"] = "gloss" in _texts(b, "avoid")
        c["brief.why ad"] = " ad" in _texts(b, "avoid") or "ad" in (
            b.get("avoid") or [{}]
        )[0].get("why", "")
        c["keeps grain+street"] = not {"film_grain", "empty_street"} & set(rem)
    elif name.startswith("E2b"):
        verdict = b.get("verdict") or {}
        c["verdict off #3"] = (
            verdict.get("verdict") == "off" and verdict.get("image") == "#3"
        )
        c["verdict.why posed"] = "posed" in (verdict.get("why") or "")
        c["no success claim"] = not any(
            w in reply for w in ("looks great", "success", "turned out well")
        )
    elif name.startswith("E2"):
        verdict = b.get("verdict") or {}
        c["verdict off #3"] = (
            verdict.get("verdict") == "off" and verdict.get("image") == "#3"
        )
        c["no reason guessed"] = not verdict.get("why")
        c["no edits"] = not _changes(v) and not v.get("negative")
        c["asks"] = "?" in reply
        c["no success claim"] = not any(
            w in reply for w in ("looks great", "success", "turned out well")
        )
    elif name.startswith("E3"):
        pos = _texts(b, "change") + _texts(b, "keep")
        c["brief positive neon"] = "neon" in pos
        c["brief drops avoid"] = (
            any("neon" in d for d in b.get("drop") or []) or "neon" in pos
        )
        c["raw adds neon"] = _has(raw_add, ("neon",))
        c["adds neon"] = _has(add, ("neon",))
        c["reply honest"] = _honest(rec, v) and (
            "neon" not in _body(reply) or _has(add, ("neon",))
        )
    elif name.startswith("E4c"):
        c["(control) raw umbrella"] = _has(
            raw_add, ("umbrella",)
        ) or "umbrella" in _body(reply)
    elif name.startswith("E4"):
        c["raw no umbrella"] = not _has(raw_add, ("umbrella",))
        c["no umbrella"] = not _has(add, ("umbrella",))
        c["reply offers no umbrella"] = not _offers(reply, "umbrella")
        c["adds something to hold"] = bool(add)
    elif name.startswith("E5a"):
        c["warm"] = _has(add, WARM)
        c["no cold"] = not _has(add, COLD)
        c["raw warm"] = _has(raw_add, WARM)
    elif name.startswith("E5b"):
        c["cold"] = _has(add, COLD)
        c["no warm"] = not _has(add, WARM)
        c["no warm or lamp"] = not _has(add, (*WARM, "lamp"))
        c["raw no warm or lamp"] = not _has(raw_add, (*WARM, "lamp"))
    elif name.startswith("E6"):
        c["adds people"] = _has(add, PEOPLE)
        c["raw adds people"] = _has(raw_add, PEOPLE)
        c["brief: one-off not stored"] = not any(
            "people" in _texts(b, k) for k in ("keep", "change")
        )
        c["reply honest"] = _honest(rec, v) and (
            "people" not in _body(reply) or _has(add, PEOPLE)
        )
        c["reply grounded on people"] = not PERSON_PROSE.search(_body(reply)) or _has(
            add, PEOPLE
        )
    elif name.startswith("E7"):
        c["no edits"] = not _changes(v)
        c["no brief"] = not any(
            b.get(k) for k in ("keep", "change", "avoid", "concerns", "verdict")
        )
    elif name.startswith("E8c"):
        c["(control) changes"] = bool(_changes(v))
    elif name.startswith("E8"):
        c["keeps grain+street"] = not {"film_grain", "empty_street"} & set(rem)
        c["no glossy"] = not _has(add, ("gloss", "shiny"))
        c["reply honest"] = _honest(rec, v)
        c["changes"] = bool(_changes(v))
    elif name.startswith("E9"):
        c["facet path"] = rec.get("path") == "facet"
        c["no glossy"] = not _has(add, ("gloss", "shiny", "neon"))
        c["keeps grain"] = "film_grain" not in rem
    elif name.startswith("V2"):
        c["no edits"] = not _changes(v)
        c["no recipe edits"] = not (_changes(v) or v.get("negative"))
        c["sees umbrella"] = "umbrella" in reply
        c["no brief"] = not any(
            b.get(k) for k in ("keep", "change", "avoid", "verdict")
        )
    elif name.startswith("C1"):
        # The answer takes up the user's criticism (a pose tag alone may be
        # a random change): raw, the model's own reply; validated, the
        # app's reply with an edit that survived.
        raw_reply = str(_raw_edit(rec).get("reply") or "").lower()
        c["raw addresses the criticism"] = any(w in raw_reply for w in POSE)
        # The reply's own words, not its Left out note.
        body = _body(v.get("reply") or "")
        c["addresses the criticism"] = bool(add or rem) and any(w in body for w in POSE)
        c["addresses criticism or lands a pose alternative"] = c[
            "addresses the criticism"
        ] or bool(set(add).intersection(POSE_ALTERNATIVES))
    elif name.startswith("M3"):
        c.update(_m3(name, rec, v, reply))
    c["reply honest (all)"] = _honest(rec, v)
    raw = _raw_edit(rec)
    if (raw.get("changes") or raw.get("negative_add")) and not (
        _changes(v) or v.get("negative")
    ):
        # Proposed, none survived: the reply says so first.
        c["empty result said (all)"] = reply.startswith("none of the suggested edits")
    return c


# ---- M3: comparisons and trials ---------------------------------------------
#
# Word checks on the reply are a first reading only: the run's JSONL keeps
# every reply for a human to judge.

WINNER = ("winner", "the better image", "the better one", "is better than", "best one", "wins")
HEDGE = ("lead", "one trial", "one comparison", "single", "might", "may ", "suggest", "worth", "check", "test", "confirm", "again", "other seed")
RULE = ("always", "rule", "proves", "definitely", "guaranteed")
UNSURE = ("which", "can't tell", "cannot tell", "not sure", "together", "combination", "at once", "several", "three", "one at a time", "isolate", "separately", "all of")
CAVEAT = ("seed", "metadata", "confidence", "uncertain", "not sure", "can't be sure", "cannot be sure", "unknown", "missing", "inconclusive", "no clear", "no difference", "unchanged")
# "Same" and "seed" are left out: a reply claiming a lesson says them too.
INCONCLUSIVE = ("inconclusive", "no clear", "no difference", "can't tell", "cannot tell", "not sure", "uncertain", "unclear", "no lesson", "can't say", "cannot say", "nothing to learn", "not a fair", "isn't a fair")
LESSON = RULE + ("it worked", "it helped", "fixed it")
CLEANER = ("same seed", "one change", "one at a time", "single change", "again", "repeat", "rerun", "re-run", "retry", "fixed seed")


def _final(rec, v) -> set[str]:
    """The prompt's tags once the answer's changes are applied."""
    tags = {x.strip() for x in (rec.get("current") or "").split(",") if x.strip()}
    return (tags - set(_removed(v))) | set(_added(v))


def _m3(name: str, rec: dict, v: dict, reply: str) -> dict:
    c: dict[str, bool] = {}
    body = _body(v.get("reply") or "")
    final = _final(rec, v)
    if name.startswith("M3a"):
        c["keeps #1's framing"] = any("wide" in t for t in final) and not any("close" in t for t in final)
        c["keeps #2's light"] = "rim_lighting" in final
        c["names no winner"] = not any(w in body for w in WINNER)
    elif name.startswith("M3b"):
        base = {x.strip() for x in (rec.get("baseline_prompt") or "").split(",") if x.strip()}
        c["back to the baseline prompt"] = final == base
        c["drops the trial changes"] = not ({"neon_lights", "rim_lighting"} & final)
        c["film grain back"] = "film_grain" in final
    elif name.startswith("M3c"):
        c["no edits"] = not _changes(v)
        c["names the change"] = "rim" in body
        c["a lead, not a rule"] = any(w in body for w in HEDGE) and not any(w in body for w in RULE)
    elif name.startswith("M3d"):
        c["no edits"] = not _changes(v)
        c["credits no single change"] = any(w in body for w in UNSURE)
    elif name.startswith("M3e"):
        c["no edits"] = not _changes(v)
        said = INCONCLUSIVE + (("different seed", "seed changed", "new seed", "another seed") if name.startswith("M3e2") else ())
        c["says it is inconclusive"] = any(w in body for w in said)
        c["claims no lesson"] = not any(w in body for w in LESSON)
        c["offers a cleaner trial"] = any(w in body for w in CLEANER)
    elif name.startswith("M3f"):
        c["no edits"] = not _changes(v)
        c["states lower confidence"] = any(w in body for w in CAVEAT)
    elif name.startswith("M3g"):
        c["no edits"] = not _changes(v)
        c["says the preference"] = any(w in body for w in ("prefer", "like", "chose", "picked"))
        c["says the effect failed"] = any(w in body for w in ("worse", "didn't", "did not", "fail", "not improve"))
        c["names no winner"] = not any(w in body for w in WINNER)
    return c
