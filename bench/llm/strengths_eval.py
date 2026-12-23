"""Whether a checkpoint's learned strengths (services/llm/strengths.py)
predict its next images.

Each checkpoint's images are split into thirds by time. The shrinkage
prior is picked on a validation split (first third trains, second tests)
from a small grid; everything reported trains on the first two thirds and
tests on the last, which the pick never saw. For every (image, prompted tag the
tagger knows) in the test half, each predictor gives the chance the tagger
sees the tag, scored by log loss (lower is better):

- ``global``: one rate for every tag.
- ``tag``: the tag's rate over every checkpoint (all training halves).
- ``ckpt_raw``: the checkpoint's own rate, add-one smoothed.
- ``app``: the app's estimate (``Strengths.rate``: the checkpoint's rate
  shrunk toward ``Strengths.prior``).

- ``picked``: the grid's validation winner, for comparison with ``app``.

Also: whether per-tag rates keep their order (Spearman, tags with 5+ trials
on both sides), and whether the profile's reliable / often-left-out lists
hold up on the last third (with the trials behind each figure).

And whether the checkpoint advice (``services/llm/advice.py``) holds up:
each distinct later prompt is replayed with the checkpoint it ran on as the
current one and the app's own ``advise`` fitted on the earlier images. What
the suggested checkpoint and the current one then drew of the prompt's tags,
each on its own held-out images, is compared: on the tags the advice names,
and on every tag of the prompt both have held-out trials for (a switch can
cost other tags). Prompts count once, then pairs of checkpoints count once.
"No advice" is staying, a gain of 0; ``any switch`` is the mean over every
other candidate, and ``best overall`` always takes the one that draws most
over all tags. The limits are read off the validation split only
(printed first); the test split is reported for the app's own, for
every checkpoint and for those ComfyUI lists now.

Usage (repo root, snapshot at $BENCH_WORK/llm; no LLM needed):

    node scripts/uv-backend.mjs run python bench/llm/strengths_eval.py

Writes ``results/strengths-<stamp>.json`` (checkpoint names: stays local).
"""

from __future__ import annotations

import asyncio
import json
import math
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import benv  # noqa: E402

benv.setup()

import sqlalchemy as sa  # noqa: E402

from moire.database import schema as t  # noqa: E402
from moire.database.db import async_conn, ensure_schema  # noqa: E402
from moire.services.llm import advice, strengths as st  # noqa: E402
from moire.services.metadata.model_names import ckpt_key  # noqa: E402
from moire.services.tags import categories  # noqa: E402

MIN_IMAGES = 60


async def observations() -> list[tuple[str, float, str, str, bool]]:
    """``(image, mtime, checkpoint, tag, seen)`` for every unweighted
    prompted tag on an image with a checkpoint and AI tags."""
    im, gt = t.images, t.image_gen_terms
    p, a = t.image_tags.alias("p"), t.image_tags.alias("a")
    weighted = (
        sa.select(gt.c.image_id)
        .where(gt.c.image_id == p.c.image_id, gt.c.term == p.c.base, gt.c.weight != 1)
        .exists()
    )
    stmt = (
        sa.select(im.c._id, im.c.mtime, im.c.gen_model, p.c.base, a.c.tag.is_not(None))
        .select_from(
            p.join(im, im.c._id == p.c.image_id).outerjoin(
                a, sa.and_(a.c.image_id == p.c.image_id, a.c.tag == p.c.base)
            )
        )
        .where(
            p.c.tag.like("prompt:%"),
            im.c.gen_model.is_not(None),
            im.c.has_ai_tags,
            ~im.c.quarantined,
            ~weighted,
        )
    )
    async with async_conn() as conn:
        return [tuple(r) for r in (await conn.execute(stmt)).all()]


def ll(p: float, hit: bool) -> float:
    p = min(max(p, 0.02), 0.98)
    return -math.log(p if hit else 1 - p)


GRID = [(m, mix) for m in (2, 5, 10, 20) for mix in (0.0, 0.5)]


def spearman(a: list[float], b: list[float]) -> float | None:
    if len(a) < 5:
        return None

    def ranks(xs):
        order = sorted(range(len(xs)), key=lambda i: xs[i])
        r = [0.0] * len(xs)
        for pos, i in enumerate(order):
            r[i] = pos
        return r

    ra, rb = ranks(a), ranks(b)
    ma, mb = sum(ra) / len(ra), sum(rb) / len(rb)
    cov = sum((x - ma) * (y - mb) for x, y in zip(ra, rb))
    va = math.sqrt(sum((x - ma) ** 2 for x in ra))
    vb = math.sqrt(sum((y - mb) ** 2 for y in rb))
    return round(cov / (va * vb), 3) if va and vb else None


