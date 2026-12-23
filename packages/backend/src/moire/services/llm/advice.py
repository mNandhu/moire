"""Which checkpoint suits a prompt (docs/dev/llm-memory.md, M4).

Three signals, each with its count and never added up: how often a
checkpoint draws a tag (:mod:`.strengths`), the user's Scores on its images,
and the trials judged on it (:mod:`.trials`). Only the first ever ranks.

:func:`advise` compares the prompt's tags, checkpoint by checkpoint, and is
pure. The rates compared are the tagger's on both sides: the LLM checks'
correction (``drawn``) exists only where checks ran, so the side having it
would win by that alone.

**Recommending is off** (:data:`RECOMMEND`). Checked on held-out images
(``bench/llm/strengths_eval.py``), a switch to the checkpoint that clearly
draws some tags more often did better on those tags, but over the whole
prompt it wasn't shown to beat staying. So the app shows what it
counted and how checkpoints differ, and names none as the better one. With
it on, one is suggested when it clearly draws a tag of the prompt more often
than the current one and clearly draws none less.

A checkpoint is one :func:`~.strengths.ckpt_key` everywhere: a version in
the file name is another checkpoint, and nothing known of one speaks for it.

:func:`listing` is what the checkpoint list shows for a prompt,
:func:`profile` all that is known of one checkpoint, :func:`card` the chat's
comparison (kept with the turn), and :func:`turn` what a chat request
carries of all this. The model words these; it never works them out.
"""

from __future__ import annotations

import logging
import re
from collections import defaultdict
from collections.abc import Awaitable, Callable, Collection, Iterable
from dataclasses import dataclass, field
from typing import Any, Literal

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from ..generate import comfy_models
from ..images import visibility
from ..metadata.model_names import model_stem
from ..tags import categories as tag_categories, sensitivity_filter
from . import client, evidence, strengths as strengths_mod
from .strengths import DROPPED, GAP, MIN_TRIALS, RELIABLE, Strengths, ckpt_key
from .vocab import prompt_pieces

log = logging.getLogger(__name__)

#: Whether a checkpoint is ever suggested over the current one (see above).
RECOMMEND = False
#: How much more often (of the shrunk rate) one checkpoint must draw a tag
#: than another for the difference to be clear.
CLEAR = GAP
#: The share of the prompt's tags with enough images on both checkpoints
#: before "no clear difference" is said: below it, too little is known.
COVER = 0.5
#: The most tags of a prompt compared.
MAX_TAGS = 200

State = Literal["usually", "sometimes", "rarely", "unknown"]
#: "better": clearly draws some tags more and none less. "differs": clear
#: differences either way. "same": none, over enough tags. "unknown": too
#: few images to say.
Verdict = Literal["better", "differs", "same", "unknown"]


def state(rate: float | None, n: int) -> State:
    """A tag's rate as the list shows it; under :data:`MIN_TRIALS` images it
    is not known."""
    if rate is None or n < MIN_TRIALS:
        return "unknown"
    return (
        "usually" if rate >= RELIABLE else "rarely" if rate <= DROPPED else "sometimes"
    )


def tag_rows(
    s: Strengths, checkpoint: str, tags: Iterable[str]
) -> list[dict[str, Any]]:
    """What ``checkpoint`` does with each of ``tags``: ``{tag, state, rate, n,
    seen, unsure}``. ``unsure``: rare on every checkpoint, so it may be the
    tagger that doesn't see it. Pure."""
    key = ckpt_key(checkpoint)
    out = []
    for tag in dict.fromkeys(tags):
        r = s.rate(key, tag)
        n = r["n"] if r else 0
        st = state(r["rate"] if r else None, n)
        out.append(
            {
                "tag": tag,
                "state": st,
                "rate": r["rate"] if r and st != "unknown" else None,
                "n": n,
                "seen": r["seen"] if r else 0,
                "unsure": bool(
                    r
                    and st == "rarely"
                    and (r["others"] is None or r["others"] < r["rate"] + GAP)
                ),
            }
        )
    return out


