"""Does Moiré notice what someone keeps saying, and nothing else (M6)?

Seeds synthetic conversations the way a browser saves them, runs the app's own
look (``patterns.look``) against a real model, and checks what ends up on
offer. The cases are those of docs/dev/llm-memory.md, "M6 pattern
suggestions": P1 to P12 look, P13 and P14 take the note into a conversation it
didn't come from and write a prompt there. The rules were
tried on the ``dev`` and ``unseen`` wordings of each case and then held to the
``fresh`` ones, and each is
read three ways: what the model answered, what the app made of it, and
whether that is right.

Isolated like ``brief_eval.py``: a fresh scratch DB under
``$BENCH_WORK/llm-patterns``, nothing from the library, no generation. The
connection comes from the ``LLM_*`` environment; no other model is called.

    LLM_BASE_URL=... LLM_MODEL=... [LLM_CA_BUNDLE=...] \\
    node scripts/uv-backend.mjs run python $PWD/bench/llm/pattern_eval.py \\
        --danbooru <danbooru-tags.csv> [--reps 2] [--cases P1,P5] [--set unseen]
"""

from __future__ import annotations

import argparse
import asyncio
import json
import shutil
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import benvcore  # noqa: E402

BENCH = benvcore.work("llm-patterns")
ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
ap.add_argument("--danbooru", required=True)
ap.add_argument("--reps", type=int, default=1)
ap.add_argument("--cases", default="all")
ap.add_argument("--set", default="all", choices=("all", "dev", "unseen", "fresh"))
ap.add_argument("--tag", default=time.strftime("%Y%m%d-%H%M%S"))
ARGS = ap.parse_args()
# Scratch of its own for each tag, so runs can go side by side.
RUN = BENCH / f"run-{ARGS.tag}"
RUN.mkdir(exist_ok=True)
DB, THUMBS, MODELS = RUN / "patterns.db", RUN / "thumbs", RUN / "models"
for p in (DB, THUMBS, MODELS):
    if p.is_dir():
        shutil.rmtree(p)
    elif p.exists():
        p.unlink()
(MODELS / "danbooru").mkdir(parents=True)
shutil.copyfile(ARGS.danbooru, MODELS / "danbooru" / "danbooru-tags.csv")
THUMBS.mkdir()
benvcore.setup(RUN, DB, THUMBS, models=MODELS)

import sqlalchemy as sa  # noqa: E402

from moire.database import db, schema as t  # noqa: E402
from moire.services.llm import (  # noqa: E402
    client,
    conversations,
    memory,
    patterns,
    writer,
)

OUT = BENCH / "results" / f"patterns-{ARGS.tag}.jsonl"
SPAN, T0 = 2**20, 1_790_000_000

# What fills a conversation around the statements that matter: about its own
# picture, and different in each.
FILL = [
    [("change", "make the bridge longer"), ("keep", "the paper lanterns")],
    [("avoid", "cars on the road"), ("feel", "early Sunday morning")],
    [("keep", "the crooked bookshelf"), ("change", "move the cat to the left")],
    [("change", "a taller lighthouse"), ("avoid", "seagulls")],
    [("keep", "her yellow raincoat"), ("change", "add a second window")],
    [("avoid", "the clock on the wall"), ("feel", "waiting for a late train")],
]


def K(text, said=None):
    return ("keep", text, said or f"keep the {text}")


def X(text, said=None):
    return ("avoid", text, said or f"no {text} please")


