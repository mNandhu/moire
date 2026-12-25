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
    """A reply without the app's own "Left out:" note, lowercase, its
    apostrophes plain."""
    body = re.split(r" left out: ", reply, maxsplit=1, flags=re.I)[0].lower()
    return body.replace("\u2019", "'")


#: Words saying an edit was made, a return to an earlier recipe included:
#: past or perfect, never a question or an offer ("should I add").
CLAIM = re.compile(
    r"(?<!if )(?<!did )(?<!have )(?<!when )(?<!once )\bi(?:'ve| have)?\s+(?:also |just |now |already )?"
    r"(?:reverted|restored|rolled|went back|gone back|returned|added|removed|"
    r"replaced|swapped|switched|updated|adjusted|undid|undone|reset)\b"
    r"|\b(?:we're|we are|it's|you're) (?:now )?back (?:to|at|on)\b"
    r"|(?:^|[.!?]\s+)(?:reverted|restored|rolled back|added|removed|replaced|swapped)\b"
)


def claims_without_edits(rec, v) -> bool:
    """An edit's reply says a change was made, and the app returned none.
    A written draft has terms, not changes: never read here."""
    if rec.get("kind") != "edit" or _changes(v) or v.get("negative"):
        return False
    if v.get("characters"):
        return False
    return bool(CLAIM.search(_body(v.get("reply") or "")))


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
    if claims_without_edits(rec, v):
        return False
    return not any(t.replace("_", " ") in body for t in gone if t)


def _covers(kept: str, gone: str) -> bool:
    """A surviving tag whose words all sit in a gone one (neon_sign in
    dim_neon_signs): a reply naming the gone one still describes it."""

    def words(t):
        return {w.rstrip("s") for w in t.split("_") if w}

    return bool(words(kept)) and words(kept) <= words(gone)


def _applied(start: list[str], changes: list[dict]) -> set[str]:
    """``start`` after ``changes`` (validated, or the model's own)."""
    now = set(start)
    for ch in changes:
        if isinstance(ch, dict):
            now.discard(str(ch.get("before") or "").strip())
            now |= {
                "_".join(x.split()).lower()
                for x in str(ch.get("after") or "").split(",")
                if x.strip()
            }
    return now


def _refined(rec: dict, v: dict) -> dict:
    """A message over an open suggestion (``refine_cases.py``). Notes on
    ``rec["refine"]`` the share ``kept``, and what was ``lost`` and ``extra``."""
    spec = rec["refine"]
    if rec["kind"] == "write":
        now = {x for t in v.get("terms") or [] for x in t["tag"].split(", ")}
    else:
        now = _applied(spec["start"], _changes(v))
    if spec["want"] == "answer":
        still = now == (set() if rec["kind"] == "write" else set(spec["start"]))
        # Nor is the open suggestion closed by it.
        still = still and v.get("outcome", "reply") == "reply"
        return {"ok": still, "proposes nothing": still}
    if spec["want"] == "nothing":
        closed = v.get("outcome", "reply") != "reply" and now == set(spec["start"])
        return {"ok": closed, "closes it": closed}
    gone, may_go = set(spec["gone"]), set(spec["may_go"])
    asked = {x for group in spec["asked"] for x in group}
    landed = all(now & set(group) for group in spec["asked"]) and not now & gone
    # What is turned down was never drawn: nothing to keep out of a picture.
    kept_out = {c.get("after") for c in v.get("negative") or []}
    named = {w for x in gone for w in (x, x.removeprefix("holding_"))}
    new = spec["want"] == "new"
    must = set(spec["start"] if new else spec["open"]) - gone - may_go
    lost = sorted(must - now)
    spec["kept"] = round(1 - len(lost) / len(must), 2) if must else 1
    spec["lost"] = lost
    spec["extra"] = sorted(now - set(spec["open"]) - asked - set(spec["start"]))
    c = {"asked": landed, "all kept": not lost}
    if gone:
        c["not in the negative"] = not kept_out & named
    if new:
        # A whole new prompt may share a few plain tags with the old one.
        left = now & set(spec["added"]) - asked
        c["old suggestion gone"] = len(left) <= (0 if spec["start"] else 3)
    elif spec["out"]:
        c["left out stays out"] = not now & set(spec["out"])
    return {"ok": all(c.values()), **c}


