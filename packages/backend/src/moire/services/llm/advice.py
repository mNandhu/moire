"""Which checkpoint suits a prompt (docs/dev/llm-memory.md, M4).

Three signals, each with its count and never added up: how often a
checkpoint draws a tag (:mod:`.strengths`), the user's Scores on its images,
and the trials judged on it (:mod:`.trials`). Only the first ever ranks.

:func:`advise` compares the prompt's tags, checkpoint by checkpoint, and is
pure. The rates compared are the tagger's on both sides: the LLM checks'
correction (``drawn``) exists only where checks ran, so the side having it
would win by that alone. What is shown of one checkpoint is corrected, as in
its profile, and a gap the correction closes is no difference.

**Recommending is off** (:data:`RECOMMEND`). Checked on held-out images
(``bench/llm/strengths_eval.py``), a switch to the checkpoint that clearly
draws some tags more often did better on those tags, but over the whole
prompt it wasn't shown to beat staying. So the app shows what it
counted and how checkpoints differ, and names none as the better one. With
it on, one is suggested when it clearly draws a tag of the prompt more often
than the current one and clearly draws none less.

A checkpoint is one :func:`~moire.services.metadata.model_names.ckpt_key` everywhere: a version in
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
from ..generate.image_batch import NOT_RUN, NOT_TEST
from ..images import visibility
from ..images.scores import average
from ..metadata.model_names import ckpt_key, model_stem
from ..tags import categories as tag_categories, sensitivity_filter
from . import client, evidence, strengths as strengths_mod
from .strengths import GAP, MIN_TRIALS, DrawRates, state
from ..metadata.prompt_parse import prompt_pieces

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

#: "better": clearly draws some tags more and none less. "differs": clear
#: differences either way. "same": none, over enough tags. "unknown": too
#: few images to say.
Verdict = Literal["better", "differs", "same", "unknown"]


def tag_rows(
    s: DrawRates, checkpoint: str, tags: Iterable[str]
) -> list[dict[str, Any]]:
    """What ``checkpoint`` does with each of ``tags``: ``{tag, state, rate, n,
    seen, unsure, tagger, checked}``. ``rate`` is the one shown, with the LLM's
    checks in where there are enough (``checked``); ``tagger`` the tagger's
    alone, which :func:`compare` goes by. ``unsure``: rare on every
    checkpoint and not checked, so it may be the tagger that doesn't see it.
    Pure."""
    key = ckpt_key(checkpoint)
    out = []
    for tag in dict.fromkeys(tags):
        r = s.rate(key, tag)
        n = r["n"] if r else 0
        st = state(r)
        checked = bool(r and r["drawn"] is not None)
        out.append(
            {
                "tag": tag,
                "state": st,
                "rate": (r["drawn"] if checked else r["rate"])
                if r and st != "unknown"
                else None,
                "tagger": r["rate"] if r and st != "unknown" else None,
                "checked": checked,
                "n": n,
                "seen": r["seen"] if r else 0,
                "unsure": bool(
                    r
                    and st == "rarely"
                    and not checked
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
        if min(a["n"], b["n"]) < min_n or a["tagger"] is None or b["tagger"] is None:
            continue
        known += 1
        d = b["tagger"] - a["tagger"]
        low, high = (a, b) if d > 0 else (b, a)
        # The checks found the lower one's misses there after all.
        if abs(d) >= clear and high["tagger"] - low["rate"] >= clear:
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
    s: DrawRates,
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
    return {
        "count": n,
        "mean": average(n, sum((i + 1) * c for i, c in enumerate(stars))),
        "stars": stars,
    }


async def _ran(workflow: str | None) -> dict[str, int]:
    """Per checkpoint, the visible images made in ``workflow`` by Moiré, but
    for its tests and runs. One a retry returned again is one image."""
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
        sa.select(ckpt, sa.func.count(im.c._id.distinct()))
        .select_from(
            b.join(r, r.c.batch_id == b.c._id)
            .join(o, o.c.request_id == r.c._id)
            .join(im, im.c._id == o.c.image_id)
        )
        .where(b.c.generator_id == workflow, visibility.visible(), NOT_TEST, NOT_RUN)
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
    called = await _called([*(f[0] for f in files.values()), current or ""])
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
                "called": called.get(key, []),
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


def _nicknamed(listed: dict[str, Any], text: str) -> tuple[str, dict] | None:
    """The other checkpoint ``text`` calls by a part of its name, and that
    part. A word the one in use goes by as well means that one. Of several,
    the one that is all that name ("hazel_v2" before "mixHazel"), then the
    most used."""
    here = next((r for r in listed["checkpoints"] if r["current"]), None)
    mine = set(here.get("called", [])) if here else set()
    found = [
        (len(r["called"]), -r["images"], r["key"], word, r)
        for r in listed["checkpoints"]
        if not r["current"]
        for word in r.get("called", [])
        if word not in mine and _names(text, word)
    ]
    return min(found, key=lambda x: x[:3])[3:] if found else None


def _named(listed: dict[str, Any], text: str) -> dict[str, Any] | None:
    """The other checkpoint ``text`` names, in full or by a part of the name."""
    others = [r for r in listed["checkpoints"] if not r["current"]]
    # The longest name first: "model_v1" is also in "model_v10".
    for r in sorted(others, key=lambda r: -len(r["key"])):
        if _names(text, r["key"]):
            return r
    nicknamed = _nicknamed(listed, text)
    return nicknamed[1] if nicknamed else None


def _beside(listed: dict[str, Any], text: str) -> dict[str, Any] | None:
    """The checkpoint to put beside the current one: the one ``text`` names,
    else the suggested one, else the one that differs most in its favour,
    else the most used that could be compared."""
    if named := _named(listed, text):
        return named
    others = [r for r in listed["checkpoints"] if not r["current"]]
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
#: The words of a file name that say which model it is not.
_PLAIN = frozenset(
    "anime base checkpoint diffusion final hyper inpaint lightning merge merged "
    "model models pruned real realistic stable style suite turbo version vision".split()
)
#: A name in one of these is about the checkpoint; alone it may be anything.
_CHOICE = re.compile(
    r"\b(?:or|vs|versus|better|best|worse|compared?|comparison|switch|swap|use|using"
    r"|try|instead|prefer|good at|(?:what|how) about)\b"
    r"|^\s*(?:how|does|do|is|are|(?:should|would|will|can|could)(?!\s+(?:you|we)\b))\b",
    re.I,
)
_HOW_WELL = re.compile(r"\bhow (?:well|good)\b|\bgood at\b", re.I)
#: Model families people name without having a file called so.
_FAMILIES = ("animagine", "illustrious", "noobai", "sdxl")


def nicknames(name: str) -> list[str]:
    """What a file might be called for short: the words its name is made of,
    without versions and :data:`_PLAIN` ones. ``mixHazelXL_v21`` goes by
    "hazel". Pure."""
    words = re.findall(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+", model_stem(name))
    out = []
    for word, after in zip(words, [*words[1:], ""]):
        # The v of a version run into the word: "hazelv2".
        if after.isdigit() and word.endswith("v"):
            word = word[:-1]
        if len(word) >= 4 and word.isalpha() and word.lower() not in _PLAIN:
            out.append(word.lower())
    return list(dict.fromkeys(out))


async def _called(names: Iterable[str]) -> dict[str, list[str]]:
    """:func:`nicknames` per checkpoint, without the ones that are tags
    ("walnut"): in a message those are something to draw."""
    vocab = await tag_categories.load()
    return {
        ckpt_key(n): [
            w for w in nicknames(n) if w not in vocab.general and w not in vocab.names
        ]
        for n in names
        if n
    }


#: The most the block takes, tags per line and other checkpoints in it.
MAX_CHARS = 2400
MAX_LISTED = 12
MAX_DIFFERING = 6
MAX_OTHERS = 3


def _names(text: str, key: str) -> bool:
    """Whether ``text`` names the checkpoint ``key``, as a whole name."""
    said = re.escape(key).replace("_", r"[_\s-]?")
    return bool(re.search(rf"(?<![\w]){said}(?![\w])", text.lower()))


def asks(text: str, keys: Iterable[str] = (), called: Iterable[str] = ()) -> bool:
    """Whether a message is about the checkpoint: it says so, names one of
    ``keys`` (a key that is a plain word, "walnut", is no name), or weighs one
    by a word of its name (``called``) or its family's. Pure."""
    if _ASKS.search(text) or any(
        _names(text, k) for k in keys if re.search(r"[\d_]", k)
    ):
        return True
    return bool(_CHOICE.search(text)) and any(
        _names(text, w) for w in (*called, *_FAMILIES)
    )


