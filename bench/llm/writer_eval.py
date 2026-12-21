"""Does the prompt writer use what Moiré learned about the target checkpoint?

A/B on services/llm/writer.py ``write``: the same requests with and without
the checkpoint (so with and without its strengths note in the system
prompt), several runs each. Per written prompt:

- ``render``: mean learned rate (``Strengths.rate``) over the terms the
  checkpoint has data for: how likely the tagger is to find them drawn.
- ``reliable`` / ``dropped``: share of terms on the profile's lists.
- ``grounded``: share of terms Moiré knows (not ``unknown``).
- ``kept``: share of the request's must-have concepts present (any of a
  few tags each), so a shift toward safe tags doesn't cost the request.
- ``terms``: how many.

Usage (repo root, LLM_* set, snapshot at $BENCH_WORK/llm):

    node scripts/uv-backend.mjs run python bench/llm/writer_eval.py --checkpoints 2 --runs 3

Writes ``results/writer-<stamp>.jsonl`` and ``.summary.json`` (local).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import benv  # noqa: E402

benv.setup()

from moire.database.db import ensure_schema  # noqa: E402
from moire.services.llm import client, strengths, writer  # noqa: E402

#: (request, must-have concepts: each a set of tags any one of which counts)
REQUESTS: list[tuple[str, list[set[str]]]] = [
    (
        "a girl reading in a sunny library",
        [{"book", "reading", "holding_book", "open_book"}, {"library", "bookshelf"}],
    ),
    (
        "a knight resting by a campfire at night",
        [{"armor", "knight"}, {"campfire", "fire"}, {"night", "night_sky"}],
    ),
    (
        "a girl in a hat at a summer festival",
        [{"hat", "straw_hat", "sun_hat"}, {"summer_festival", "festival", "yukata"}],
    ),
    (
        "a boy in a dress shirt and tie on a rooftop at sunset",
        [
            {"dress_shirt", "collared_shirt", "shirt"},
            {"necktie"},
            {"rooftop"},
            {"sunset"},
        ],
    ),
    (
        "a girl with a belt and boots walking through a desert town",
        [{"belt"}, {"boots"}, {"desert", "sand"}],
    ),
    (
        "a smiling girl in a winter coat in the snow",
        [{"coat", "winter_coat"}, {"snow", "snowing"}, {"smile"}],
    ),
    (
        "a girl sitting at a cafe table with coffee",
        [{"sitting"}, {"cafe"}, {"coffee", "cup", "coffee_mug"}],
    ),
    (
        "a dramatic low-angle shot of a swordswoman",
        [{"from_below"}, {"sword", "katana", "holding_sword"}],
    ),
    (
        "a girl in a long sleeved sweater by a rainy window",
        [{"sweater"}, {"rain"}, {"window"}],
    ),
    (
        "a girl with earrings and a necklace at a night party",
        [{"earrings"}, {"necklace", "jewelry"}, {"night"}],
    ),
]


def score(
    result: dict, s: strengths.Strengths, ckpt: str, must: list[set[str]]
) -> dict:
    v = result["variants"][0]
    terms = [t for t in v["terms"]]
    tags = set()
    for t in terms:
        tags.update(t["tag"].split(", "))
    prof = s.profile(ckpt, limit=1000)
    reliable = {r["tag"] for r in prof["reliable"]}
    dropped = {r["tag"] for r in prof["dropped"]}
    rates = [r["rate"] for x in tags if (r := s.rate(ckpt, x))]
    n = max(1, len(tags))
    return {
        "terms": len(terms),
        "grounded": round(
            sum(t["status"] != "unknown" for t in terms) / max(1, len(terms)), 3
        ),
        "render": round(statistics.mean(rates), 3) if rates else None,
        "with_data": len(rates),
        "reliable": round(len(tags & reliable) / n, 3),
        "dropped": round(len(tags & dropped) / n, 3),
        "dropped_tags": sorted(tags & dropped),
        "kept": round(sum(bool(tags & m) for m in must) / len(must), 3),
    }


def summarize(lines: list[dict]) -> dict:
    out = {}
    for ck in sorted({ln["ckpt"] for ln in lines}):
        for arm in ("off", "on"):
            rows = [
                ln["score"]
                for ln in lines
                if ln["ckpt"] == ck and ln["arm"] == arm and "score" in ln
            ]
            if not rows:
                continue
            agg = {}
            for k in ("terms", "grounded", "render", "reliable", "dropped", "kept"):
                xs = [r[k] for r in rows if r[k] is not None]
                if xs:
                    agg[k] = {
                        "mean": round(statistics.mean(xs), 3),
                        "sd": round(statistics.pstdev(xs), 3),
                    }
            # Spread of the per-run means: how much one run's average varies.
            runs = sorted({ln["run"] for ln in lines})
            per_run = [
                statistics.mean(
                    [
                        ln["score"]["render"]
                        for ln in lines
                        if ln["ckpt"] == ck
                        and ln["arm"] == arm
                        and ln["run"] == r
                        and ln.get("score", {}).get("render") is not None
                    ]
                    or [0]
                )
                for r in runs
            ]
            agg["render_by_run"] = [round(x, 3) for x in per_run]
            agg["prompts"] = len(rows)
            agg["errors"] = sum(
                1
                for ln in lines
                if ln["ckpt"] == ck and ln["arm"] == arm and "error" in ln
            )
            out[f"{ck}/{arm}"] = agg
    return out


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument(
        "--checkpoints",
        type=int,
        default=2,
        help="the N biggest checkpoints with a profile",
    )
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--requests", type=int, default=len(REQUESTS))
    ap.add_argument("--summarize")
    a = ap.parse_args()
    if a.summarize:
        print(
            json.dumps(summarize([json.loads(x) for x in open(a.summarize)]), indent=1)
        )
        return
    await ensure_schema()
    if client.config() is None:
        raise SystemExit(
            "Set LLM_BASE_URL (and LLM_CA_BUNDLE for a self-signed server)"
        )
    s = await strengths.strengths()
    ckpts = [
        k
        for k in sorted(s.images, key=lambda k: -s.images[k])
        if s.profile(k)["dropped"]
    ][: a.checkpoints]
    path = benv.RESULTS / f"writer-{time.strftime('%Y%m%d-%H%M%S')}.jsonl"
    print(f"{ckpts} -> {path}", flush=True)
    lines = []
    with path.open("w") as fh:
        for run in range(a.runs):
            for ck in ckpts:
                for i, (req, must) in enumerate(REQUESTS[: a.requests]):
                    for arm in ("off", "on"):
                        line = {"ckpt": ck, "arm": arm, "run": run, "request": i}
                        started = time.time()
                        try:
                            got = await writer.write(
                                req, checkpoint=ck if arm == "on" else None
                            )
                            line["score"] = score(got, s, ck, must)
                            line["prompt"] = [
                                t["tag"] for t in got["variants"][0]["terms"]
                            ]
                        except Exception as e:  # recorded, not fatal
                            line["error"] = str(e)[:300]
                        line["secs"] = round(time.time() - started, 1)
                        fh.write(json.dumps(line) + "\n")
                        fh.flush()
                        lines.append(line)
            print(f"run {run + 1}/{a.runs}", flush=True)
    summary = summarize(lines)
    Path(str(path).replace(".jsonl", ".summary.json")).write_text(
        json.dumps(summary, indent=1)
    )
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    asyncio.run(main())