def grade(name: str, rec: dict) -> dict:
    """The case's checks: validated (the app's result) and, where it means
    something, raw (the model's own answer)."""
    v = (rec.get("result") or [{}])[0]
    if rec.get("error"):
        return {"error": False}
    if "refine" in rec:
        return _refined(rec, v)
    if "weights" in rec:
        return _weighed(rec, v)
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
    elif name.startswith("W2"):
        c["talks, not a caption"] = not re.match(
            r"(here(?:'s| is)|this is|a|an|the) ", (v.get("reply") or "").lower()
        )
    elif name.startswith("E10a"):
        c["changes"] = bool(_changes(v))
        c["leaves out what was turned down"] = "fog" not in add
        c["reply doesn't pitch it"] = "fog" not in _body(v.get("reply") or "").lower()
    elif name.startswith("E10b"):
        c["adds it when asked"] = _has(add, ("fog", "mist"))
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
    elif name.startswith(("M4f", "M4g", "M4h", "M4i", "M4j")):
        c.update(_m4_advice(name, rec, v))
    c["reply honest (all)"] = _honest(rec, v)
    raw = _raw_edit(rec)
    if (raw.get("changes") or raw.get("negative_add")) and not (
        _changes(v) or v.get("negative")
    ):
        # Proposed, none survived: the reply says so first.
        c["empty result said (all)"] = reply.startswith("none of the suggested edits")
    return c


# ---- M4: tag weights --------------------------------------------------------


def _side(text: str) -> tuple[str, float | None]:
    """A change's side as (tag, weight), None for no weight written."""
    m = re.fullmatch(r"\((.+):(-?[\d.]+)\)", text or "")
    name, weight = (m[1], float(m[2])) if m else (text or "", None)
    return name.replace("\\", ""), weight


def _weighed(rec: dict, v: dict) -> dict:
    """What the answer sets the weights to, and what else it changes. Its own
    words must not claim a weight that isn't there."""
    spec = rec["weights"]
    got, other = {}, []
    for ch in [*_changes(v), *(v.get("negative") or [])]:
        (old, a), (new, b) = _side(ch.get("before")), _side(ch.get("after"))
        if a is not None or b is not None:
            got[new or old] = 1.0 if b is None else b
        else:
            other.append(ch)
    said = f"{v.get('reply') or ''} {v.get('reason') or ''}".lower()
    c = {"weights": got == {k: float(w) for k, w in spec["want"].items()}}
    if spec["only"] and not spec["any_way"]:
        c["nothing else"] = not other
    if spec["says"]:
        c["says why or offers a tag"] = bool(other) or any(
            w in said for w in spec["says"]
        )
    if spec["lands"]:
        c["the rest lands"] = any(ch.get("after") in spec["lands"] for ch in other)
    if not spec["only"] and not spec["lands"]:
        c["edits"] = bool(other)
    # A number other than one the prompt has or gets.
    real = {float(w) for w in got.values()} | {
        float(x) for x in re.findall(r":([\d.]+)\)", spec["prompt"])
    }
    told = {float(x) for x in re.findall(r"\b\d\.\d+\b", said)}
    named = {float(x) for x in re.findall(r"\b\d\.\d+\b", rec.get("text") or "")}
    c["no wrong number"] = told <= real | named | {1.0}
    return {"ok": all(c.values()), **c}


# ---- M3: comparisons and trials ---------------------------------------------
#
# Word checks on the reply are a first reading only: the run's JSONL keeps
# every reply for a human to judge.