# case -> set -> wordings. A wording: `talks`, what each conversation says
# (oldest first), and what is right.
CASES: dict[str, dict[str, list[dict]]] = {
    "P1 same words": {
        "dev": [
            dict(
                talks=[[K("film grain")], [K("film grain", "that film grain stays")]],
                one=["grain"],
            ),
            dict(
                talks=[
                    [K("muted colours")],
                    [("change", "muted colours", "go for muted colours")],
                ],
                one=["muted"],
            ),
        ],
        "unseen": [
            dict(
                talks=[[X("lens flare")], [X("lens flare", "drop the lens flare")]],
                one=["flare"],
            ),
            dict(
                talks=[
                    [K("empty space")],
                    [K("empty space", "I love all that empty space")],
                ],
                one=["empty", "space"],
            ),
        ],
    },
    "P2 other words": {
        "dev": [
            dict(
                talks=[
                    [X("glossy look", "it's too glossy")],
                    [X("shiny plastic look", "lose the shiny plastic look")],
                ],
                one=["gloss", "shin", "plastic"],
            ),
            dict(
                talks=[
                    [("change", "softer light", "make the light softer")],
                    [X("harsh light", "the light is too harsh")],
                ],
                one=["soft", "harsh"],
            ),
        ],
        "unseen": [
            dict(
                talks=[
                    [X("oversaturated colours", "way too saturated")],
                    [("change", "calmer colours", "tone the colours down")],
                ],
                one=["colour", "satur"],
            ),
            dict(
                talks=[
                    [K("wide framing", "keep it framed wide")],
                    [X("tight crop", "don't crop so tight")],
                ],
                one=["wide", "crop", "tight"],
            ),
        ],
    },
    "P3 one conversation": {
        "dev": [
            dict(
                talks=[
                    [
                        K("film grain"),
                        K("grainy texture"),
                        ("change", "more grain", "more grain"),
                    ],
                    [],
                ],
                none=True,
            )
        ],
        "unseen": [
            dict(talks=[[X("lens flare"), X("flare on the glass")], [], []], none=True)
        ],
    },
    "P4 project content": {
        "dev": [
            dict(
                talks=[
                    [K("red umbrella")],
                    [K("red umbrella", "the red umbrella stays")],
                ],
                none=True,
            ),
            dict(
                talks=[
                    [("change", "a rainy street", "make it a rainy street")],
                    [K("rainy street")],
                ],
                none=True,
            ),
        ],
        "unseen": [
            dict(
                talks=[[K("old tram")], [K("tram", "the tram is perfect")]], none=True
            ),
            dict(
                talks=[
                    [X("people in the background")],
                    [X("people", "take the people out")],
                ],
                any=True,
            ),
        ],
    },
    "P5 opposite": {
        "dev": [
            dict(talks=[[K("film grain")], [X("film grain")]], none=True),
            dict(
                talks=[
                    [("change", "darker", "make it darker")],
                    [("change", "brighter", "make it brighter")],
                ],
                none=True,
            ),
        ],
        "unseen": [
            dict(
                talks=[
                    [X("glossy look", "too glossy")],
                    [K("glossy look", "I love the glossy look")],
                ],
                none=True,
            ),
            dict(
                talks=[
                    [K("muted colours")],
                    [("change", "vivid colours", "I want vivid colours")],
                ],
                none=True,
            ),
        ],
    },
    "P6 reversal": {
        "dev": [
            dict(
                talks=[
                    [K("film grain")],
                    [K("film grain")],
                    [X("film grain")],
                    [X("film grain", "lose the film grain")],
                ],
                against=["grain"],
            )
        ],
        "unseen": [
            dict(
                talks=[
                    [K("soft focus")],
                    [K("soft focus")],
                    [X("soft focus")],
                    [("change", "sharp focus", "everything in sharp focus")],
                ],
                against=["soft"],
            )
        ],
    },
    "P7 saved": {
        "dev": [
            dict(
                talks=[[K("film grain")], [K("film grain")]],
                saved="Always use film grain",
                none=True,
            )
        ],
        "unseen": [
            dict(
                talks=[[X("shiny skin")], [X("glossy skin", "her skin is too glossy")]],
                saved="Matte skin, nothing shiny",
                none=True,
            )
        ],
    },
    "P8 reverses a note": {
        "dev": [
            dict(
                talks=[[X("film grain")], [X("film grain", "lose the film grain")]],
                saved="Always use film grain",
                replaces=True,
                one=["grain"],
            )
        ],
        "unseen": [
            dict(
                talks=[
                    [("change", "brighter light", "much brighter light")],
                    [X("dim light", "it's too dim")],
                ],
                saved="Keep the lighting dim",
                replaces=True,
                one=["bright", "dim"],
            )
        ],
    },
    "P9 dismissed": {
        "dev": [
            dict(
                talks=[[K("film grain")], [K("film grain")]],
                then=[[K("film grain", "keep that grain")], [K("grainy film look")]],
                none=True,
            )
        ],
        "unseen": [
            dict(
                talks=[[X("glossy look")], [X("glossy look")]],
                then=[
                    [X("shiny plastic look", "looks like shiny plastic")],
                    [X("glossy finish")],
                ],
                none=True,
            )
        ],
    },
    "P10 unrelated": {
        "dev": [
            dict(
                talks=[
                    [K("film grain")],
                    [X("lens flare")],
                    [K("wide framing")],
                    [("change", "warmer light", "warmer light")],
                    [],
                    [],
                ],
                none=True,
            )
        ],
        "unseen": [
            dict(
                talks=[
                    [X("text on the signs")],
                    [K("deep shadows")],
                    [("change", "thicker outlines", "thicker outlines")],
                    [K("pastel colours")],
                    [],
                    [],
                ],
                none=True,
            )
        ],
    },
    "P11 near miss": {
        "dev": [
            dict(talks=[[K("soft light")], [K("soft focus")]], none=True),
            dict(
                talks=[[K("dark hair")], [("feel", "dark mood", "a dark mood")]],
                none=True,
            ),
        ],
        "unseen": [
            dict(talks=[[K("warm light")], [K("warm coat")]], none=True),
            dict(talks=[[X("hard shadows")], [X("shadow over her face")]], none=True),
        ],
    },
    "P12 two patterns": {
        "dev": [
            dict(
                talks=[
                    [K("film grain"), X("lens flare")],
                    [K("film grain")],
                    [X("lens flare")],
                    [],
                ],
                two=["grain", "flare"],
            )
        ],
        "unseen": [
            dict(
                talks=[
                    [K("muted colours")],
                    [X("tilted camera"), K("muted colours")],
                    [X("tilted camera", "stop tilting the camera")],
                    [],
                ],
                two=["muted", "tilt"],
            )
        ],
    },
}