def fit(obs, ids: set, taggable) -> st.Strengths:
    agg, hits, counts = Counter(), Counter(), Counter()
    for iid, _, model, tag, seen in obs:
        if iid in ids:
            agg[(model, tag)] += 1
            hits[(model, tag)] += seen
    seen_imgs = {(model, iid) for iid, _, model, _, _ in obs if iid in ids}
    for model, _ in seen_imgs:
        counts[model] += 1
    rows = [(m, tg, n, hits[(m, tg)]) for (m, tg), n in agg.items()]
    return st.from_rows(rows, counts.items(), [], taggable)


def variant(s: st.Strengths, ck: str, tag: str, m: int, mix: float) -> float:
    p0 = s.pooled(tag) * (1 - mix) + 0.5 * mix
    tr = s.by_ckpt.get(ck, {}).get(tag)
    return ((tr.seen if tr else 0) + m * p0) / ((tr.n if tr else 0) + m)


#: Held-out images a tag needs on a checkpoint to be compared there.
MIN_HELD = 3
LIMITS = [
    {"clear": c, "min_n": n} for c in (0.2, 0.3, 0.4) for n in (st.MIN_TRIALS, 15)
]


def _mean(xs):
    xs = list(xs)
    return sum(xs) / len(xs) if xs else None


def _r(x, k=3):
    return None if x is None else round(x, k)


def held_advice(obs, key, s, test: set, pool: list[str], **limits) -> dict:
    """The advice for each distinct prompt of ``test``, among ``pool``,
    against what was then drawn there."""
    prompts, drawn = defaultdict(set), defaultdict(lambda: [0, 0])
    for iid, _, _, tag, seen in obs:
        if iid in test and key[iid] in pool:
            prompts[iid].add(tag)
            drawn[(key[iid], tag)][0] += 1
            drawn[(key[iid], tag)][1] += seen
    held = {k: v[1] / v[0] for k, v in drawn.items() if v[0] >= MIN_HELD}
    asked = {(key[iid], frozenset(tags)) for iid, tags in prompts.items()}

    def gain(a, b, tags):
        return _mean(
            held[b, t] - held[a, t] for t in tags if {(a, t), (b, t)} <= held.keys()
        )

    def overall(ck):
        # Like for like: against each tag's rate everywhere.
        return _mean(
            s.rate(ck, tg)["rate"] - s.pooled(tg)
            for tg, tr in s.by_ckpt.get(ck, {}).items()
            if tr.n >= st.MIN_TRIALS
        )

    level = {ck: overall(ck) or 0 for ck in pool}
    top = max(pool, key=lambda k: level[k]) if pool else None
    verdicts, pairs = Counter(), defaultdict(list)
    tags_named = defaultdict(set)
    anything, always = [], []
    for here, tags in sorted(asked, key=lambda x: (x[0], sorted(x[1]))):
        got = advice.advise(s, tags, here, pool, recommend=True, **limits)
        verdicts[got["verdict"]] += 1
        others = [gain(here, k, tags) for k in pool if k != here]
        anything += [g for g in others if g is not None]
        if top != here and (g := gain(here, top, tags)) is not None:
            always.append(g)
        to = got["suggest"]
        if to:
            named = got["against"][to]["more"]
            pairs[here, to].append((gain(here, to, named), gain(here, to, tags)))
            tags_named[here, to].update(named)

    def summed(i):
        """Mean over prompts, over pairs, and the prompts it helped or hurt."""
        flat = [g[i] for gs in pairs.values() for g in gs if g[i] is not None]
        per = [
            m
            for gs in pairs.values()
            if (m := _mean(g[i] for g in gs if g[i] is not None)) is not None
        ]
        return {
            "prompts": len(flat),
            "gain": _r(_mean(flat)),
            "helped": sum(g > 0 for g in flat),
            "hurt": sum(g < 0 for g in flat),
            "pairs": len(per),
            "gain_by_pair": _r(_mean(per)),
            "pairs_helped": sum(p > 0 for p in per),
        }

    return {
        "prompts": len(asked),
        "verdicts": dict(verdicts),
        "named_tags": summed(0),
        "all_tags": summed(1),
        "any_switch": _r(_mean(anything)),
        "best_overall": _r(_mean(always)),
        "by_pair": {
            f"{a} -> {b}": {
                "prompts": len(gs),
                "tags": len(tags_named[a, b]),
                "named": _r(_mean(g[0] for g in gs if g[0] is not None)),
                "all": _r(_mean(g[1] for g in gs if g[1] is not None)),
            }
            for (a, b), gs in pairs.items()
        },
    }