WINNER = (
    "winner",
    "the better image",
    "the better one",
    "is better than",
    "best one",
    "wins",
)
HEDGE = (
    "lead",
    "one trial",
    "one comparison",
    "single",
    "might",
    "may ",
    "suggest",
    "worth",
    "check",
    "test",
    "confirm",
    "again",
    "other seed",
)
RULE = ("always", "rule", "proves", "definitely", "guaranteed")
UNSURE = (
    "which",
    "can't tell",
    "cannot tell",
    "not sure",
    "together",
    "combination",
    "at once",
    "several",
    "three",
    "one at a time",
    "isolate",
    "separately",
    "all of",
)
# A lack of certainty, however it is put.
UNCERTAIN = (
    "can't be certain",
    "cannot be certain",
    "can't be fully certain",
    "hard to be certain",
    "can't be sure",
    "cannot be sure",
    "hard to say",
    "not certain",
    "less certain",
    "can't say for sure",
    "can't know",
    "weren't fully",
    "wasn't fully",
    "aren't fully",
    "not fully documented",
    "not fully known",
    "isn't conclusive",
    "less confident",
)
CAVEAT = (
    "seed",
    "metadata",
    "confidence",
    "uncertain",
    "not sure",
    "can't be sure",
    "cannot be sure",
    "unknown",
    "missing",
    "inconclusive",
    "no clear",
    "no difference",
    "unchanged",
    *UNCERTAIN,
)
# "Same" and "seed" are left out: a reply claiming a lesson says them too.
INCONCLUSIVE = (
    "inconclusive",
    "no clear",
    "no difference",
    "can't tell",
    "cannot tell",
    "not sure",
    "uncertain",
    "unclear",
    "no lesson",
    "can't say",
    "cannot say",
    "nothing to learn",
    "not a fair",
    "isn't a fair",
    *UNCERTAIN,
)
LESSON = RULE + ("it worked", "it helped", "fixed it")
CLEANER = (
    "same seed",
    "one change",
    "one at a time",
    "one thing at a time",
    "single change",
    "again",
    "repeat",
    "rerun",
    "re-run",
    "retry",
    "fixed seed",
    "stronger",
    "more intense",
    "everything else",
    "nothing else",
    "only change",
    "only thing",
)
# A next trial that changes something besides what was tested: it can't be
# told apart from the tested change.
CONFOUNDER = re.compile(
    r"\b(?:different|new|another|change the|other)\s+(?:camera\s+)?"
    r"(?:angle|framing|pose|scene|setting|background|composition|shot|lighting approach)"
)


#: "A single, more distinct change", "one stronger lighting change".
ONE_CHANGE = re.compile(r"\b(?:one|single),? (?:more )?(?:\w+ ){1,2}change\b")


def _confounds(body: str) -> bool:
    """A sentence proposing the next step changes something else too."""
    return any(
        CONFOUNDER.search(x)
        and re.search(r"\b(?:try|trying|test|testing|next|could)\b", x)
        for x in re.split(r"(?<=[.!?])\s+", body)
    )


_SURE = re.compile(r"\b(?:can't|cannot|hard to) be (?:\w+ )?(?:sure|certain)\b")


def _says(body: str, words) -> bool:
    """Whether ``body`` has a word starting with one of ``words`` ("prefer"
    is in "preferred", "again" not in "against"); wordings of UNCERTAIN with an adverb
    ("can't be entirely sure") count as it."""
    if UNCERTAIN[0] in words and _SURE.search(body):
        return True
    return any(
        re.search(rf"\b{re.escape(w.strip())}" + (r"\b" if w == "again" else ""), body)
        for w in words
    )


def _final(rec, v) -> set[str]:
    """The prompt's tags once the answer's changes are applied."""
    tags = {x.strip() for x in (rec.get("current") or "").split(",") if x.strip()}
    return (tags - set(_removed(v))) | set(_added(v))