def _drew(m: dict[str, Any]) -> str:
    seen = f"in {m['seen']} of {m['n']} images"
    if m["checked"] and m["rate"] - m["tagger"] >= CLEAR / 2:
        return (
            f"about {round(100 * m['rate'])}% of {m['n']} images by the image checks; "
            f"the tagger alone misses it, seeing it {seen}"
        )
    return seen


def _facts(r: dict[str, Any], locally: bool, scored: bool = True) -> str:
    sc = r["scores"]
    return "; ".join(
        [
            f"{r['images']} images",
            *(
                [
                    "no Scores"
                    if not sc["count"]
                    else f"Scores: {sc['count']} scored images, too few for a mean"
                    if sc["mean"] is None
                    else f"Scores: mean {sc['mean']} of 5 over {sc['count']} scored images"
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
    # Asked of one, only that one is told: with others beside it, the model at
    # times gave it their counts.
    named = _named(listed, text)
    if named or _of_its_own(listed, text):
        others = [named] if named else []
    mine = {m["tag"]: m for m in here["tags"]}
    for r in others[:MAX_OTHERS]:
        theirs = {m["tag"]: m for m in r["tags"]}

        # Each tag under the one that draws it more.
        def said(tags, side, against, where):
            shown = ", ".join(
                f"{x} ({_drew(side[x])}, against {_drew(against[x])} on {where})"
                for x in tags[:MAX_DIFFERING]
            )
            more = len(tags) - MAX_DIFFERING
            return shown + (f" and {more} more" if more > 0 else "")

        parts = []
        if r["more"]:
            parts.append(
                "draws more often than the one in use: "
                + said(r["more"], theirs, mine, "the one in use")
            )
        if r["less"]:
            parts.append(
                f'the one in use, "{here["name"]}", draws more often: '
                + said(r["less"], mine, theirs, "this one")
            )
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
    if nicknamed := _nicknamed(listed, text):
        word, meant = nicknamed
        if meant is beside:
            lines.append((0, f'By "{word}" the user means "{meant["name"]}".'))
    known = {w for r in listed["checkpoints"] for w in (r["key"], *r.get("called", []))}
    for word in _FAMILIES:
        if _names(text, word) and not any(word in k for k in known):
            lines.append(
                (0, f'No installed checkpoint is called "{word}": say so first.')
            )
    return "\n".join([*(x for _, x in lines), _result(listed, scores, text)])


def _of_its_own(listed: dict[str, Any], text: str) -> bool:
    """Whether ``text`` asks how well the one in use does, and of no other."""
    return bool(_HOW_WELL.search(text)) and not _named(listed, text)


def _listed_out(items: list[str]) -> str:
    return " and ".join(x for x in (", ".join(items[:-1]), *items[-1:]) if x)


def _against(a: dict[str, Any], b: dict[str, Any]) -> str:
    def of(m):
        if m["checked"] and m["rate"] - m["tagger"] >= CLEAR / 2:
            return f"about {round(100 * m['rate'])}% of {m['n']}"
        return f"{m['seen']} of {m['n']}"

    return f"{a['tag']} ({of(a)} against {of(b)})"


def comparison(listed: dict[str, Any], text: str = "", scores: bool = True) -> str:
    """The answer to which checkpoint, in the app's own words: which tags each
    of the two draws more often and the user's Scores, or that nothing is known
    of the one in use when only that is asked. "" where the model may word the
    result itself: a recommendation, no difference, or how the one in use does.
    Left to word these, it at times gave a tag to the wrong side or made up
    counts, however it was told. Pure."""
    here = next((r for r in listed["checkpoints"] if r["current"]), None)
    other = _beside(listed, text)
    if here and listed["tags"] and _of_its_own(listed, text):
        if any(m["state"] != "unknown" for m in here["tags"]):
            return ""
        said = f"{here['name']} has too few images to tell how it draws this prompt."
        if scores and here["scores"]["mean"] is not None:
            s = here["scores"]
            said += f" Your mean Score for it: {s['mean']:g} over {s['count']}."
        return said
    if (
        here is None
        or other is None
        or not listed["tags"]
        or listed["verdict"] == "better"
    ):
        return ""
    if other["verdict"] == "unknown" and _named(listed, text):
        said = [f"{other['name']} has too few images to compare on this prompt."]
    elif other["verdict"] == "differs":
        mine = {m["tag"]: m for m in here["tags"]}
        theirs = {m["tag"]: m for m in other["tags"]}
        said = []
        for name, tags, side, against in (
            (other["name"], other["more"], theirs, mine),
            (f"{here['name']} (in use)", other["less"], mine, theirs),
        ):
            shown = [_against(side[x], against[x]) for x in tags[:MAX_DIFFERING]]
            if len(tags) > MAX_DIFFERING:
                shown.append(f"{len(tags) - MAX_DIFFERING} more")
            if shown:
                said.append(f"{name} draws {_listed_out(shown)} more often.")
        said.append("The counts don't settle which suits the prompt.")
    else:
        return ""
    rated = [r for r in (here, other) if r["scores"]["mean"] is not None]
    if scores and rated:
        means = [
            f"{r['scores']['mean']:g} over {r['scores']['count']} for {r['name']}"
            for r in rated
        ]
        said.append(f"Your mean Scores: {_listed_out(means)}.")
    return " ".join(said)


def _result(listed: dict[str, Any], scores: bool = True, text: str = "") -> str:
    v = listed["verdict"]
    ready = comparison(listed, text, scores)
    if v != "better" and (named := _named(listed, text)):
        v = named["verdict"] or "unknown"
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
    elif ready:
        head = (
            "Result: already worded. Copy it as it is, numbers and all, and add no other "
            f"count, tag or Score: {ready}"
        )
    elif _of_its_own(listed, text):
        head = (
            "Result: they ask how well the one in use draws this prompt. Give the tags "
            "it usually, sometimes and rarely draws, with their counts."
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
        if scores and not ready
        else ""
    )
    return (
        f"{head} Word only this result for the question about the checkpoint. The app "
        "can't tell which one looks better, so don't either, and say nothing of what a "
        "model is known for. " + scored + "Each "
        "name is its own checkpoint, versions too: what is known of one says nothing of "
        "another. Propose no edit unless they ask for one."
    )


def _holds(reply: str, said: str) -> bool:
    """Whether ``reply`` is ``said``, but for its typography, and gives no
    count beside it. Pure."""

    def plain(s: str) -> str:
        return re.sub(r"[\s_*`\"“”]+", " ", s.replace("’", "'")).strip().lower()

    before, found, after = plain(reply).partition(plain(said))
    return bool(found) and not re.search(r"\d+ ?(?:/|of) ?\d+", before + after)


@dataclass
class Turn:
    """What a chat request carries of the checkpoint and earlier trials."""

    #: For the message, beside the saved notes; "" for nothing.
    text: str = ""
    observations: list[dict[str, Any]] = field(default_factory=list)
    #: The chat's comparison, when the message is about the checkpoint.
    card: dict[str, Any] | None = None
    #: The comparison in the app's words, which the reply must hold.
    said: str = ""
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
        by id (:func:`.evidence.by_ids`), so it goes with its trials. A reply
        without the comparison as the app worded it (``said``) is that
        comparison instead: its own version can have the sides mixed up."""
        if self.said:
            for v in result.get("variants", []):
                if not _holds(v.get("reply") or "", self.said):
                    v["reply"] = self.said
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
        called = await _called([*installed, current or ""])
        words = [w for ws in called.values() for w in ws]
        if asks(text, map(ckpt_key, installed), words):
            listed = await listing(prompt, checkpoint, workflow, locked=locked)
            # What the user likes goes to a hosted provider only with taste
            # sharing on, as in the writer's taste note.
            from . import auto

            scores = await auto.tells_scores(cfg.provider)
            blocks.append(advice_text(listed, text, bool(workflow), scores))
            out.said = comparison(listed, text, scores)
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