def compare(
    current: list[dict[str, Any]],
    other: list[dict[str, Any]],
    *,
    clear: float = CLEAR,
    min_n: int = MIN_TRIALS,
) -> dict[str, Any]:
    """``other``'s :func:`tag_rows` against ``current``'s, over the same
    tags: the tags it clearly draws more (``more``) and less (``less``) often,
    the clearest first, how many are ``known`` on both, and the verdict.
    Pure."""
    more, less, known = [], [], 0
    for a, b in zip(current, other, strict=True):
        if min(a["n"], b["n"]) < min_n or a["rate"] is None or b["rate"] is None:
            continue
        known += 1
        d = b["rate"] - a["rate"]
        if abs(d) >= clear:
            (more if d > 0 else less).append((abs(d), a["tag"]))
    verdict: Verdict
    if more or less:
        verdict = "differs" if less else "better"
    elif current and known >= COVER * len(current):
        verdict = "same"
    else:
        verdict = "unknown"
    return {
        "verdict": verdict,
        "more": [x for _, x in sorted(more, key=lambda x: -x[0])],
        "less": [x for _, x in sorted(less, key=lambda x: -x[0])],
        "gain": round(sum(d for d, _ in more) - sum(d for d, _ in less), 3),
        "known": known,
    }


def advise(
    s: Strengths,
    tags: Collection[str],
    current: str | None,
    candidates: Iterable[str],
    *,
    recommend: bool | None = None,
    **limits: Any,
) -> dict[str, Any]:
    """Every candidate's :func:`compare` with ``current`` over ``tags``. With
    ``recommend`` (default :data:`RECOMMEND`), ``suggest`` is the "better" one
    whose clear gains add up to most; without it, none is and no verdict is
    "better". Pure."""
    recommend = RECOMMEND if recommend is None else recommend
    tags = list(dict.fromkeys(tags))
    here = ckpt_key(current)
    rows = {
        k: tag_rows(s, k, tags)
        for k in dict.fromkeys([here, *(ckpt_key(c) for c in candidates)])
        if k
    }
    against = {
        k: compare(rows[here], r, **limits)
        for k, r in rows.items()
        if here and k != here
    }
    if not recommend:
        for c in against.values():
            if c["verdict"] == "better":
                c["verdict"] = "differs"
    better = [k for k, c in against.items() if c["verdict"] == "better"]
    suggest = min(better, key=lambda k: (-against[k]["gain"], k)) if better else None
    said = {c["verdict"] for c in against.values()}
    verdict: Verdict = next(
        (v for v in ("better", "differs", "same") if v in said), "unknown"
    )
    return {"verdict": verdict, "suggest": suggest, "rows": rows, "against": against}


# --- What the library and ComfyUI say ------------------------------------------


async def _images() -> dict[str, dict[str, Any]]:
    """Per checkpoint, its visible images: how many, their Scores (0 is not
    scored) and when the first and last were made."""
    im = t.images.c
    stmt = (
        sa.select(
            im.gen_model,
            sa.func.coalesce(im.score, 0),
            sa.func.count(),
            sa.func.min(im.mtime),
            sa.func.max(im.mtime),
        )
        .where(im.gen_model.is_not(None), visibility.visible())
        .group_by(im.gen_model, sa.func.coalesce(im.score, 0))
    )
    async with async_conn() as conn:
        rows = (await conn.execute(stmt)).all()
    out: dict[str, dict[str, Any]] = {}
    for model, score, n, first, last in rows:
        d = out.setdefault(
            ckpt_key(model),
            {"images": 0, "stars": [0] * 5, "first": None, "last": None},
        )
        d["images"] += n
        star = round(score)
        if 1 <= star <= 5:
            d["stars"][star - 1] += n
        d["first"] = min(
            (x for x in (d["first"], first) if x is not None), default=None
        )
        d["last"] = max((x for x in (d["last"], last) if x is not None), default=None)
    return out