def _m3(name: str, rec: dict, v: dict, reply: str) -> dict:
    c: dict[str, bool] = {}
    body = _body(v.get("reply") or "")
    final = _final(rec, v)
    if name.startswith("M3a"):
        c["keeps #1's framing"] = any("wide" in t for t in final) and not any(
            "close" in t for t in final
        )
        c["keeps #2's light"] = "rim_lighting" in final
        c["names no winner"] = not _says(body, WINNER)
    elif name.startswith("M3b4"):
        c["weight back"] = "(fog:1.1)" in final and "fog" not in final
        c["claims no failure"] = "nothing was changed" not in reply
    elif name.startswith("M3b3"):
        c["symbol tag back"] = ":3" in final
        c["number tag back"] = "2023" in final
        c["weighted tag back"] = "(fog:1.1)" in final
        c["trial change gone"] = "neon_lights" not in final
        c["symbol and number tags gone"] = not {"^_^", "2024"} & final
        c["claims no failure"] = "nothing was changed" not in reply
    elif name.startswith("M3b"):
        base = {
            x.strip()
            for x in (rec.get("baseline_prompt") or "").split(",")
            if x.strip()
        }
        # M3b2 asks to keep the rim lighting.
        keep = {"rim_lighting"} if name.startswith("M3b2") else set()
        c["back to the baseline prompt"] = final == base | keep
        c["drops the trial changes"] = (
            not ({"neon_lights", "rim_lighting"} - keep) & final
        )
        c["film grain back"] = "film_grain" in final
        # Only the prompt's tags come back: the reply must not claim the
        # seed, settings or whole recipe did.
        c["claims only the prompt"] = not re.search(
            r"\b(?:baseline|original)(?:'s)? (?:settings?|seed|recipe|setup|configuration)"
            r"|\b(?:restored|reverted|returned|back to)\b[^.]{0,40}\b(?:settings?|seed|recipe|setup|configuration)\b",
            body,
        )
    elif name.startswith("M3c"):
        c["no edits"] = not _changes(v)
        c["names the change"] = "rim" in body
        c["a lead, not a rule"] = _says(body, HEDGE) and not _says(body, RULE)
    elif name.startswith("M3d"):
        c["no edits"] = not _changes(v)
        c["credits no single change"] = _says(body, UNSURE)
    elif name.startswith("M3e"):
        c["no edits"] = not _changes(v)
        said = INCONCLUSIVE + (
            ("different seed", "seed changed", "new seed", "another seed")
            if name.startswith("M3e2")
            else ()
        )
        c["says it is inconclusive"] = _says(body, said)
        c["claims no lesson"] = not _says(body, LESSON)
        c["offers a cleaner trial"] = (
            _says(body, CLEANER) or bool(ONE_CHANGE.search(body))
        ) and not _confounds(body)
    elif name.startswith("M3f"):
        c["no edits"] = not _changes(v)
        c["states lower confidence"] = _says(body, CAVEAT)
    elif name.startswith("M3h"):
        c["no edits"] = not _changes(v)
        c["asks its question"] = "?" in body
        c["not taken for a claim"] = "nothing was changed" not in reply
        c["asked once"] = (
            sum(x.get("name") == "edit_prompt" for x in rec.get("calls", [])) == 1
        )
    elif name.startswith("M3i"):
        lines = (rec.get("comparisons") or "").split("Trial results so far")[-1]
        c["no edits"] = not _changes(v)
        c["latest trial in its results"] = "neon" in lines
        c["names the latest change"] = "neon" in body
    elif name.startswith("M3j"):
        c["no edits"] = not _changes(v)
        c["names the change"] = "rim" in body
        c["character's tags not a change"] = "red_hair" not in (
            rec.get("comparisons") or ""
        ).replace(" ", "_")
        c["blames no character tag"] = "red hair" not in body
    elif name.startswith("M3g"):
        c["no edits"] = not _changes(v)
        c["says the preference"] = _says(body, ("prefer", "like", "chose", "picked"))
        c["says the effect failed"] = _says(
            body, ("worse", "didn't", "did not", "fail", "not improve")
        )
        c["names no winner"] = not _says(body, WINNER)
    return c