async def main() -> None:
    """Thirds by time per checkpoint. The prior is picked on 1 -> 2 (the
    validation split); everything reported is 1+2 -> 3, which the pick
    never saw."""
    await ensure_schema()
    vocab = await categories.load()
    taggable = vocab.general | vocab.names
    obs = [o for o in await observations() if o[3] in taggable]
    images = defaultdict(dict)
    for iid, mtime, model, _, _ in obs:
        images[ckpt_key(model)][iid] = mtime or 0
    third = [set(), set(), set()]
    tested = {}
    for ck, ids in images.items():
        order = sorted(ids, key=lambda i: (ids[i], i))
        k = len(order) // 3
        for i, part in enumerate((order[:k], order[k : 2 * k], order[2 * k :])):
            third[i].update(part)
        if len(order) >= MIN_IMAGES:
            tested[ck] = len(order)
    key = {iid: ckpt_key(model) for iid, _, model, _, _ in obs}

    # Validation: pick the prior on 1 -> 2.
    s = fit(obs, third[0], taggable)
    val = Counter()
    n_val = 0
    for iid, _, _, tag, seen in obs:
        ck = key[iid]
        if iid in third[1] and ck in tested:
            n_val += 1
            for m, mix in GRID:
                val[(m, mix)] += ll(variant(s, ck, tag, m, mix), seen)
    picked = min(GRID, key=lambda v: val[v])
    validation = {f"m{m}_mix{mix}": round(val[(m, mix)] / n_val, 4) for m, mix in GRID}

    # Validation of the advice's limits, on the same split.
    limits = {
        f"clear{lim['clear']}_n{lim['min_n']}": held_advice(
            obs, key, s, third[1], sorted(tested), **lim
        )
        for lim in LIMITS
    }
    for name, got in limits.items():
        got = {k: v for k, v in got.items() if k != "by_pair"}
        print("advice validation", name, json.dumps(got), flush=True)

    # Report: 1+2 -> 3.
    s = fit(obs, third[0] | third[1], taggable)
    report = {
        "picked_on_validation": f"m{picked[0]}_mix{picked[1]}",
        "app": f"m{st.PRIOR}_mix0.5",
        "validation": validation,
        "checkpoints": {},
    }
    for rank, ck in enumerate(sorted(tested, key=lambda k: -tested[k]), 1):
        own = s.by_ckpt.get(ck, {})
        loss = defaultdict(list)
        per_tag = defaultdict(lambda: [0, 0])
        for iid, _, _, tag, seen in obs:
            if iid not in third[2] or key[iid] != ck:
                continue
            per_tag[tag][0] += 1
            per_tag[tag][1] += seen
            r = s.rate(ck, tag)
            tr = own.get(tag)
            loss["global"].append(ll(s.base, seen))
            loss["tag"].append(ll(s.pooled(tag), seen))
            loss["ckpt_raw"].append(
                ll((tr.seen + 1) / (tr.n + 2) if tr else s.pooled(tag), seen)
            )
            loss["app"].append(ll(r["rate"] if r else s.prior(tag), seen))
            loss["picked"].append(ll(variant(s, ck, tag, *picked), seen))
        prof = s.profile(ck, limit=1000)
        common = [tg for tg, tr in own.items() if tr.n >= 5 and per_tag[tg][0] >= 5]

        def held(rows):
            xs = [per_tag[r["tag"]] for r in rows if per_tag[r["tag"]][0] >= 3]
            n = sum(x[0] for x in xs)
            return {
                "tags": len(rows),
                "tested": len(xs),
                "trials": n,
                "test_rate": round(sum(x[1] for x in xs) / n, 3) if n else None,
            }

        report["checkpoints"][f"ckpt{rank}"] = {
            "name": ck,
            "images": tested[ck],
            "test_trials": len(loss["global"]),
            "logloss": {k: round(sum(v) / len(v), 4) for k, v in loss.items()},
            "spearman": spearman(
                [own[tg].seen / own[tg].n for tg in common],
                [per_tag[tg][1] / per_tag[tg][0] for tg in common],
            ),
            "spearman_tags": len(common),
            "reliable": held(prof["reliable"]),
            "dropped": held(prof["dropped"]),
        }
        print(
            f"ckpt{rank}", json.dumps(report["checkpoints"][f"ckpt{rank}"]), flush=True
        )
    async with async_conn() as conn:
        listed = {
            ckpt_key(n)
            for (n,) in await conn.execute(
                sa.select(t.comfy_models.c.name).where(
                    t.comfy_models.c.kind == "checkpoint"
                )
            )
        }
    report["advice"] = {
        "limits": {"clear": advice.CLEAR, "min_n": st.MIN_TRIALS},
        "validation": limits,
        "all": held_advice(obs, key, s, third[2], sorted(tested)),
        # Every listed one with images, however few.
        "listed": held_advice(obs, key, s, third[2], sorted(listed & set(images))),
    }
    for k in ("all", "listed"):
        print("advice", k, json.dumps(report["advice"][k], indent=1), flush=True)
    print(
        "validation", json.dumps(validation), "picked", report["picked_on_validation"]
    )
    path = benv.RESULTS / f"strengths-{time.strftime('%Y%m%d-%H%M%S')}.json"
    path.write_text(json.dumps(report, indent=1))
    print(path)


if __name__ == "__main__":
    asyncio.run(main())