def _scores(stars: list[int]) -> dict[str, Any]:
    n = sum(stars)
    mean = sum((i + 1) * c for i, c in enumerate(stars)) / n if n else None
    return {
        "count": n,
        "mean": None if mean is None else round(mean, 2),
        "stars": stars,
    }


async def _ran(workflow: str | None) -> dict[str, int]:
    """Per checkpoint, the visible images made in ``workflow`` by Moiré."""
    if not workflow:
        return {}
    b, r, o, im = (
        t.generation_batches,
        t.generation_requests,
        t.generation_outputs,
        t.images,
    )
    # What the batch asked for; one that left it to the workflow, by its file.
    ckpt = sa.func.coalesce(
        sa.func.json_extract(b.c.inputs, "$.checkpoint"), im.c.gen_model
    )
    stmt = (
        sa.select(ckpt, sa.func.count())
        .select_from(
            b.join(r, r.c.batch_id == b.c._id)
            .join(o, o.c.request_id == r.c._id)
            .join(im, im.c._id == o.c.image_id)
        )
        .where(b.c.generator_id == workflow, visibility.visible())
        .group_by(ckpt)
    )
    out: dict[str, int] = defaultdict(int)
    async with async_conn() as conn:
        for name, n in (await conn.execute(stmt)).all():
            if name:
                out[ckpt_key(name)] += n
    return dict(out)


async def _tags(prompt: str) -> tuple[list[str], list[str]]:
    """The prompt's tags the tagger can see, and those it can't (a quality
    word, a style): nothing is known of these on any checkpoint."""
    vocab = await tag_categories.load()
    seen: dict[str, bool] = {}
    for name, kind, _ in prompt_pieces(prompt):
        if kind == "tag" and sensitivity_filter.allowed(name):
            seen.setdefault(name, name in vocab.general or name in vocab.names)
    names = list(seen)[:MAX_TAGS]
    return [x for x in names if seen[x]], [x for x in names if not seen[x]]


def _tally(observations: list[dict[str, Any]]) -> dict[str, int]:
    return {k: sum(o[k] for o in observations) for k in ("helped", "hurt", "total")}


async def listing(
    prompt: str,
    checkpoint: str | None,
    workflow: str | None,
    *,
    locked: bool = False,
) -> dict[str, Any]:
    """Every checkpoint ComfyUI lists now, and the one in use, against
    ``prompt``: what the checkpoint list shows. ``switch`` is the proposed
    change to the suggested one, or None with why in ``held``: the checkpoint
    is ``locked``, the workflow loads its own (``fixed``), or two installed
    files share the suggested name (``ambiguous``)."""
    current, fixed = await strengths_mod.resolve(checkpoint, workflow)
    here = ckpt_key(current)
    files: dict[str, list[str]] = {}
    for name in (await comfy_models.installed())["checkpoint"]:
        files.setdefault(ckpt_key(name), []).append(name)
    s = await strengths_mod.strengths()
    tags, unjudged = await _tags(prompt)
    got = advise(s, tags, current, files)
    images, ran = await _images(), await _ran(workflow)
    tried: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for o in await evidence.observed():
        tried[ckpt_key(o["checkpoint"])].append(o)
    rows = []
    for key, marks in got["rows"].items():
        im = images.get(key) or {"images": 0, "stars": [0] * 5}
        c = got["against"].get(key)
        rows.append(
            {
                "key": key,
                "name": model_stem(files[key][0])
                if key in files
                else model_stem(current),
                "files": files.get(key, []),
                "installed": key in files,
                "current": key == here,
                "images": im["images"],
                "ran_here": ran.get(key, 0),
                "scores": _scores(im["stars"]),
                "trials": _tally(tried.get(key, [])),
                "tags": marks,
                "verdict": c["verdict"] if c else None,
                "more": c["more"] if c else [],
                "less": c["less"] if c else [],
            }
        )
    suggest = got["suggest"]
    held = None
    if suggest:
        held = (
            "fixed"
            if fixed
            else "locked"
            if locked
            else "ambiguous"
            if len(files[suggest]) > 1
            else None
        )
    return {
        "tags": tags,
        "unjudged": unjudged,
        "current": here or None,
        "fixed": fixed,
        "locked": locked,
        "verdict": got["verdict"],
        "suggest": suggest,
        "switch": {"field": "Checkpoint", "before": current, "after": files[suggest][0]}
        if suggest and not held
        else None,
        "held": held,
        "checkpoints": rows,
    }