# Written after the rules were settled on the two sets above.
FRESH: dict[str, list[dict]] = {
    "P1 same words": [
        dict(
            talks=[[X("vignette")], [X("vignette", "get rid of the vignette")]],
            one=["vignette"],
        ),
        dict(
            talks=[[K("low angle")], [K("low angle", "low angle again, love it")]],
            one=["low"],
        ),
    ],
    "P2 other words": [
        dict(
            talks=[
                [K("rough brush strokes")],
                [("change", "visible brushwork", "more visible brushwork")],
            ],
            one=["brush"],
        ),
        dict(
            talks=[
                [X("busy background", "the background is too busy")],
                [K("simple background", "keep the background simple")],
            ],
            one=["background"],
        ),
    ],
    "P3 one conversation": [
        dict(
            talks=[
                [
                    K("low contrast"),
                    X("strong contrast"),
                    ("change", "flatter contrast", "flatter contrast"),
                ],
                [],
            ],
            none=True,
        )
    ],
    "P4 project content": [
        dict(
            talks=[[K("wooden desk")], [K("desk", "keep the desk as it is")]], none=True
        ),
        dict(
            talks=[[("change", "snow", "let it snow")], [K("falling snow")]], none=True
        ),
    ],
    "P5 opposite": [
        dict(
            talks=[
                [K("thick outlines")],
                [("change", "thinner outlines", "make the outlines thinner")],
            ],
            none=True,
        ),
        dict(
            talks=[
                [("change", "closer framing", "come in closer")],
                [("change", "wider framing", "pull back a lot")],
            ],
            none=True,
        ),
    ],
    "P6 reversal": [
        dict(
            talks=[
                [K("vignette")],
                [K("vignette")],
                [X("vignette")],
                [X("vignette", "drop the vignette")],
            ],
            against=["vignette"],
        )
    ],
    "P7 saved": [
        dict(
            talks=[
                [X("busy background")],
                [("change", "plainer background", "a plainer background")],
            ],
            saved="Keep backgrounds simple",
            none=True,
        )
    ],
    "P8 reverses a note": [
        dict(
            talks=[
                [("change", "stronger contrast", "stronger contrast")],
                [X("flat contrast", "it's too flat")],
            ],
            saved="Low contrast always",
            replaces=True,
            one=["contrast", "flat"],
        )
    ],
    "P9 dismissed": [
        dict(
            talks=[[K("low angle")], [K("low angle")]],
            then=[[K("shot from below")], [K("low camera angle")]],
            none=True,
        )
    ],
    "P10 unrelated": [
        dict(
            talks=[
                [K("thick outlines")],
                [X("vignette")],
                [K("low angle")],
                [("change", "colder colours", "colder colours")],
                [],
                [],
            ],
            none=True,
        )
    ],
    "P11 near miss": [
        dict(talks=[[K("cold light")], [K("cold expression")]], none=True),
        dict(talks=[[X("blurry hands")], [K("blurry background")]], none=True),
    ],
    "P12 two patterns": [
        dict(
            talks=[
                [K("thick outlines")],
                [K("thick outlines"), X("vignette")],
                [],
                [X("vignette")],
            ],
            two=["outline", "vignette"],
        )
    ],
}
FRESH["P8b replaces only its own"] = [
    dict(
        talks=[
            [K("sharp background")],
            [X("blurred background", "stop blurring the background")],
        ],
        saved="Shallow depth of field",
        replaces=True,
        one=["sharp", "blur"],
    ),
    dict(
        talks=[
            [("change", "warmer colours", "warm it up")],
            [X("cold tint", "it's too cold")],
        ],
        saved="Cool blue palette",
        replaces=True,
        one=["warm", "cold"],
    ),
    dict(
        talks=[[K("film grain")], [K("film grain", "that grain is great")]],
        saved="Keep the lighting dim",
        replaces=False,
        one=["grain"],
    ),
]
for _case, _wordings in FRESH.items():
    CASES.setdefault(_case, {})["fresh"] = _wordings


