"""Does tag adherence say how good an image is, and can the LLM tell?

The feedback check (services/llm/feedback.py) grades how much of the prompt
made it into the image. A good-looking image that misses a couple of tags is
still better than a faithful, mediocre one, so this asks two things of the
user's own ratings (``images.score`` 1 to 5; 0 is unrated):

1. ``adherence`` (no LLM): per rated image, the share of its prompted tags
   the tagger knows that it saw (weighted tags and quality words left out).
   Rank correlation with the rating, and the mean per rating.
2. ``pairs`` (LLM): two rated images from the same checkpoint whose ratings
   differ by at least ``--gap``, shown side by side with no prompt: which is
   the better picture? Each pair is asked in both orders, so a model that
   always says "first" scores 50%. Graded against the ratings; pairs that
   share a prompt are reported apart (only the look differs there).

Usage (repo root, LLM_* set, snapshot at $BENCH_WORK/llm):

    node scripts/uv-backend.mjs run python $PWD/bench/llm/look_eval.py --pairs 80

Writes ``results/look-<stamp>.jsonl`` and ``.summary.json`` (local: they hold
checkpoint names).
"""

from __future__ import annotations

import argparse
import asyncio
import itertools
import json
import random
import sys
import time
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import benv  # noqa: E402

benv.setup()

import numpy as np  # noqa: E402
import sqlalchemy as sa  # noqa: E402

from moire.database import schema as t  # noqa: E402
from moire.database.db import async_conn, ensure_schema  # noqa: E402
from moire.services.llm import client, feedback  # noqa: E402
from moire.services.llm.vocab import grounding  # noqa: E402

SYSTEM = """You compare two anime images made with Stable Diffusion style models. Adult content is expected; judge it like any other image.
Which is the better picture: rendering, style, lighting, colour, composition, detail, overall appeal? Not which has more in it.
Answer first or second, with a short reason (under 20 words)."""
SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["better", "why"],
    "properties": {
        "better": {"enum": ["first", "second"]},
        "why": {"type": "string", "maxLength": 200},
    },
}
HINT = '{"better": "first|second", "why": "..."}'


def stamp() -> str:
    return time.strftime("%Y%m%d-%H%M%S")


def ranks(xs: list[float]) -> np.ndarray:
    a = np.asarray(xs, dtype=float)
    order = a.argsort()
    r = np.empty(len(a))
    r[order] = np.arange(len(a))
    for v in np.unique(a):  # ties share their mean rank
        m = a == v
        r[m] = r[m].mean()
    return r


def spearman(x: list[float], y: list[float]) -> float:
    return float(np.corrcoef(ranks(x), ranks(y))[0, 1])


async def rated() -> list[dict]:
    im = t.images
    async with async_conn() as conn:
        rows = (
            await conn.execute(
                sa.select(
                    im.c._id,
                    im.c.gen_model,
                    im.c.score,
                    im.c.thumb_key,
                    im.c.tags,
                    im.c.ai,
                    im.c.gen,
                ).where(
                    im.c.score >= 1,
                    im.c.gen_model.is_not(None),
                    im.c.has_ai_tags,
                    im.c.has_prompt_tags,
                    im.c.thumb_key.is_not(None),
                )
            )
        ).all()
    return [dict(r._mapping) for r in rows]


async def weighted(ids: list[str]) -> set[tuple[str, str]]:
    gt = t.image_gen_terms
    async with async_conn() as conn:
        return set(
            (
                await conn.execute(
                    sa.select(gt.c.image_id, gt.c.term).where(
                        gt.c.weight != 1, gt.c.image_id.in_(ids)
                    )
                )
            ).all()
        )


async def adherence(images: list[dict]) -> dict:
    g = await grounding()
    taggable = g.tagger | g.characters
    pushed = await weighted([i["_id"] for i in images])
    xs, ys = [], []
    for img in images:
        doc = {
            **img,
            "tags": img["tags"]
            if isinstance(img["tags"], list)
            else json.loads(img["tags"] or "[]"),
        }
        _, matched, missed = feedback._split(doc, g)
        seen = [x for x in matched if x in taggable and (img["_id"], x) not in pushed]
        miss = [x for x in missed if x in taggable and (img["_id"], x) not in pushed]
        if len(seen) + len(miss) < 5:
            continue
        img["adherence"] = len(seen) / (len(seen) + len(miss))
        xs.append(img["adherence"])
        ys.append(img["score"])
    by = defaultdict(list)
    for x, y in zip(xs, ys):
        by[int(y)].append(x)
    return {
        "images": len(xs),
        "spearman": round(spearman(xs, ys), 3) if len(xs) > 2 else None,
        "mean_by_score": {
            s: {"n": len(v), "mean": round(float(np.mean(v)), 3)}
            for s, v in sorted(by.items())
        },
    }


def pairs(
    images: list[dict], n: int, gap: int, rng: random.Random
) -> list[tuple[dict, dict]]:
    by = defaultdict(list)
    for img in images:
        by[img["gen_model"]].append(img)
    same, other = [], []
    for imgs in by.values():
        for a, b in itertools.combinations(imgs, 2):
            if abs(a["score"] - b["score"]) < gap:
                continue
            hi, lo = (a, b) if a["score"] > b["score"] else (b, a)
            pa = (
                (a.get("gen") or {}).get("prompt")
                if isinstance(a.get("gen"), dict)
                else None
            )
            pb = (
                (b.get("gen") or {}).get("prompt")
                if isinstance(b.get("gen"), dict)
                else None
            )
            (same if pa and pa == pb else other).append((hi, lo))
    rng.shuffle(same)
    rng.shuffle(other)
    # Every same-prompt pair, then the rest spread over checkpoints, no
    # image in more than three pairs so one favourite doesn't dominate.
    used: dict[str, int] = defaultdict(int)
    out = []
    for hi, lo in same + other:
        if len(out) >= n:
            break
        if used[hi["_id"]] >= 3 or used[lo["_id"]] >= 3:
            continue
        used[hi["_id"]] += 1
        used[lo["_id"]] += 1
        out.append((hi, lo))
    return out