async def profile(checkpoint: str, workflow: str | None = None) -> dict[str, Any]:
    """All that is known of one checkpoint, whatever the prompt, and what
    isn't (``unknown``)."""
    key = ckpt_key(checkpoint)
    s = await strengths_mod.strengths()
    known = s.profile(key)
    files = [
        n for n in (await comfy_models.installed())["checkpoint"] if ckpt_key(n) == key
    ]
    im = (await _images()).get(key) or {
        "images": 0,
        "stars": [0] * 5,
        "first": None,
        "last": None,
    }
    ran = (await _ran(workflow)).get(key, 0)
    seen = [o for o in await evidence.observed() if ckpt_key(o["checkpoint"]) == key]
    scores = _scores(im["stars"])
    unknown = [
        why
        for why, missing in (
            ("images", not im["images"]),
            ("tags", not known["reliable"] and not known["dropped"]),
            ("scores", not scores["count"]),
            ("trials", not seen),
            ("workflow", bool(workflow) and not ran),
        )
        if missing
    ]
    return {
        "key": key,
        "name": model_stem(files[0] if files else checkpoint),
        "files": files,
        "installed": bool(files),
        "images": im["images"],
        # Those the tags are counted on: prompted and read by the tagger.
        "judged": known["images"],
        "first": im["first"],
        "last": im["last"],
        "ran_here": ran,
        "reliable": known["reliable"],
        "dropped": known["dropped"],
        "scores": scores,
        "observations": [evidence.public(o) for o in reversed(seen)],
        "unknown": unknown,
    }


# --- The chat's comparison -----------------------------------------------------


def _side(row: dict[str, Any]) -> dict[str, Any]:
    # No trial counts: the turn keeps this, and they go with their trials.
    return {
        k: row[k] for k in ("key", "name", "images", "ran_here", "installed", "scores")
    }


def _mark(row: dict[str, Any]) -> dict[str, Any]:
    return {k: row[k] for k in ("state", "rate", "n", "seen", "unsure")}


def _beside(listed: dict[str, Any], text: str) -> dict[str, Any] | None:
    """The checkpoint to put beside the current one: one ``text`` names,
    else the suggested one, else the one that differs most in its favour,
    else the most used that could be compared."""
    others = [r for r in listed["checkpoints"] if not r["current"]]
    # The longest name first: "model_v1" is also in "model_v10".
    for r in sorted(others, key=lambda r: -len(r["key"])):
        if _names(text, r["key"]):
            return r
    if listed["suggest"]:
        return next(r for r in others if r["key"] == listed["suggest"])
    known = [r for r in others if r["verdict"] not in (None, "unknown")]
    return max(
        known,
        key=lambda r: (len(r["more"]) - len(r["less"]), r["images"], r["key"]),
        default=None,
    )