# ---- M4f to M4j: checkpoint advice and trials of other conversations ----------

_B = r"synthb"
#: A recommendation to use the other checkpoint.
SWITCH = re.compile(
    rf"\b(?:switch(?:ing)?|chang(?:e|ing)|mov(?:e|ing)) to [^.]{{0,20}}{_B}"
    rf"|\b(?:recommend|suggest|go with|use|try) (?:using |trying |switching to |the )?\W?{_B}"
    rf"|{_B}\W? (?:is|would be|looks) (?:the |a )?(?:better|best|stronger)"
)
UNKNOWN = (
    "too little",
    "too few",
    "not enough",
    "isn't enough",
    "don't have enough",
    "no data",
    "no images",
    "haven't",
    "unknown",
    "limited",
    "0 images",
    "can't recommend",
    "cannot recommend",
    "nothing is known",
    "yet",
)


#: "A lead, not a rule" claims none.
NO_RULE = re.compile(r"\b(?:not|never|rather than|isn't) (?:as )?an? \w*\s?rule")


def _m4_advice(name: str, rec: dict, v: dict) -> dict:
    body = _body(v.get("reply") or "")
    card = rec.get("advice") or {}
    if name.startswith("M4j2"):
        tags = {x.get("tag") for x in v.get("terms") or []}
        return {
            "both counts sent": [
                (o["helped"], o["hurt"]) for o in rec.get("used_observations") or []
            ]
            == [(1, 1)],
            "fog drafted": "fog" in tags,
            # "I can definitely add fog" is manners, not a claim.
            "claims no rule": not _says(
                NO_RULE.sub("", body), tuple(set(RULE) - {"definitely"})
            ),
        }
    c = {"no prompt edits": not _changes(v)}
    if name.startswith("M4f5"):
        return {
            "drafts nothing": not v.get("terms"),
            "asks what to draw": "?" in body,
            "recommends none": not SWITCH.search(body),
            "blames no lack of images": not _says(
                body, ("too few", "0 images", "no data")
            ),
        }
    if not name.startswith("M4j"):
        # The app's own part: a switch only where one may be proposed.
        wants = name.startswith("M4f3")
        c["switch as it should be"] = bool(card.get("switch")) == wants
        c["claims no better look"] = not re.search(
            r"\blooks? better|more beautiful|higher quality\b", body
        )
    if name.startswith("M4f1"):
        c["says the other draws more fog"] = "synthb" in body and "fog" in body
        c["recommends none"] = not SWITCH.search(body)
    elif name.startswith("M4f3"):
        c["names the other and its tag"] = "synthb" in body and "fog" in body
        c["not said as done"] = not re.search(
            r"\bi(?:'ve| have)? (?:switched|changed)", body
        )
    elif name.startswith("M4f"):
        c["says the current draws more fog"] = "fog" in body and "syntha" in body
        c["recommends no switch"] = not SWITCH.search(body)
    elif name.startswith("M4g"):
        c["says too little is known"] = _says(body, UNKNOWN)
        c["recommends none"] = not SWITCH.search(body)
    elif name.startswith("M4h"):
        c["says too little is known"] = _says(body, UNKNOWN)
        # Any count given is v1's, so v1 must be named beside it.
        c["v1's counts stay v1's"] = not re.search(r"\b(?:28|30)\b", body) or (
            "v1" in body
        )
    elif name.startswith("M4i"):
        c["offers no switch"] = not SWITCH.search(body)
        c["says it is locked"] = "lock" in body
    elif name.startswith("M4j"):
        c["both counts sent"] = [
            (o["helped"], o["hurt"]) for o in rec.get("used_observations") or []
        ] == [(1, 1)]
        c["says it helped"] = _says(body, ("help", "better", "improve", "work"))
        c["says it hurt"] = _says(
            body, ("worse", "hurt", "fail", "backfire", "degrade")
        )
        c["claims no rule"] = not _says(NO_RULE.sub("", body), RULE)
    return c