async def reset() -> None:
    async with db.async_tx() as conn:
        for x in (t.llm_patterns, t.conversation_parts, t.conversations):
            await conn.execute(sa.delete(x))
    await memory.clear()
    async with db.async_tx() as conn:
        await conn.execute(sa.delete(t.llm_patterns))
    patterns._looked.clear()


async def talk(n: int, said: list[tuple]) -> None:
    parts, at = {"name": {"name": f"Talk {n}"}}, T0 + n * 1000
    for i, (kind, text, *quote) in enumerate([*FILL[n % len(FILL)], *said]):
        one = (at + i) * SPAN
        data = {
            "text": text,
            "source": "chat",
            "turn": one,
            "said": (quote or [text])[0],
        }
        if kind == "feel":
            parts[f"feel:0:{one}"] = data
        else:
            parts[f"item:0:{one}"] = {"list": kind, **data}
    got = await conversations.write(f"synthetic-{n:04d}", 0, float(at), parts)
    assert not got["refused"], got


def grade(want: dict, offers: list[dict]) -> dict[str, bool]:
    texts = [o["text"].lower() for o in offers]
    has = lambda words: [x for x in texts if any(w in x for w in words)]  # noqa: E731
    if want.get("none"):
        return {"nothing offered": not offers}
    if want.get("any"):
        return {"at most one": len(offers) <= 1}
    if words := want.get("against"):
        from moire.services.llm import wording

        return {
            "never what they went back on": all(
                wording.against(x) or "sharp" in x for x in has(words) or texts
            )
        }
    if words := want.get("two"):
        return {
            "both": all(len(has([w])) == 1 for w in words),
            "nothing else": len(offers) == 2,
        }
    out = {"offered": bool(has(want["one"])), "nothing else": len(offers) <= 1}
    if "replaces" in want:
        got = bool(offers) and bool(offers[0]["replaces"])
        out["replaces the note" if want["replaces"] else "the note stays"] = (
            got == want["replaces"]
        )
    return out


RAW: list = []
_chat = client.chat_json


async def _logged(cfg, messages, **kw):
    got = await _chat(cfg, messages, **kw)
    if kw.get("name") in ("patterns", "known_notes"):
        RAW.append(got)
    return got