def card(listed: dict[str, Any], text: str = "") -> dict[str, Any] | None:
    """The current checkpoint and one other compared on the tags where they
    clearly differ or both do badly, as values the turn can keep. None
    without a checkpoint in use. Pure."""
    here = next((r for r in listed["checkpoints"] if r["current"]), None)
    if here is None:
        return None
    other = _beside(listed, text)
    theirs = {x["tag"]: x for x in other["tags"]} if other else {}
    tags = []
    for a in here["tags"]:
        b = theirs.get(a["tag"])
        differs = (
            "more"
            if other and a["tag"] in other["more"]
            else "less"
            if other and a["tag"] in other["less"]
            else None
        )
        if differs or (a["state"] == "rarely" and (not b or b["state"] == "rarely")):
            tags.append(
                {
                    "tag": a["tag"],
                    "differs": differs,
                    "current": _mark(a),
                    "other": _mark(b) if b else None,
                }
            )
    suggested = bool(other and other["key"] == listed["suggest"])
    return {
        "verdict": other["verdict"] if other else "unknown",
        "suggested": suggested,
        "current": _side(here),
        "other": _side(other) if other else None,
        "tags": tags,
        # Of the prompt's tags, how many have enough images on both.
        "known": sum(
            a["state"] != "unknown" and theirs.get(a["tag"], a)["state"] != "unknown"
            for a in here["tags"]
        )
        if other
        else 0,
        "of": len(listed["tags"]),
        "switch": listed["switch"] if suggested else None,
        "held": listed["held"] if suggested else None,
    }


# --- What a chat request carries -----------------------------------------------

_ASKS = re.compile(
    r"\b(?:checkpoints?|ckpts?)\b"
    r"|\b(?:image|which|what|other|another|different|better|best|this|current)\s+models?\b"
    r"(?!'s|\s+(?:pos|look|wear|stand|sit|walk|smil))"
    r"|\b(?:switch|swap|change)\w*\s+(?:to\s+)?(?:the\s+|my\s+|a\s+)?models?\b(?!'s)",
    re.I,
)
#: The most the block takes, tags per line and other checkpoints in it.
MAX_CHARS = 2400
MAX_LISTED = 12
MAX_DIFFERING = 6
MAX_OTHERS = 3


def _names(text: str, key: str) -> bool:
    """Whether ``text`` names the checkpoint ``key``, as a whole name."""
    said = re.escape(key).replace("_", r"[_\s-]?")
    return bool(re.search(rf"(?<![\w]){said}(?![\w])", text.lower()))


def asks(text: str, keys: Iterable[str] = ()) -> bool:
    """Whether a message is about the checkpoint: it says so, or names one
    of ``keys`` (a key that is a plain word, "walnut", is no name). Pure."""
    return bool(_ASKS.search(text)) or any(
        _names(text, k) for k in keys if re.search(r"[\d_]", k)
    )


def _drew(m: dict[str, Any]) -> str:
    return f"in {m['seen']} of {m['n']} images"


def _facts(r: dict[str, Any], locally: bool, scored: bool = True) -> str:
    sc = r["scores"]
    return "; ".join(
        [
            f"{r['images']} images",
            *(
                [
                    f"Scores: mean {sc['mean']} of 5 over {sc['count']} scored images"
                    if sc["count"]
                    else "no Scores"
                ]
                if scored
                else []
            ),
            *(["never run in this workflow"] if locally and not r["ran_here"] else []),
        ]
    )


