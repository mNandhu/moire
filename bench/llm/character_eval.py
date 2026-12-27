"""Whether a feedback check can tell a prompted character from another.

Per library image whose character is known and has a look
(``recipes.looks_of``), the character is asked about as a tag the tagger
missed, three ways:

- ``right``: as it is. Should be there.
- ``wrong``: another character's name in the prompt instead, one with
  another hair colour, and no word of any look. Should be absent (or partial).
- ``changed``: a usual look with another hair colour than the prompt asks
  for: an intended change. Should be there.

Each by the request without and with ``feedback.characters_text``
(``changed`` only with), and ``right`` twice without it, for how much the
other verdicts move by chance. Only ``right`` asks about the other missed tags.

Usage (repo root, LLM_* in the environment, snapshot at $BENCH_WORK/llm):

    node scripts/uv-backend.mjs run python bench/llm/character_eval.py --images 24

Writes ``results/character-<stamp>.jsonl``: it holds the library's tags and
stays in local-setup/.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import random
import re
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
from moire.services.characters import attire, look as character_look, pages  # noqa: E402
from moire.services.generate import recipes  # noqa: E402
from moire.services.llm import client, feedback  # noqa: E402
from moire.services.llm.vocab import grounding  # noqa: E402
from moire.services.metadata.prompt_parse import prompt_pieces  # noqa: E402
from moire.services.tags.names import canonical_name  # noqa: E402


def hair(look) -> str | None:
    return next(
        (x for x in look if x.endswith("_hair") and character_look.colour_of(x)), None
    )


def swapped(prompt: str, out: set[str], new: list[str]) -> str:
    """``prompt`` without the tags ``out``, with ``new`` in front."""
    kept = [
        p.strip()
        for p in re.split(r"[,\n]", prompt)
        if p.strip() and not {canonical_name(n) for n, _k, _w in prompt_pieces(p)} & out
    ]
    return ", ".join([*new, *kept])


async def sample(n: int, per: int, rng: random.Random):
    """Images of one known character with a look, ``per`` of each at most."""
    found, key_of, _ = await pages.grouped()
    im, it = t.images, t.image_tags
    async with async_conn() as conn:
        rows = (
            await conn.execute(
                sa.select(it.c.image_id, it.c.base).where(
                    it.c.tag.like("prompt:%"), it.c.base.in_(list(key_of))
                )
            )
        ).all()
    by_image = defaultdict(set)
    for i, base in rows:
        by_image[i].add(base)
    looks = await recipes.looks_of(sorted({b for _, b in rows}))
    looks = {k: v for k, v in looks.items() if hair(v) and len(v) >= 3}
    by_char = defaultdict(list)
    for i, bases in by_image.items():
        if len(bases) == 1 and (c := next(iter(bases))) in looks:
            by_char[c].append(i)
    picked = []
    for c in sorted(by_char):
        rng.shuffle(by_char[c])
        picked += [(i, c) for i in by_char[c][:per]]
    rng.shuffle(picked)
    out = []
    for i, c in picked:
        async with async_conn() as conn:
            r = (await conn.execute(sa.select(im).where(im.c._id == i))).first()
        d = dict(r._mapping)
        seen = {x for x, _ in feedback._split(d, await grounding())[0]}
        # The picture really has their hair, and one person in it.
        if hair(looks[c]) not in seen or not seen & {"1girl", "1boy"}:
            continue
        if d["thumb_key"] and benv.copy_thumb(d["thumb_key"]):
            out.append((d, c))
        if len(out) == n:
            break
    return out, looks, key_of


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", type=int, default=24)
    ap.add_argument("--per", type=int, default=3)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--jobs", type=int, default=8)
    a = ap.parse_args()
    await ensure_schema()
    rng = random.Random(a.seed)
    images, looks, key_of = await sample(a.images, a.per, rng)
    g = await grounding()
    cfg = client.config()
    print(len(images), "images,", len({c for _, c in images}), "characters")
    calls = []
    for d, c in images:
        gen = d["gen"] or {}
        prompt, negative = gen.get("prompt") or "", gen.get("negative") or ""
        seen, _, missed = feedback._split(d, g)
        seen = [(x, p) for x, p in seen if x not in key_of and not g.boilerplate(x)]
        rest = [x for x in missed if x not in key_of]
        mine = hair(looks[c])
        other = rng.choice(
            sorted(
                k
                for k, v in looks.items()
                if key_of[k] != key_of[c]
                and character_look.colour_of(hair(v)) != character_look.colour_of(mine)
            )
        )
        identity = {
            canonical_name(n)
            for n, _k, _w in prompt_pieces(prompt)
            if attire.is_identity(canonical_name(n))
        }
        turned = [hair(looks[other]) if x == mine else x for x in looks[c]]
        asks = mine if mine in identity else None
        cases = {
            "right": (c, prompt, looks[c]),
            "wrong": (
                other,
                swapped(prompt, identity | {c}, [other]),
                looks[other],
            ),
            "changed": (c, prompt if asks else f"{prompt}, {mine}", turned),
        }
        for case, (who, text, look) in cases.items():
            asked = [who, *rest] if case == "right" else [who]
            base = feedback.prompt_text(text, negative, seen, asked)
            keep = feedback.expected(look, text, negative)
            arms = {"right": ("old", "new", "old2"), "changed": ("new",)}
            for arm in arms.get(case, ("old", "new")):
                extra = feedback.characters_text({who: keep}) if arm == "new" else ""
                calls.append((d, case, arm, who, asked, base + extra, keep))
    gate = asyncio.Semaphore(a.jobs)
    path = benv.RESULTS / f"character-{time.strftime('%Y%m%d-%H%M%S')}.jsonl"

    async def one(call):
        d, case, arm, who, missed, text, keep = call
        async with gate:
            try:
                raw = await feedback.judge(
                    cfg, (benv.THUMBS / d["thumb_key"]).read_bytes(), "image/webp", text
                )
            except Exception as e:  # noqa: BLE001
                return {"image": d["_id"], "case": case, "arm": arm, "error": str(e)}
        got = {m["tag"]: m for m in feedback.shaped(raw, missed)["missed"]}
        m = got.pop(who, {})
        return {
            "image": d["_id"], "case": case, "arm": arm, "who": who, "look": keep,
            "verdict": m.get("verdict"), "note": m.get("note"),
            "rest": {k: v["verdict"] for k, v in got.items()},
        }  # fmt: skip

    started = time.time()
    rows = await asyncio.gather(*map(one, calls))
    path.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
    print(f"{len(rows)} calls in {time.time() - started:.0f} s, {path}")
    print("errors", sum("error" in r for r in rows))
    for case in ("right", "wrong", "changed"):
        for arm in ("old", "new"):
            said = Counter(
                r.get("verdict") for r in rows if (r["case"], r["arm"]) == (case, arm)
            )
            print(f"{case:8} {arm}: {dict(said)}")
    at = {
        (r["image"], r["arm"]): r.get("rest", {}) for r in rows if r["case"] == "right"
    }
    for arm in ("old2", "new"):
        pairs = [
            (v, at[i, arm].get(x))
            for (i, k), rest in at.items()
            if k == "old"
            for x, v in rest.items()
        ]
        same = sum(x == y for x, y in pairs)
        print(f"other verdicts as before, {arm}: {same}/{len(pairs)}")


asyncio.run(main())
