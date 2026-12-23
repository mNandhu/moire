"""What a checkpoint draws, learned from the library.

The LLM keeps nothing between calls, so it can't learn an image model's
strengths itself: Moiré counts them and puts them in its prompt.

Every generated image the tagger has read is a trial. Each prompted tag the
tagger knows either shows up in the image's AI tags or doesn't; counted per
checkpoint (``images.gen_model``), that is how often the checkpoint draws
the tag. Weighted occurrences (``(tag:1.3)``) are left out: a weight is the
user already pushing a tag the checkpoint resists.

A tag seen rarely everywhere is ambiguous: the checkpoint may leave it out,
or the tagger may just not see it (soft light, a mood). The LLM's checks
(:mod:`.feedback`) settle that one image at a time: each "prompted, not
seen" tag it calls present after all is a miss that was the tagger's. Those
verdicts are folded in once a tag has a few, so the profile sharpens the
more images are checked. How far they hold was measured with planted tags:
"not there" is right about 96% of the time; "there after all" is wrongly
given to about 6% of absent clothing tags, 20 to 30% of looks, poses and
settings, and half of framing tags, which are left out (``UNJUDGED``).
A check is read whether or not it still matches its image (a re-tag or a
new prompt since makes it outdated), as the search's `drawn:` term reads
``llm_seen``: accepted, since the picture it judged is mostly unchanged and
an outdated verdict is one of many.

Measured on the author's library (``bench/llm/strengths_eval.py``, notes in
``docs/dev/llm-integration-plan.md``): fitted on a checkpoint's earlier
images, these rates predict its later ones better than the tag's rate alone,
most for checkpoints unlike the rest (a photo model among anime ones). For
similar checkpoints most of what the counts know is which tags show at all,
and where a checkpoint's prompts changed over time its lists hold up least.
"""

from __future__ import annotations

import os
from collections import defaultdict
from collections.abc import Collection, Iterable
from dataclasses import dataclass, field
from typing import Any, Literal

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from ..characters import attire
from ..images import visibility
from ..tags import categories as tag_categories, index as tag_index, sensitivity_filter

#: Pseudo-trials pulling a checkpoint's rate toward :meth:`Strengths.prior`,
#: so a tag tried twice doesn't read 0% or 100%.
PRIOR = 10
#: Trials before a tag is listed as reliable or dropped.
MIN_TRIALS = 8
#: LLM checks before they correct a tag's rate.
MIN_CHECKS = 3
RELIABLE = 0.8
DROPPED = 0.35
#: The share of a tag's own images, before shrinking, that settles it as well:
#: 14 of 14 is "usually", however rarely other checkpoints draw it.
NEARLY_ALL, HARDLY_ANY = 0.9, 0.1
#: Facets whose "there after all" verdicts aren't counted. Planted absent
#: framing tags (close-up, upper_body) were called present about half the
#: time (bench/llm/feedback_eval.py, 2026-12): a judgment, not a sighting.
UNJUDGED = frozenset({"framing"})
#: A tag drawn this often everywhere (1girl, solo) says nothing about a
#: checkpoint: it is left off the reliable list.
TRIVIAL = 0.97
#: How much lower than on other checkpoints a rate must be to blame the
#: checkpoint rather than the tagger, when no LLM checks say which.
GAP = 0.3