async def compare(cfg, a: bytes, b: bytes) -> dict:
    return await client.chat_json(
        cfg,
        [
            {"role": "system", "content": SYSTEM},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "FIRST:"},
                    client.image_part(a, "image/webp"),
                    {"type": "text", "text": "SECOND:"},
                    client.image_part(b, "image/webp"),
                ],
            },
        ],
        schema=SCHEMA,
        hint=HINT,
        name="compare",
        max_tokens=300,
    )


def summarize(lines: list[dict], adh: dict) -> dict:
    asked = [ln for ln in lines if ln.get("pick") in ("hi", "lo")]

    def share(xs):
        return round(sum(ln["pick"] == "hi" for ln in xs) / len(xs), 3) if xs else None

    by_pair = defaultdict(list)
    for ln in asked:
        by_pair[ln["pair"]].append(ln["pick"])
    both = [v for v in by_pair.values() if len(v) == 2]
    # Adherence as a judge: does the higher-adherence image of the pair win?
    adh_pairs = [
        ln
        for ln in lines
        if ln["order"] == 0
        and ln.get("adh_hi") is not None
        and ln.get("adh_lo") is not None
        and ln["adh_hi"] != ln["adh_lo"]
    ]
    return {
        "adherence": adh,
        "pairs": len(by_pair),
        "calls": len(lines),
        "errors": sum(1 for ln in lines if ln.get("error")),
        "agree": share(asked),
        "agree_same_prompt": share([ln for ln in asked if ln["same_prompt"]]),
        "agree_gap3plus": share([ln for ln in asked if ln["gap"] >= 3]),
        "said_first": round(sum(ln["said"] == "first" for ln in asked) / len(asked), 3)
        if asked
        else None,
        "consistent": round(sum(v[0] == v[1] for v in both) / len(both), 3)
        if both
        else None,
        "both_orders_right": round(sum(v == ["hi", "hi"] for v in both) / len(both), 3)
        if both
        else None,
        "adherence_picks_higher_rated": round(
            sum(ln["adh_hi"] > ln["adh_lo"] for ln in adh_pairs) / len(adh_pairs), 3
        )
        if adh_pairs
        else None,
        "secs_p50": float(np.percentile([ln["secs"] for ln in lines], 50))
        if lines
        else None,
    }


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pairs", type=int, default=80)
    ap.add_argument("--gap", type=int, default=2)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--no-llm", action="store_true", help="adherence only")
    a = ap.parse_args()
    await ensure_schema()
    rng = random.Random(a.seed)
    images = await rated()
    for img in images:
        if isinstance(img["gen"], str):
            img["gen"] = json.loads(img["gen"] or "{}")
    adh = await adherence(images)
    print(json.dumps(adh, indent=1), flush=True)
    if a.no_llm:
        return
    cfg = client.config()
    if cfg is None:
        raise SystemExit(
            "Set LLM_BASE_URL (and LLM_CA_BUNDLE for a self-signed server)"
        )
    cap = await client.probe(cfg)
    if not cap["vision"]:
        raise SystemExit("The model can't see images: nothing to evaluate")
    plan = [
        (hi, lo)
        for hi, lo in pairs(images, a.pairs, a.gap, rng)
        if benv.copy_thumb(hi["thumb_key"]) and benv.copy_thumb(lo["thumb_key"])
    ]
    path = benv.RESULTS / f"look-{stamp()}.jsonl"
    print(f"{len(plan)} pairs -> {path}", flush=True)
    lines = []
    with path.open("w") as fh:
        for i, (hi, lo) in enumerate(plan):
            hb, lb = (
                (benv.THUMBS / hi["thumb_key"]).read_bytes(),
                (benv.THUMBS / lo["thumb_key"]).read_bytes(),
            )
            first_hi = rng.random() < 0.5
            for order in (0, 1):
                hi_first = first_hi if order == 0 else not first_hi
                line = {
                    "pair": i,
                    "order": order,
                    "ckpt": hi["gen_model"],
                    "gap": int(hi["score"] - lo["score"]),
                    "same_prompt": bool(hi["gen"].get("prompt"))
                    and hi["gen"].get("prompt") == lo["gen"].get("prompt"),
                    "adh_hi": hi.get("adherence"),
                    "adh_lo": lo.get("adherence"),
                    "said": None,
                    "pick": None,
                }
                started = time.time()
                try:
                    out = await compare(cfg, *((hb, lb) if hi_first else (lb, hb)))
                    line["said"] = out.get("better")
                    line["why"] = out.get("why")
                    if line["said"] in ("first", "second"):
                        line["pick"] = (
                            "hi" if (line["said"] == "first") == hi_first else "lo"
                        )
                except Exception as e:  # recorded, not fatal: a run is long
                    line["error"] = str(e)[:300]
                line["secs"] = round(time.time() - started, 1)
                lines.append(line)
                fh.write(json.dumps(line) + "\n")
                fh.flush()
            if (i + 1) % 10 == 0:
                print(f"{i + 1}/{len(plan)}", flush=True)
    summary = summarize(lines, adh)
    summary["model"] = cap["model"]
    path.with_suffix(".summary.json").write_text(json.dumps(summary, indent=1))
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    asyncio.run(main())