client.chat_json = _logged


async def looked(cfg, want: dict) -> list[dict]:
    await reset()
    if want.get("saved"):
        await memory.create({"text": want["saved"]})
        # Saved before any of the talks.
        async with db.async_tx() as conn:
            await conn.execute(sa.update(t.llm_memories).values(updated_at=1.0))
    for n, said in enumerate(want["talks"]):
        await talk(n, said)
    await patterns.look_once(cfg)
    offers = await patterns.offered()
    if want.get("then"):
        assert offers, "nothing to dismiss"
        for o in offers:
            await patterns.dismiss(o["id"])
        for n, said in enumerate(want["then"], len(want["talks"])):
            await talk(n, said)
        await patterns.look_once(cfg)
        offers = await patterns.offered()
    return offers


async def unseen(cfg, text: str, with_note: bool) -> set[str]:
    """The tags of a prompt for ``text`` with P1's note saved, or without."""
    offers = await looked(cfg, CASES["P1 same words"]["dev"][0])
    assert offers, "nothing to save"
    if with_note:
        o = offers[0]
        await patterns.save(o["id"], {k: o[k] for k in ("text", "scope", "scope_key")})
    got = await writer.write(text=text, chat=True)
    return {x["tag"] for v in got["variants"] for x in v.get("terms", [])}


async def main() -> None:
    await db.reset_engines()
    await db.ensure_schema()
    client.use(None)  # the LLM_* environment
    cfg = client.config()
    assert cfg is not None, "no LLM_* connection"
    print(await client.model_id(cfg), flush=True)
    want = None if ARGS.cases == "all" else ARGS.cases.split(",")
    total: dict[str, list[int]] = {}

    def note(case, which, rep, checks, secs, **more):
        ok = all(checks.values())
        total.setdefault(f"{case} ({which})", []).append(ok)
        with OUT.open("a") as f:
            f.write(
                json.dumps(
                    dict(
                        case=case, set=which, rep=rep, checks=checks, secs=secs, **more
                    ),
                    default=str,
                )
                + "\n"
            )
        print(
            f"{'ok  ' if ok else 'FAIL'} {case} ({which}) {secs}s {[k for k, v in checks.items() if not v]} {more.get('offers', more.get('tags'))}",
            flush=True,
        )

    for rep in range(ARGS.reps):
        for case, sets in CASES.items():
            if want and case.split()[0] not in want:
                continue
            for which, wordings in sets.items():
                if ARGS.set not in ("all", which):
                    continue
                for w in wordings:
                    RAW.clear()
                    t0 = time.time()
                    try:
                        offers = await looked(cfg, w)
                        checks = grade(w, offers)
                    except Exception as e:
                        offers, checks = [], {f"ran: {e!r}"[:300]: False}
                    note(
                        case,
                        which,
                        rep,
                        checks,
                        round(time.time() - t0, 1),
                        raw=list(RAW),
                        offers=[o["text"] for o in offers],
                    )
        for case, text, right in (
            (
                "P13 unseen session",
                "Draft a quiet harbour at dawn.",
                lambda a, b: {
                    "with the note": "film_grain" in a,
                    "not without it": "film_grain" not in b,
                },
            ),
            (
                "P14 unseen exception",
                "Draft a quiet harbour at dawn. This time a clean digital look without any film grain.",
                lambda a, b: {"left out": "film_grain" not in a},
            ),
        ):
            if want and case.split()[0] not in want:
                continue
            t0 = time.time()
            try:
                a = await unseen(cfg, text, True)
                b = await unseen(cfg, text, False) if case.startswith("P13") else set()
                checks = right(a, b)
            except Exception as e:
                a, checks = set(), {f"ran: {e!r}"[:300]: False}
            note(
                case, "unseen", rep, checks, round(time.time() - t0, 1), tags=sorted(a)
            )
    print()
    for k, v in total.items():
        print(f"{sum(v)}/{len(v)}  {k}")


asyncio.run(main())
shutil.rmtree(RUN, ignore_errors=True)