_EXTENSIONS = (".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".sft")


def ckpt_key(name: str | None) -> str:
    """``SDXL/anima_v1.safetensors`` and ``anima_v1`` are one checkpoint.
    Keying a key changes nothing."""
    if not name:
        return ""
    key = os.path.basename(name.replace("\\", "/")).strip().lower()
    # A name that is only an extension stays as it is.
    while ext := next((e for e in _EXTENSIONS if key.endswith(e) and key != e), None):
        key = key[: -len(ext)]
    return key


State = Literal["usually", "sometimes", "rarely", "unknown"]


def state(rate: dict[str, Any] | None) -> State:
    """How often a checkpoint draws a tag, from its :meth:`Strengths.rate`:
    the one reading of it, for the profile, the list and the chat. The LLM's
    checks count where there are enough; under :data:`MIN_TRIALS` images it
    is not known. Pure."""
    if rate is None or rate["n"] < MIN_TRIALS:
        return "unknown"
    own = rate["seen"] / rate["n"]
    if rate["drawn"] is not None:
        share = rate["drawn"]
        if share >= RELIABLE or own >= NEARLY_ALL:
            return "usually"
        return "rarely" if share <= DROPPED else "sometimes"
    if rate["rate"] >= RELIABLE or own >= NEARLY_ALL:
        return "usually"
    if rate["rate"] <= DROPPED or own <= HARDLY_ANY:
        return "rarely"
    return "sometimes"


@dataclass
class Trials:
    n: int = 0
    seen: int = 0
    checks: int = 0
    #: LLM verdicts on misses: 1 for there after all, 0.5 for partly.
    present: float = 0.0


@dataclass
class Strengths:
    by_ckpt: dict[str, dict[str, Trials]] = field(default_factory=dict)
    tags: dict[str, Trials] = field(default_factory=dict)
    images: dict[str, int] = field(default_factory=dict)
    base: float = 0.5

    def pooled(self, tag: str) -> float:
        tr = self.tags.get(tag)
        return (tr.seen + 2 * self.base) / (tr.n + 2) if tr else self.base

    def prior(self, tag: str) -> float:
        """Where a checkpoint's rate starts: halfway between the tag's rate
        on every checkpoint and a coin flip. Other checkpoints only half
        tell: pulling all the way to their rate cost the checkpoints unlike
        the rest the most (bench/llm/strengths_eval.py)."""
        return (self.pooled(tag) + 0.5) / 2

    def rate(self, ckpt: str, tag: str) -> dict[str, Any] | None:
        """``{n, seen, rate, others, checks, drawn}``: ``rate`` is the
        tagger's (shrunk), ``drawn`` the share the image actually has once
        LLM checks are in (``None`` until there are enough)."""
        tr = self.by_ckpt.get(ckpt_key(ckpt), {}).get(tag)
        if tr is None:
            return None
        rate = (tr.seen + PRIOR * self.prior(tag)) / (tr.n + PRIOR)
        everywhere = self.tags[tag]
        on = everywhere.n - tr.n
        others = (everywhere.seen - tr.seen) / on if on >= MIN_TRIALS else None
        drawn = None
        if tr.checks >= MIN_CHECKS:
            drawn = rate + (1 - rate) * tr.present / tr.checks
        return {
            "n": tr.n,
            "seen": tr.seen,
            "rate": round(rate, 3),
            "others": None if others is None else round(others, 3),
            "checks": tr.checks,
            "drawn": None if drawn is None else round(drawn, 3),
        }

    def profile(self, ckpt: str, limit: int = 30) -> dict[str, Any]:
        """The checkpoint's reliable tags (most used first) and the ones it
        leaves out, each only where the evidence says the checkpoint, not the
        tagger, is why."""
        key = ckpt_key(ckpt)
        reliable, dropped = [], []
        for tag, tr in self.by_ckpt.get(key, {}).items():
            if tr.n < MIN_TRIALS or not sensitivity_filter.allowed(tag):
                continue
            r = self.rate(key, tag)
            assert r is not None
            how = state(r)
            row = {"tag": tag, **r}
            everywhere = self.tags[tag]
            if how == "usually":
                if everywhere.n < 100 or everywhere.seen / everywhere.n < TRIVIAL:
                    reliable.append(row)
            elif how == "rarely" and (
                r["drawn"] is not None
                or (r["others"] is not None and r["others"] >= r["rate"] + GAP)
            ):
                dropped.append(row)
        reliable.sort(key=lambda r: (-r["n"], r["tag"]))
        dropped.sort(key=lambda r: (-r["n"], r["tag"]))
        return {
            "checkpoint": key,
            "images": self.images.get(key, 0),
            "reliable": reliable[:limit],
            "dropped": dropped[:limit],
        }


def profile_text(profile: dict[str, Any], name: str) -> str:
    """The writer's note on the target checkpoint, or "" with nothing to say."""
    if not profile["reliable"] and not profile["dropped"]:
        return ""
    lines = [
        f'The image model is "{name}". From {profile["images"]} of the user\'s images made with it:'
    ]
    if profile["reliable"]:
        lines.append(
            "- tags it draws reliably (prefer these when they fit the request): "
            + ", ".join(r["tag"] for r in profile["reliable"])
        )
    if profile["dropped"]:
        lines.append(
            "- tags it often leaves out (avoid unless the request needs them; then add a common related tag that carries the same idea): "
            + ", ".join(
                f"{r['tag']} ({round(100 * (r['drawn'] if r['drawn'] is not None else r['rate']))}%)"
                for r in profile["dropped"]
            )
        )
    return "\n".join(lines)


async def build() -> Strengths:
    """Count every trial in the visible library. Pure SQL plus one pass."""
    vocab = await tag_categories.load()
    taggable = vocab.general | vocab.names
    im, it, gt = t.images, t.image_tags, t.image_gen_terms
    p, a = it.alias("p"), it.alias("a")
    weighted = (
        sa.select(gt.c.image_id)
        .where(gt.c.image_id == p.c.image_id, gt.c.term == p.c.base, gt.c.weight != 1)
        .exists()
    )
    stmt = (
        sa.select(im.c.gen_model, p.c.base, sa.func.count(), sa.func.count(a.c.tag))
        .select_from(
            p.join(im, im.c._id == p.c.image_id).outerjoin(
                a, sa.and_(a.c.image_id == p.c.image_id, a.c.tag == p.c.base)
            )
        )
        .where(
            p.c.tag.like("prompt:%"),
            im.c.gen_model.is_not(None),
            im.c.has_ai_tags,
            visibility.visible(),
            ~weighted,
        )
        .group_by(im.c.gen_model, p.c.base)
    )
    images = (
        sa.select(im.c.gen_model, sa.func.count())
        .where(
            im.c.gen_model.is_not(None),
            im.c.has_ai_tags,
            im.c.has_prompt_tags,
            visibility.visible(),
        )
        .group_by(im.c.gen_model)
    )
    fb = t.llm_feedback
    checks = (
        sa.select(fb.c.image_id, im.c.gen_model, fb.c.result)
        .select_from(fb.join(im, im.c._id == fb.c.image_id))
        .where(im.c.gen_model.is_not(None), im.c.has_ai_tags, visibility.visible())
    )
    pushed = sa.select(gt.c.image_id, gt.c.term).where(
        gt.c.weight != 1, gt.c.image_id.in_(sa.select(fb.c.image_id))
    )
    # The checked images' AI tags now: a re-tag may since have seen a tag the
    # check ruled on, and that trial already counts as seen.
    now_seen = sa.select(it.c.image_id, it.c.tag).where(
        it.c.image_id.in_(sa.select(fb.c.image_id)),
        ~it.c.tag.like("prompt:%"),
        ~it.c.tag.like("manual:%"),
    )
    async with async_conn() as conn:
        rows = (await conn.execute(stmt)).all()
        counts = (await conn.execute(images)).all()
        checked = (await conn.execute(checks)).all()
        skip = set((await conn.execute(pushed)).all())
        skip |= set((await conn.execute(now_seen)).all())
    # The same trials as the counts: a weighted occurrence isn't one, and a
    # tag the tagger sees now isn't a miss.
    verdicts = [
        (
            model,
            {
                "missed": [
                    m
                    for m in (result or {}).get("missed", [])
                    if (image_id, m.get("tag")) not in skip
                ]
            },
        )
        for image_id, model, result in checked
    ]
    return from_rows(rows, counts, verdicts, taggable)


def from_rows(
    rows: Iterable[tuple[str, str, int, int]],
    counts: Iterable[tuple[str, int]],
    verdicts: Iterable[tuple[str, dict[str, Any] | None]],
    taggable: Collection[str],
) -> Strengths:
    """The counts from ``(checkpoint, tag, trials, seen)``, images per
    checkpoint, and ``(checkpoint, feedback result)``. Pure."""
    s = Strengths()
    by: dict[str, dict[str, Trials]] = defaultdict(lambda: defaultdict(Trials))
    pooled: dict[str, Trials] = defaultdict(Trials)
    for model, tag, n, seen in rows:
        if tag not in taggable:
            continue
        tr = by[ckpt_key(model)][tag]
        tr.n += n
        tr.seen += seen
        pooled[tag].n += n
        pooled[tag].seen += seen
    for model, result in verdicts:
        tags = by.get(ckpt_key(model))
        for m in (result or {}).get("missed", []):
            tr = tags.get(m.get("tag")) if tags else None
            if tr is None or attire.facet_of(m["tag"]) in UNJUDGED:
                continue
            tr.checks += 1
            tr.present += {"tagger_missed": 1.0, "partial": 0.5}.get(
                m.get("verdict"), 0.0
            )
    for model, n in counts:
        key = ckpt_key(model)
        s.images[key] = s.images.get(key, 0) + n
    s.by_ckpt = {k: dict(v) for k, v in by.items()}
    s.tags = dict(pooled)
    total = sum(tr.n for tr in s.tags.values())
    s.base = sum(tr.seen for tr in s.tags.values()) / total if total else 0.5
    return s


async def strengths() -> Strengths:
    """The counts, as a tag view: rebuilt behind tag writes and past the
    views' TTL while the last one is served, so a new LLM check is folded in
    within a minute or so."""
    return await tag_index.cached(
        "views", ("llm_strengths", sensitivity_filter.max_level()), build
    )


async def resolve(
    checkpoint: str | None, workflow: str | None
) -> tuple[str | None, bool]:
    """The checkpoint a Generate draft will run and whether its workflow
    loads it itself: then the draft's own pick is never used. Else that pick,
    or the workflow's default."""
    if not workflow:
        return checkpoint, False
    # Imported here: generate imports this package's auto-check.
    from ..generate import batches, generator_discovery, generators_store

    gen = await generators_store.load_generator(workflow)
    if gen is None:
        return checkpoint, False
    if not gen["slots"].get("checkpoint"):
        return generator_discovery.base_settings(gen["graph"])["checkpoint"], True
    return checkpoint or batches.checkpoint_default(gen), False


async def target(checkpoint: str | None, workflow: str | None) -> str | None:
    """The checkpoint a Generate draft will run (:func:`resolve`)."""
    return (await resolve(checkpoint, workflow))[0]