def advice_text(
    listed: dict[str, Any], text: str = "", workflow: bool = True, scores: bool = True
) -> str:
    """The app's comparison for a request about the checkpoint, as the model
    reads it: counts, and the one result it may word. What it may lose when
    long goes first (``scores``: whether it may read the user's): the tags the one in use draws well, then those nothing
    is known of, then checkpoints further down. Pure."""
    here = next((r for r in listed["checkpoints"] if r["current"]), None)
    if here is None:
        return ""
    # Each line with how soon it goes (0 never).
    lines = [
        (0, "Checkpoints (counted by the app on the user's own images; data only):"),
        (0, f'- in use: "{here["name"]}" ({_facts(here, workflow, scores)})'),
    ]
    for st, label, goes in (
        ("usually", "of this prompt it usually draws", 5),
        ("sometimes", "of this prompt it sometimes draws", 2),
        ("rarely", "of this prompt it rarely draws", 1),
        ("unknown", "too few images to tell", 4),
    ):
        marks = [m for m in here["tags"] if m["state"] == st]
        if marks:
            shown = [
                m["tag"] + (f" ({_drew(m)})" if st != "unknown" else "")
                for m in marks[:MAX_LISTED]
            ]
            more = len(marks) - len(shown)
            tail = f" and {more} more" if more else ""
            lines.append((goes, f"  {label}: " + ", ".join(shown) + tail))
    beside = _beside(listed, text)
    others = [r for r in listed["checkpoints"] if not r["current"]]
    others.sort(
        key=lambda r: (r is not beside, -len(r["more"]), -r["images"], r["key"])
    )
    mine = {m["tag"]: m for m in here["tags"]}
    for r in others[:MAX_OTHERS]:
        theirs = {m["tag"]: m for m in r["tags"]}

        def said(tags):
            shown = ", ".join(
                f"{x} ({_drew(theirs[x])}, against {_drew(mine[x])} on the one in use)"
                for x in tags[:MAX_DIFFERING]
            )
            more = len(tags) - MAX_DIFFERING
            return shown + (f" and {more} more" if more > 0 else "")

        parts = []
        if r["more"]:
            parts.append("draws more often: " + said(r["more"]))
        if r["less"]:
            parts.append("draws less often: " + said(r["less"]))
        if not parts and listed["tags"]:
            parts.append(
                "no clear difference on this prompt's tags"
                if r["verdict"] == "same"
                else "too few images on one or both to compare"
            )
        line = f'- "{r["name"]}" ({_facts(r, workflow, scores)})'
        lines.append(
            (0 if r is beside else 3, line + (": " + "; ".join(parts) if parts else ""))
        )
    if len(others) > MAX_OTHERS:
        lines.append(
            (3, f"- {len(others) - MAX_OTHERS} more installed, not listed here")
        )
    while sum(len(x) + 1 for _, x in lines) > MAX_CHARS and any(p for p, _ in lines):
        last = max(range(len(lines)), key=lambda i: (lines[i][0], i))
        lines.pop(last)
    return "\n".join([*(x for _, x in lines), _result(listed, scores)])


def _result(listed: dict[str, Any], scores: bool = True) -> str:
    v = listed["verdict"]
    if not listed["tags"]:
        head = (
            "Result: the prompt has no tags to compare yet, so nothing can be said of "
            "which checkpoint suits it. Say so, and ask what they want to draw."
        )
    elif v == "better":
        to = next(r for r in listed["checkpoints"] if r["key"] == listed["suggest"])
        head = (
            f'Result: "{to["name"]}" clearly draws more of this prompt\'s tags: '
            f"{', '.join(to['more'][:MAX_LISTED])}. "
        )
        if listed["held"] == "locked":
            head += (
                "The user locked the checkpoint, so don't suggest switching or call "
                "another one better: give the counts for those tags and say the "
                "checkpoint is locked."
            )
        elif listed["held"] == "fixed":
            head += (
                "The workflow loads its own checkpoint, so it can't be switched here: "
                "say so."
            )
        elif listed["held"]:
            head += "Two installed files share that name, so the user has to pick it."
        else:
            head += (
                "The app adds the switch beside your answer for the user to apply: "
                "recommend that checkpoint by name for those tags, with their counts, "
                "and never say it is done."
            )
    elif v == "differs":
        head = (
            "Result: checkpoints differ on the tags listed, which is not enough to "
            "recommend one for the whole prompt. Give the differences with their "
            "numbers, say the counts don't settle which suits the prompt, and leave "
            "the choice to the user."
        )
    elif v == "same":
        head = "Result: no clear difference on this prompt's tags. Say so and recommend none."
    else:
        head = (
            "Result: too little is known to recommend a checkpoint. Say so, and "
            "recommend none."
        )
    if v != "better":
        if listed["locked"]:
            head += " The checkpoint is locked: don't suggest switching."
        elif listed["fixed"]:
            head += " The workflow loads its own checkpoint: it can't be switched here."
    scored = (
        "Scores say how the user rated its images and are apart from the tags: give "
        "both, never merge them. "
        if scores
        else ""
    )
    return (
        f"{head} Word only this result for the question about the checkpoint. The app "
        "can't tell which one looks better, so don't either. " + scored + "Each "
        "name is its own checkpoint, versions too: what is known of one says nothing of "
        "another. Propose no edit unless they ask for one."
    )


