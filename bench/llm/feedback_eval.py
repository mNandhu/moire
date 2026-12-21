"""How far the image-feedback verdicts can be trusted.

The LLM's job in a feedback check (services/llm/feedback.py) is to look at
the image and say, for each prompted tag the tagger didn't see, whether it is
there after all (``tagger_missed``), partly (``partial``) or not (``absent``).
This plants tags whose answer is known and grades the replies.

Ground truth is the tagger at its extremes, from a fresh full-vocabulary run
on the same thumbnail: a tag it scores >= PRESENT is in the image, one it
scores <= ABSENT is not. Per image, 8 planted "missed" tags, shuffled:

- 4 present: confidently seen tags, removed from the TAGGER SAW list.
- 2 sibling decoys: absent tags sharing a suffix with a present one
  (``red_hair`` beside ``blonde_hair``): need a look, not just the prompt.
- 2 plausible decoys: absent tags common in the library's prompts.

Every planted tag is appended to the prompt, as a prompted tag would be, so a
model that just trusts the prompt calls the decoys present.

Ablations on a subset (``--ablate N``):
- ``blind``: the same text with no image. What text alone gets right.
- ``noseen``: the image without the TAGGER SAW list, so sibling decoys can't
  be ruled out by reading it.
And ``--repeat N`` runs the first N images again for run-to-run agreement.

Usage (repo root, LLM_* in the environment, snapshot at $BENCH_WORK/llm):

    node scripts/uv-backend.mjs run python bench/llm/feedback_eval.py --images 100 --ablate 30 --repeat 20

Writes ``results/feedback-<stamp>.jsonl`` (one line per call) and
``results/feedback-<stamp>.summary.json``. Both hold tag names and the
library's checkpoint names: they stay in local-setup/.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import random
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import benv  # noqa: E402

benv.setup()

import numpy as np  # noqa: E402
import sqlalchemy as sa  # noqa: E402

from moire.core.config import settings  # noqa: E402
from moire.database import schema as t  # noqa: E402
from moire.database.db import async_conn, ensure_schema  # noqa: E402
from moire.services import app_settings  # noqa: E402
from moire.services.ai import tagger as wd  # noqa: E402
from moire.services.llm import client, feedback  # noqa: E402
from moire.services.llm.vocab import grounding  # noqa: E402

PRESENT, ABSENT = 0.85, 0.01
SUFFIXES = (
    "_hair",
    "_eyes",
    "_background",
    "_dress",
    "_skirt",
    "_shirt",
    "_footwear",
    "_legwear",
    "_gloves",
    "_headwear",
    "_jacket",
    "_sky",
)
#: Tags that say nothing about a look: counts, framing words and meta tags.
SKIP = {
    "solo",
    "1girl",
    "1boy",
    "2girls",
    "multiple_girls",
    "highres",
    "absurdres",
    "commentary",
    "simple_background",
    "white_background",
}


def stamp() -> str:
    return time.strftime("%Y%m%d-%H%M%S")


async def sample(n: int, rng: random.Random) -> list[dict]:
    """Images with a checkpoint, a prompt and a thumbnail, spread over the
    biggest checkpoints (an equal share each, the rest from the biggest)."""
    im = t.images
    async with async_conn() as conn:
        rows = (
            await conn.execute(
                sa.select(im.c._id, im.c.gen_model, im.c.thumb_key, im.c.gen).where(
                    im.c.gen_model.is_not(None),
                    im.c.has_prompt_tags,
                    im.c.thumb_key.is_not(None),
                    ~im.c.quarantined,
                )
            )
        ).all()
    by = defaultdict(list)
    for r in rows:
        by[r.gen_model].append(r)
    top = sorted(by, key=lambda k: -len(by[k]))[:6]
    share = n // len(top)
    picked = []
    for k in top:
        rng.shuffle(by[k])
        picked += by[k][:share]
    rest = [r for r in by[top[0]][share:]]
    picked += rest[: n - len(picked)]
    out = []
    for r in picked:
        gen = r.gen if isinstance(r.gen, dict) else json.loads(r.gen or "{}")
        if benv.copy_thumb(r.thumb_key):
            out.append(
                {
                    "id": r._id,
                    "ckpt": r.gen_model,
                    "thumb": r.thumb_key,
                    "prompt": gen.get("prompt") or "",
                    "negative": gen.get("negative") or "",
                }
            )
    return out


async def common_tags(vocab: set[str], limit: int = 400) -> list[str]:
    it = t.image_tags
    async with async_conn() as conn:
        rows = (
            await conn.execute(
                sa.select(it.c.base, sa.func.count())
                .where(it.c.tag.like("prompt:%"))
                .group_by(it.c.base)
                .order_by(sa.func.count().desc())
                .limit(3000)
            )
        ).all()
    return [b for b, _ in rows if b in vocab and b not in SKIP][:limit]


def plant(probs: dict[str, float], common: list[str], boiler, rng: random.Random):
    present = [
        x for x, p in probs.items() if p >= PRESENT and x not in SKIP and not boiler(x)
    ]
    if len(present) < 4:
        return None
    rng.shuffle(present)
    pres = present[:4]
    sib = []
    for x in present:
        for suf in SUFFIXES:
            if x.endswith(suf):
                alts = [
                    y
                    for y, p in probs.items()
                    if y.endswith(suf) and p <= ABSENT and y not in sib
                ]
                if alts:
                    sib.append(rng.choice(sorted(alts)))
                break
        if len(sib) == 2:
            break
    plaus = [y for y in common if probs.get(y, 1) <= ABSENT and y not in sib]
    rng.shuffle(plaus)
    decoys = [(y, "sibling") for y in sib] + [
        (y, "plausible") for y in plaus[: 4 - len(sib)]
    ]
    planted = [(x, "present", "present") for x in pres] + [
        (y, "absent", kind) for y, kind in decoys
    ]
    rng.shuffle(planted)
    return planted


async def blind(cfg, text: str) -> dict:
    return await client.chat_json(
        cfg,
        [
            {"role": "system", "content": feedback.SYSTEM},
            {"role": "user", "content": text},
        ],
        schema=feedback.SCHEMA,
        hint=feedback.HINT,
        name="feedback",
    )


def grade(planted, out) -> list[dict]:
    got = {
        m.get("tag"): m.get("verdict")
        for m in out.get("missed", [])
        if isinstance(m, dict)
    }
    return [
        {"tag": x, "truth": truth, "kind": kind, "verdict": got.get(x)}
        for x, truth, kind in planted
    ]


def summarize(lines: list[dict]) -> dict:
    out = {}
    for cond in sorted({ln["condition"] for ln in lines}):
        rows = [g for ln in lines if ln["condition"] == cond for g in ln["graded"]]
        conf = Counter((g["truth"], g["kind"], g["verdict"]) for g in rows)
        pres = [g for g in rows if g["truth"] == "present"]
        absn = [g for g in rows if g["truth"] == "absent"]

        def share(xs, ok):
            xs = [g for g in xs if g["verdict"] is not None]
            return round(sum(ok(g) for g in xs) / len(xs), 3) if xs else None

        secs = [ln["secs"] for ln in lines if ln["condition"] == cond]
        out[cond] = {
            "images": sum(1 for ln in lines if ln["condition"] == cond),
            "verdicts": len(rows),
            "unanswered": round(
                sum(g["verdict"] is None for g in rows) / max(1, len(rows)), 3
            ),
            # Present tags called there (tagger_missed) or partly there.
            "recall_present": share(
                pres, lambda g: g["verdict"] in ("tagger_missed", "partial")
            ),
            "recall_present_strict": share(
                pres, lambda g: g["verdict"] == "tagger_missed"
            ),
            # Absent tags called there or partly there: the costly error.
            "false_present": share(
                absn, lambda g: g["verdict"] in ("tagger_missed", "partial")
            ),
            "false_present_sibling": share(
                [g for g in absn if g["kind"] == "sibling"],
                lambda g: g["verdict"] in ("tagger_missed", "partial"),
            ),
            "false_present_plausible": share(
                [g for g in absn if g["kind"] == "plausible"],
                lambda g: g["verdict"] in ("tagger_missed", "partial"),
            ),
            "accuracy": share(
                rows, lambda g: (g["verdict"] == "absent") == (g["truth"] == "absent")
            ),
            "confusion": {
                f"{a}/{b}/{c}": v for (a, b, c), v in sorted(conf.items(), key=str)
            },
            "secs_p50": float(np.percentile(secs, 50)) if secs else None,
            "secs_p95": float(np.percentile(secs, 95)) if secs else None,
            "errors": sum(
                1 for ln in lines if ln["condition"] == cond and ln.get("error")
            ),
        }
        if cond == "app":
            fixes = [
                f
                for ln in lines
                if ln["condition"] == cond
                for f in ln.get("fixes", [])
            ]
            out[cond]["fixes"] = len(fixes)
            out[cond]["fixes_grounded"] = (
                round(sum(f != "unknown" for f in fixes) / len(fixes), 3)
                if fixes
                else None
            )
            by = defaultdict(list)
            for ln in lines:
                if ln["condition"] == cond:
                    by[ln["ckpt"]] += ln["graded"]
            out[cond]["accuracy_by_checkpoint"] = {
                f"ckpt{i + 1}": share(
                    v, lambda g: (g["verdict"] == "absent") == (g["truth"] == "absent")
                )
                for i, (_, v) in enumerate(
                    sorted(by.items(), key=lambda kv: -len(kv[1]))
                )
            }
    first = {
        ln["id"]: {g["tag"]: g["verdict"] for g in ln["graded"]}
        for ln in lines
        if ln["condition"] == "app"
    }
    again = [ln for ln in lines if ln["condition"] == "repeat"]
    if again:
        same = [
            first[ln["id"]].get(g["tag"]) == g["verdict"]
            for ln in again
            for g in ln["graded"]
        ]
        out["repeat_agreement"] = round(sum(same) / len(same), 3)
    return out


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", type=int, default=100)
    ap.add_argument("--ablate", type=int, default=30)
    ap.add_argument("--repeat", type=int, default=20)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument(
        "--limit",
        type=int,
        help="grade only the first N planned images (same plan for the same seed)",
    )
    ap.add_argument(
        "--system", help="a file whose text replaces feedback.SYSTEM: to try a wording"
    )
    ap.add_argument("--summarize", help="re-summarize an existing jsonl")
    a = ap.parse_args()
    if a.summarize:
        lines = [json.loads(x) for x in open(a.summarize)]
        print(json.dumps(summarize(lines), indent=1))
        return
    if a.system:
        feedback.SYSTEM = Path(a.system).read_text()
    await ensure_schema()
    cfg = client.config()
    if cfg is None:
        raise SystemExit(
            "Set LLM_BASE_URL (and LLM_CA_BUNDLE for a self-signed server)"
        )
    cap = await client.probe(cfg)
    if not cap["vision"]:
        raise SystemExit("The model can't see images: nothing to evaluate")
    rng = random.Random(a.seed)
    ai = await app_settings.read("ai") or {}
    repo, _ = wd.resolved_model_target(ai)
    tg = wd.WDTagger()
    await tg.load(repo, cache_dir=str(settings.model_cache_dir_path))
    g = await grounding()
    vocab = set(g.tagger)
    common = await common_tags(vocab)
    images = await sample(a.images, rng)
    path = benv.RESULTS / f"feedback-{stamp()}.jsonl"
    print(f"{len(images)} images -> {path}", flush=True)
    lines = []
    allp = wd.TagParams(general_thresh=0.0, max_general=0, character_thresh=1.0)
    with path.open("w") as fh:

        async def call(img, cond, planted, probs):
            seen = [
                (x, p)
                for x, p in sorted(probs.items(), key=lambda kv: -kv[1])
                if p >= 0.35
                and x not in {pt[0] for pt in planted if pt[1] == "present"}
                and not g.boilerplate(x)
            ]
            names = [pt[0] for pt in planted]
            prompt = img["prompt"].rstrip(", \n") + ", " + ", ".join(names)
            text = feedback.prompt_text(
                prompt, img["negative"], [] if cond == "noseen" else seen, names
            )
            if cond == "noseen":
                text = text.replace("TAGGER SAW: \n\n", "")
            started = time.time()
            line = {
                "id": img["id"],
                "ckpt": img["ckpt"],
                "condition": cond,
                "model": cap["model"],
            }
            try:
                if cond == "blind":
                    out = await blind(cfg, text)
                else:
                    out = await feedback.judge(
                        cfg,
                        (benv.THUMBS / img["thumb"]).read_bytes(),
                        "image/webp",
                        text,
                    )
            except Exception as e:  # recorded, not fatal: a run is long
                out, line["error"] = {}, str(e)[:300]
            line["secs"] = round(time.time() - started, 1)
            line["graded"] = grade(planted, out)
            line["fixes"] = [
                g.status(f["tag"])["status"]
                for f in out.get("fixes", [])
                if isinstance(f, dict) and f.get("tag")
            ]
            fh.write(json.dumps(line) + "\n")
            fh.flush()
            lines.append(line)

        plan = []
        for img in images:
            from PIL import Image

            res = tg.predict(
                image=Image.open(benv.THUMBS / img["thumb"]).convert("RGB"), params=allp
            )
            probs = dict(res["general_tags"])
            planted = plant(probs, common, g.boilerplate, rng)
            if planted:
                plan.append((img, planted, probs))
        for i, (img, planted, probs) in enumerate(plan[: a.limit]):
            await call(img, "app", planted, probs)
            if i < a.ablate:
                await call(img, "blind", planted, probs)
                await call(img, "noseen", planted, probs)
            if i < a.repeat:
                await call(img, "repeat", planted, probs)
            if (i + 1) % 10 == 0:
                print(f"{i + 1}/{len(plan)}", flush=True)
    summary = summarize(lines)
    summary["setup"] = {
        "images": len(plan),
        "present_at": PRESENT,
        "absent_at": ABSENT,
        "seed": a.seed,
        "model": cap["model"],
    }
    Path(str(path).replace(".jsonl", ".summary.json")).write_text(
        json.dumps(summary, indent=1)
    )
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    asyncio.run(main())