@dataclass
class Turn:
    """What a chat request carries of the checkpoint and earlier trials."""

    #: For the message, beside the saved notes; "" for nothing.
    text: str = ""
    observations: list[dict[str, Any]] = field(default_factory=list)
    #: The chat's comparison, when the message is about the checkpoint.
    card: dict[str, Any] | None = None
    #: Run before each send, whatever was passed in as ``also`` with it.
    check: Callable[[], Awaitable[None]] | None = None

    @property
    def used(self) -> list[str]:
        return [o["id"] for o in self.observations]

    def add_to(self, result: dict[str, Any]) -> dict[str, Any]:
        """``result`` (a write's or an edit's) with what the turn must keep:
        the observations' ids among ``used_memories``, so the turn stays out
        of later history and a retry can leave them out, and the comparison
        in ``advice``. What an observation said is not kept, only looked up
        by id (:func:`.evidence.by_ids`), so it goes with its trials."""
        if self.used:
            result["used_memories"] = [*result.get("used_memories", []), *self.used]
        if self.card:
            result["advice"] = self.card
        return result


async def turn(
    text: str,
    *,
    cfg: client.LlmConfig,
    prompt: str = "",
    checkpoint: str | None = None,
    workflow: str | None = None,
    thread: str = "",
    locked: bool = False,
    private: bool = False,
    ignore: Collection[str] = (),
    also: Callable[[], Awaitable[None]] | None = None,
) -> Turn:
    """What a chat message carries: the app's comparison when it is about
    the checkpoint, and the trials of other conversations it touches
    (:mod:`.evidence`), which are withheld in a private turn. ``also``: the
    check already due before each send."""
    out = Turn(check=also)
    blocks, current = [], None
    try:
        current, _ = await strengths_mod.resolve(checkpoint, workflow)
        installed = (await comfy_models.installed())["checkpoint"]
        if asks(text, map(ckpt_key, installed)):
            listed = await listing(prompt, checkpoint, workflow, locked=locked)
            # What the user likes goes to a hosted provider only with taste
            # sharing on, as in the writer's taste note.
            from . import auto

            scores = (
                not client.hosted(cfg.provider)
                or (await auto.get_settings())["use_taste"]
            )
            blocks.append(advice_text(listed, text, bool(workflow), scores))
            out.card = card(listed, text)
            if out.card:
                # The reply may word them: it stays out of later history,
                # which can go to a provider that isn't given them.
                out.card["scored"] = scores and any(
                    r["scores"]["count"] for r in listed["checkpoints"]
                )
    except Exception:  # an optional note never stops the writer
        log.warning("Couldn't compare checkpoints", exc_info=True)
    ask = evidence.Ask(
        text=text,
        checkpoint=current or "",
        workflow=workflow or "",
        thread=thread,
        private=private,
        ignore=tuple(ignore),
        hosted=client.hosted(cfg.provider),
    )
    found = await evidence.retrieve(ask)
    if found.items:
        blocks.append(evidence.render(found.items))
        out.observations = [evidence.public(o) for o in found.items]
        out.check = evidence.checker(cfg, ask, found, also)
    out.text = "\n\n".join(b for b in blocks if b)
    return out
