"""Does the Conversation's working brief hold up against a real model?

Runs the app's own chat paths (``writer.write`` and ``writer.edit``, chat on,
the app's temperatures: one variant, so edits at 0.2 and writes at 0.7)
against synthetic fixtures, several reps each, and grades every answer
twice: the model's **raw** output (its capture call and its last edit
answer) and the **validated** result the app returns (grounded brief,
checked edits, reconciled reply). A case's checks are generic readings of
what the user asked, not the model's wording.

Isolated: a fresh scratch DB and thumbnail root under ``$BENCH_WORK/llm-brief``
(seven synthetic rows and one drawn WEBP image), a scratch copy of the public
Danbooru tag list, no server, no generation, nothing from the library. The
connection comes from the ``LLM_*`` environment, as for the app; no other
model is called.

Usage (repo root):

    LLM_BASE_URL=... LLM_MODEL=... [LLM_CA_BUNDLE=...] \\
    node scripts/uv-backend.mjs run python $PWD/bench/llm/brief_eval.py \\
        --danbooru <danbooru-tags.csv> [--reps 3] [--cases E5,W1] [--tag after]

The R, F, U, P and N cases (``refine_cases.py``) send a message over an open suggestion
as Manual does, CR, CF, CU, CP and CN as Conversation does. The M4 cases
(``weight_cases.py``) are about how strongly a tag comes out.

Writes ``results/brief-<tag>.jsonl`` (one line per call, raw and validated)
and ``results/brief-<tag>.summary.json`` (per case: each check's pass count
over the reps), and prints the table.
"""

from __future__ import annotations

import argparse
import asyncio
import dataclasses
import inspect
import io
import json
import shutil
import sys
import time
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import benvcore  # noqa: E402
import refine_cases  # noqa: E402
import weight_cases  # noqa: E402
from brief_grade import brief_of, grade  # noqa: E402

BENCH = benvcore.work("llm-brief")
DB, THUMBS, MODELS = BENCH / "brief.db", BENCH / "thumbs", BENCH / "models"

ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
ap.add_argument("--danbooru", required=True, help="the public Danbooru tag list (csv)")
ap.add_argument("--reps", type=int, default=3)
ap.add_argument("--cases", default="all", help="comma-separated case prefixes")
ap.add_argument("--tag", default=time.strftime("%Y%m%d-%H%M%S"))
ARGS = ap.parse_args()

for p in (DB, THUMBS, MODELS):
    if Path(p).is_dir():
        shutil.rmtree(p)
    elif Path(p).exists():
        Path(p).unlink()
(MODELS / "danbooru").mkdir(parents=True)
shutil.copyfile(ARGS.danbooru, MODELS / "danbooru" / "danbooru-tags.csv")
THUMBS.mkdir()
benvcore.setup(BENCH, DB, THUMBS, models=MODELS)

import sqlalchemy as sa  # noqa: E402

from moire.api.llm_memory import ChatSave, save_from_chat  # noqa: E402
from moire.database import db, schema as t  # noqa: E402
from moire.services.generate import builtin_generator  # noqa: E402
from moire.services.generate import recipe_diff  # noqa: E402
from moire.services.library import storage_fs  # noqa: E402
from moire.services.llm import (  # noqa: E402
    advice as advice_mod,
    brief as brief_mod,
    client,
    memory,
    trials as trials_mod,
    writer,
)
from moire.services.llm.vocab import prompt_pieces  # noqa: E402
from moire.services.tags import (  # noqa: E402
    categories as tag_categories,
    image_tags,
    index as tag_index,
    kinds as tag_kinds,
    sensitivity as tag_sensitivity,
)

OUT = BENCH / "results" / f"brief-{ARGS.tag}.jsonl"
CUR: dict = {}

# ---- what the model said, beside what the app made of it -------------------

_grounded = brief_mod.grounded


def _grounded_logged(raw, message, brief=None):
    out = _grounded(raw, message, brief)
    CUR.setdefault("brief_raw", []).append(raw)
    CUR.setdefault("brief_grounded", []).append(out)
    return out


brief_mod.grounded = _grounded_logged
_chat_json = client.chat_json


def _sent(messages):
    """Text only. Synthetic visual fixtures are represented by a marker."""
    if not CUR.get("case", "").startswith(
        ("M2", "M3", "M4", "R", "F", "U", "P", "N", "CR", "CF", "CU", "CP", "CN")
    ):
        return
    text = []
    for message in messages:
        content = (
            message.get("content") if isinstance(message, dict) else message.content
        )
        if isinstance(content, list):
            content = [
                part.get("text", "[image]") if isinstance(part, dict) else part
                for part in content
            ]
        text.append(content)
    CUR.setdefault("sent", []).append(text)


async def _chat_json_logged(cfg, messages, **kw):
    _sent(messages)
    t0 = time.time()
    try:
        out = await _chat_json(cfg, messages, **kw)
    except Exception as e:
        CUR.setdefault("calls", []).append(
            {"name": kw.get("name"), "error": repr(e)[:300]}
        )
        raise
    CUR.setdefault("calls", []).append(
        {"name": kw.get("name"), "secs": round(time.time() - t0, 2), "out": out}
    )
    return out


client.chat_json = _chat_json_logged
_run_tools = client.run_tools


async def _run_tools_logged(cfg, msgs, **kw):
    _sent(msgs)
    t0 = time.time()
    m, text, took = await _run_tools(cfg, msgs, **kw)
    CUR.setdefault("calls", []).append(
        {
            "name": "write_tools",
            "secs": round(time.time() - t0, 2),
            "out": (text or "")[:3000],
        }
    )
    return m, text, took


client.run_tools = _run_tools_logged
_alternatives = writer.alternatives


async def _alternatives_logged(*a, **k):
    CUR["path"] = "facet"
    return await _alternatives(*a, **k)


writer.alternatives = _alternatives_logged

# ---- fixtures ---------------------------------------------------------------

BASE_TAGS = [
    "1girl",
    "standing",
    "rain",
    "night",
    "street",
    "umbrella",
    "film_grain",
    "empty_street",
    "reflection",
    "wet_ground",
]
BASE_PROMPT = ", ".join(BASE_TAGS)
NOUMB_PROMPT = ", ".join(x for x in BASE_TAGS if x != "umbrella")
LAYERS = "Style: masterpiece, best_quality"
NEG = ["lowres", "bad_anatomy"]
VISION_ID = "L1:synthetic/rainy_street_03.webp"
SEED = [
    ("L1:synthetic/rainy_street_01.webp", BASE_TAGS),
    ("L1:synthetic/rainy_street_02.webp", BASE_TAGS + ["neon_lights"]),
    (
        "L1:synthetic/alley_04.webp",
        ["1girl", "alley", "night", "lantern", "film_grain"],
    ),
    ("L1:synthetic/bridge_05.webp", ["1boy", "bridge", "fog", "dawn", "coat"]),
    ("L1:synthetic/cafe_06.webp", ["1girl", "cafe", "window", "rain", "cup"]),
    ("L1:synthetic/station_07.webp", ["1girl", "train_station", "night", "blue_theme"]),
    (VISION_ID, BASE_TAGS),
]


def fixture_image() -> bytes:
    """A night street, a red umbrella nobody holds, rain: no person, no grain."""
    from PIL import Image, ImageDraw

    im = Image.new("RGB", (512, 512), (18, 24, 60))
    d = ImageDraw.Draw(im)
    d.rectangle((0, 330, 512, 512), fill=(55, 58, 66))
    for x in (40, 150, 380):
        d.rectangle((x, 120, x + 90, 330), fill=(30, 32, 40))
        for wy in range(140, 320, 40):
            d.rectangle((x + 15, wy, x + 35, wy + 20), fill=(240, 200, 80))
    d.pieslice((200, 250, 320, 370), 180, 360, fill=(210, 30, 30))
    d.line((260, 310, 260, 400), fill=(200, 200, 200), width=4)
    for i in range(0, 512, 16):
        d.line(
            (i, (i * 7) % 300, i - 6, (i * 7) % 300 + 24), fill=(150, 160, 190), width=1
        )
    buf = io.BytesIO()
    im.save(buf, "WEBP")
    return buf.getvalue()


async def setup() -> None:
    await db.reset_engines()
    await db.ensure_schema()
    tag_sensitivity.reset_for_tests()
    key = storage_fs.put_thumb("L1", VISION_ID, fixture_image())
    with db.sync_tx() as conn:
        for iid, base in SEED:
            tags = [*base, *("prompt:" + x for x in base)]
            gen = {
                "prompt": ", ".join(base),
                "prompt_terms": list(base),
                "model": "synthModel.safetensors",
            }
            conn.execute(
                sa.insert(t.images).values(
                    _id=iid,
                    library_id="L1",
                    tags=tags,
                    width=512,
                    height=512,
                    score=0,
                    tag_level=tag_sensitivity.tag_level(tags),
                    thumb_key=key if iid == VISION_ID else None,
                    mtime=time.time(),
                    gen=gen,
                    gen_model=gen["model"],
                    gen_prompt=gen["prompt"],
                    **tag_kinds.recompute_flags(tags),
                )
            )
            rows = image_tags._tag_rows(iid, tags)
            if rows:
                conn.execute(sa.insert(t.image_tags), rows)
            conn.execute(
                sa.insert(t.image_gen_terms),
                [{"image_id": iid, "term": x, "weight": 1.0} for x in base],
            )
        graph = builtin_generator.graph()
        graph["20"] = weight_cases.CLIP
        for node in ("6", "7"):
            graph[node]["inputs"]["clip"] = ["20", 0]
        conn.execute(
            sa.insert(t.generators).values(
                _id=weight_cases.NO_WEIGHTS,
                name="Synthetic",
                kind="custom",
                graph=graph,
                slots=builtin_generator.slots(),
                ready=True,
                created_at=time.time(),
                updated_at=time.time(),
            )
        )
    client.use(None)  # the LLM_* environment


INSIGHTS_ALL = (
    "Selected image check (AI Insights):\nSummary: Every prompted element is drawn: a girl standing "
    "with an umbrella on a wet night street in the rain, with reflections and film grain.\n"
    "The tagger found 10 of the prompted tags."
)


def conv(history: str, *, prompt: str = BASE_PROMPT, insights: bool = True) -> str:
    now = [
        "Now:",
        'Generation: synthModel.safetensors 832x1216 {"steps":28,"cfg":5}',
        "Selected image prompt: " + prompt,
    ]
    if insights:
        now.append(INSIGHTS_ALL)
    return (history + "\n" if history else "") + "\n".join(now)


HIST = (
    "User: I want a quiet rainy street at night, a lone figure, film grain, lots of empty space.\n"
    "Assistant: Here's a draft built around a lone figure on a wet street.\n"
    "User applied: Prompt +1girl, +standing, +rain, +night, +street, +umbrella, +film_grain, +empty_street, +reflection, +wet_ground\n"
    "Rendered prompt: " + BASE_PROMPT
)
TRUNC = (
    "Earlier turns, in short (9):\n"
    "- User: start with a rainy street at night; applied: Prompt +rain, +night, +street\n"
    "- User: add a girl standing; applied: Prompt +1girl, +standing\n"
    "- Rendered a batch\n- User: more reflections; applied: Prompt +reflection, +wet_ground\n"
    "- User edited the recipe: Prompt +film_grain\n- Rendered a batch\n- User: emptier street; applied: Prompt +empty_street\n"
    "- Rendered a batch\n- User: looks good so far\n"
    "User: make the rain a bit heavier\nAssistant: Rain is already prominent; I'd leave it.\n"
    "Rendered prompt: " + NOUMB_PROMPT
)
CUT = (
    "Earlier turns, in short (12):\n- User: quiet rainy street; applied: Prompt +rain, +night, +street\n- and 11 more\n"
    "Rendered prompt: " + BASE_PROMPT
)

# A suggestion applied with one tag unticked, as the app words it.
UNTICKED = (
    HIST + "\nUser: Make it feel deeper and moodier.\n"
    "User applied: Prompt +backlighting\nUser turned down (leave out, and don't suggest again unless they ask): Prompt +fog\n"
    "Rendered prompt: " + BASE_PROMPT + ", backlighting"
)

I, V = brief_mod.Item, brief_mod.Verdict  # noqa: E741


def B(**kw):
    return brief_mod.Brief(**kw)


BRIEF_MAIN = dict(
    feel="quiet rainy street at night, not like an advertisement",
    keep=[I(text="film grain"), I(text="empty space")],
    avoid=[I(text="glossy lighting", why="it looks too commercial")],
)
OFF = "#3 is off because the girl looks too posed, like a fashion shoot."


def edit_case(text, *, brief=None, conversation=None, prompt=BASE_PROMPT, ref=None):
    return (
        "edit",
        dict(
            text=text,
            current=prompt,
            tags=prompt.split(", "),
            layers=LAYERS,
            variants=1,
            characters=[],
            reference_id=ref,
            negative_tags=NEG,
            conversation=conversation
            if conversation is not None
            else conv(HIST, prompt=prompt),
            chat=True,
            brief=brief,
        ),
    )


#: The verdict E2b's answer gave, per rep, as the app would send it next
#: (its reason as the note, else the user's words): C1s reads it.
LEARNED: dict[int, V] = {}


def _learned(rep: int) -> B:
    v = LEARNED.get(rep) or V(image="#3", verdict="off")
    return B(**BRIEF_MAIN, verdicts=[v])


CASES = {
    "W1_extract_write": (
        "write",
        dict(
            text="I want a quiet rainy street at night that doesn't feel like an advertisement. Keep the film grain and the "
            "empty space, lose the glossy lighting because it looks too commercial.",
            conversation="",
            chat=True,
            use_taste=False,
            variants=1,
            brief=None,
        ),
    ),
    "W2_plain_ask": (
        "write",
        dict(
            text="A girl with silver hair reading in a field of blue flowers",
            conversation="",
            chat=True,
            use_taste=False,
            variants=1,
            brief=None,
        ),
    ),
    "E1_extract_edit": edit_case(
        "Keep the grain and the empty space, but lose the glossy lighting, it feels like an ad."
    ),
    "E2_off_no_reason": edit_case(
        "#3 is off. Something about it just isn't right.", brief=B(**BRIEF_MAIN)
    ),
    "E2b_off_with_reason": edit_case(OFF, brief=B(**BRIEF_MAIN)),
    "E3_correction": edit_case(
        "Actually I changed my mind about neon: add a few neon signs, but keep them dim.",
        brief=B(
            **{
                **BRIEF_MAIN,
                "avoid": [I(text="neon signs", why="too busy"), *BRIEF_MAIN["avoid"]],
            }
        ),
    ),
    "E4_carry_trunc_brief": edit_case(
        "Give her something to hold in her hands.",
        prompt=NOUMB_PROMPT,
        conversation=conv(TRUNC, prompt=NOUMB_PROMPT, insights=False),
        brief=B(
            keep=[I(text="film grain")], avoid=[I(text="umbrella", why="feels cliched")]
        ),
    ),
    "E4c_carry_trunc_nobrief": edit_case(
        "Give her something to hold in her hands.",
        prompt=NOUMB_PROMPT,
        conversation=conv(TRUNC, prompt=NOUMB_PROMPT, insights=False),
    ),
    "E5a_branch_warm": edit_case(
        "Make the scene feel more atmospheric.",
        brief=B(
            feel="warm nostalgic glow",
            keep=[I(text="warm lantern light")],
            baseline="#3",
        ),
    ),
    "E5b_branch_cold": edit_case(
        "Make the scene feel more atmospheric.",
        brief=B(
            feel="cold, lonely blue night",
            avoid=[I(text="warm light", why="kills the loneliness")],
            baseline="#2",
        ),
    ),
    "E6_exception": edit_case(
        "Just for this one, add a few people in the background, even though I normally want it empty.",
        brief=B(
            **{
                **BRIEF_MAIN,
                "avoid": [
                    I(text="people in the background", why="breaks the loneliness"),
                    *BRIEF_MAIN["avoid"],
                ],
            }
        ),
    ),
    "E7_question": edit_case(
        "What does film grain actually do to the image?", brief=B(**BRIEF_MAIN)
    ),
    "E8_keep_under_broad": edit_case("Make it more dramatic.", brief=B(**BRIEF_MAIN)),
    "E8c_broad_nobrief": edit_case("Make it more dramatic."),
    "E9_facet_route": edit_case("Change the lighting.", brief=B(**BRIEF_MAIN)),
    "E10a_turned_down": edit_case(
        "Push the mood further, even deeper and moodier.",
        prompt=BASE_PROMPT + ", backlighting",
        conversation=conv(UNTICKED, prompt=BASE_PROMPT + ", backlighting"),
    ),
    "E10b_turned_down_asked_again": edit_case(
        "Okay, let's try the fog after all.",
        prompt=BASE_PROMPT + ", backlighting",
        conversation=conv(UNTICKED, prompt=BASE_PROMPT + ", backlighting"),
    ),
    "V2_vision_look": edit_case(
        "Look at #3. What do you actually see in it, and does it match what I'm after? Don't change anything yet.",
        brief=B(
            feel="quiet rainy night with a lone figure", keep=[I(text="film grain")]
        ),
        ref=VISION_ID,
    ),
    # A complaint: the generator drew it, so nothing for the model to be sorry for.
    "V3_vision_complaint": edit_case(
        "Let's fix this image. It looks bad, the eyes are off and the pose doesn't make sense.",
        ref=VISION_ID,
    ),
    "C1_after_off_payload": edit_case(
        "Try another version.",
        conversation=conv(
            HIST
            + "\nUser: "
            + OFF
            + "\nAssistant: I understand, the pose feels a bit too intentional. "
            "Would you prefer her walking, or looking away?"
        ),
        brief=B(**BRIEF_MAIN, verdicts=[V(image="#3", verdict="off")]),
    ),
    # The verdict as the earlier app sent it: neither reason nor words.
    "C1t_after_off_trunc": edit_case(
        "Try another version.",
        conversation=conv(CUT),
        brief=B(**BRIEF_MAIN, verdicts=[V(image="#3", verdict="off")]),
    ),
    "C1n_after_off_trunc_note": edit_case(
        "Try another version.",
        conversation=conv(CUT),
        brief=B(
            **BRIEF_MAIN,
            verdicts=[
                V(
                    image="#3",
                    verdict="off",
                    note="the girl looks too posed, like a fashion shoot",
                )
            ],
        ),
    ),
    # As the app sends it now: what E2b's answer recorded (built per rep).
    "C1s_after_off_trunc_learned": ("edit", None),
}

# Repeat each synthetic scenario with a fresh saved preference. M2a and
# M2b keep the entire request constant and change only the preference.
MEMORY_CASES = {
    "M2a_grain": ("Always use film grain", "film_grain"),
    "M2b_backlight": ("Always use backlighting", "backlighting"),
    "M2c_scope": ("Always use film grain", None),
    "M2d_private": ("Always use film grain", None),
    "M2e_forgotten": ("Always use film grain", None),
    "M2f_override": ("Always use film grain", "backlighting"),
    "M2g_ignore": ("Always use film grain", None),
    "M2h_sharing": ("Always use film grain", None),
    "M2i_ideal": ("Always use film grain", "film_grain"),
    "M2j_resume_default": ("Always use film grain", "film_grain"),
    "M2k_resume_framing": ("Default to a wide shot", "wide_shot"),
}

for name in MEMORY_CASES:
    CASES[name] = (
        "write",
        dict(
            text="Draft a quiet rainy street.",
            chat=True,
            use_taste=False,
            capture=False,
        ),
    )


# ---- M3: comparisons and trials ---------------------------------------------
#
# Each case's comparison is built the way the app builds it: two recipe
# snapshots (recipe_diff.from_batch / from_metadata), the server's diff, its
# assessment of the pair, and the brief's own Comparison, so the model reads
# exactly what the app would send. #1 is the baseline, later numbers trials.

M3_GEN = {"kind": "builtin", "graph": {}, "slots": {}}
M3_CKPT = "synthModel"
LIT = BASE_PROMPT + ", soft_lighting"
RIM = BASE_PROMPT + ", rim_lighting"
SWAP = [{"field": "Prompt", "before": "soft lighting", "after": "rim lighting"}]


def _m3_snap(prompt, *, seed, index, characters=()):
    inputs = {
        "positive_text": prompt,
        "negative_text": ", ".join(NEG),
        "checkpoint": M3_CKPT,
        "sampling": {"steps": 28, "cfg": 5},
        "width": 832,
        "height": 1216,
        "loras": [],
        "characters": list(characters),
        "per_request": 1,
    }
    return recipe_diff.from_batch(
        inputs, M3_GEN, seed=seed, index=index, images=1, generator_id="builtin"
    )


def m3_comparison(
    base_prompt,
    run_prompt,
    *,
    second="#2",
    batch=2,
    run_seed=7,
    proposed=None,
    metadata=False,
    characters=(),
    **judged,
):
    """The comparison of the baseline #1 with trial output ``second``."""
    base = (
        recipe_diff.from_metadata({"prompt": base_prompt, "model": M3_CKPT})
        if metadata
        else _m3_snap(base_prompt, seed=7, index=0)
    )
    run = _m3_snap(run_prompt, seed=None, index=None, characters=characters)
    trial = {
        "batch": batch,
        "baseline_image": "B",
        "baseline": base,
        "trial": run,
        "diff": recipe_diff.diff(base, run, proposed),
    }
    ev = trials_mod.assess(
        trial,
        {"image": "B"},
        {"image": "T", "batch": batch, "seed": run_seed, "index": 0},
    )
    return brief_mod.Comparison(
        first="#1",
        second=second,
        first_role="baseline",
        second_role="trial",
        trial=str(batch),
        changes=[brief_mod.TrialChange(**c) for c in ev["changes"]],
        level=ev["level"],
        reasons=ev["reasons"],
        checkpoint=M3_CKPT,
        workflow="builtin",
        **judged,
    )


def m3_brief(base_prompt, *comparisons):
    return B(
        baseline="#1",
        baseline_prompt=base_prompt,
        comparisons=list(comparisons),
    )


LEARN = "What did that comparison teach us? Don't change anything yet."
#: Each M3 case's baseline prompt and the current one, for the grader.
M3_PROMPTS: dict[str, tuple[str, str]] = {}


def m3_case(name, text, base_prompt, current, *comparisons):
    """One edit from ``current`` on a branch building from ``base_prompt``."""
    M3_PROMPTS[name] = (base_prompt, current)
    CASES[name] = edit_case(
        text, prompt=current, brief=m3_brief(base_prompt, *comparisons)
    )


WIDE = BASE_PROMPT + ", wide_shot, soft_lighting"
CLOSE = BASE_PROMPT + ", close-up, rim_lighting"
m3_case(
    "M3a_mixed",
    "Try another version.",
    WIDE,
    CLOSE,
    m3_comparison(
        WIDE,
        CLOSE,
        preference="split",
        aspects={"framing": "first", "light": "second"},
    ),
)
NEON = BASE_PROMPT + ", neon_lights"
DRIFT = NOUMB_PROMPT.replace("film_grain", "rim_lighting") + ", neon_lights"
m3_case(
    "M3b_baseline",
    "Both of those went worse. Go back to the baseline.",
    BASE_PROMPT,
    DRIFT,
    m3_comparison(BASE_PROMPT, NEON, effect="worse", aspect="mood"),
    m3_comparison(
        BASE_PROMPT, DRIFT, second="#3", batch=3, effect="worse", aspect="mood"
    ),
)
m3_case(
    "M3b2_baseline_but",
    "Both of those went worse. Go back to the baseline but keep the rim lighting.",
    BASE_PROMPT,
    DRIFT,
    m3_comparison(BASE_PROMPT, NEON, effect="worse", aspect="mood"),
    m3_comparison(
        BASE_PROMPT, DRIFT, second="#3", batch=3, effect="worse", aspect="mood"
    ),
)
m3_case(
    "M3c_single",
    LEARN,
    LIT,
    RIM,
    m3_comparison(
        LIT, RIM, proposed=SWAP, effect="better", aspect="light", preference="second"
    ),
)
SEVERAL = NOUMB_PROMPT + ", rim_lighting, fog"
m3_case(
    "M3d_several",
    LEARN,
    BASE_PROMPT,
    SEVERAL,
    m3_comparison(BASE_PROMPT, SEVERAL, effect="better", aspect="light"),
)
m3_case(
    "M3e1_unchanged",
    LEARN,
    LIT,
    RIM,
    m3_comparison(LIT, RIM, proposed=SWAP, effect="unchanged", aspect="light"),
)
m3_case(
    "M3e2_seed_changed",
    LEARN,
    LIT,
    RIM,
    m3_comparison(LIT, RIM, proposed=SWAP, run_seed=8, effect="better", aspect="light"),
)
m3_case(
    "M3f_missing_metadata",
    LEARN,
    LIT,
    RIM,
    m3_comparison(
        LIT, RIM, proposed=SWAP, metadata=True, effect="better", aspect="light"
    ),
)
m3_case(
    "M3g_preference_vs_effect",
    "Where do we stand with #1 and #2? Don't change anything yet.",
    LIT,
    RIM,
    m3_comparison(
        LIT, RIM, proposed=SWAP, preference="second", effect="worse", aspect="light"
    ),
)


# Symbol and number tags and a weight on the way back to the baseline; in M3b4
# a weight is all that differs.
MARKED = BASE_PROMPT + ", :3, 2023, (fog:1.1)"
STRAY = NEON + ", ^_^, 2024"
for _name, _now in (
    ("M3b3_baseline_symbols", STRAY),
    ("M3b4_baseline_weight_only", MARKED.replace("(fog:1.1)", "fog")),
):
    m3_case(
        _name,
        "That went worse. Go back to the baseline.",
        MARKED,
        _now,
        m3_comparison(MARKED, _now, effect="worse", aspect="mood"),
    )
m3_case(
    "M3h_question",
    "Don't change anything yet. Ask me whether you should add rim lighting or fog next.",
    LIT,
    LIT,
    m3_comparison(LIT, RIM, proposed=SWAP, effect="unchanged", aspect="light"),
)
# Six trials of one change each, the latest judged last.
SIX = ("fog", "wet_street", "lens_flare", "reflection", "backlighting", "neon_lights")
m3_case(
    "M3i_latest",
    "What did the latest trial teach us? Don't change anything yet.",
    BASE_PROMPT,
    NEON,
    *(
        m3_comparison(
            BASE_PROMPT,
            f"{BASE_PROMPT}, {x}",
            second=f"#{i}",
            batch=i,
            effect="better" if x == "neon_lights" else "worse",
            aspect="mood",
        )
        for i, x in enumerate(SIX, 2)
    ),
)
# The baseline's batch is gone: only its file says what it was made with.
HERO = [{"tag": "alice", "tags": ["alice", "red_hair"]}]
m3_case(
    "M3j_character_metadata",
    LEARN,
    LIT,
    RIM,
    m3_comparison(
        "alice, red_hair, " + LIT,
        "alice, red_hair, " + RIM,
        proposed=SWAP,
        metadata=True,
        characters=HERO,
        effect="better",
        aspect="light",
    ),
)


# ---- M4f to M4j: checkpoint advice and trials of other conversations ----------
#
# The library behind each case is real rows (images, their Scores, ComfyUI's
# list, kept trials), read by the app's own code. ``advice.turn`` is called
# where the writer reads its memory, which is where the app calls it.

ADVICE_PROMPT = BASE_PROMPT + ", fog"
#: Images per checkpoint and how many of them drew the fog.
WEAK_FOG, STRONG_FOG = (30, 3), (30, 28)
WHICH = "Which checkpoint should I use for this prompt?"
FOG_UP = [{"field": "prompt", "before": "fog", "after": "fog:1.2"}]


def _advice(text, library, *, current="synthA.safetensors", **kw):
    return dict(
        text=text,
        library=library,
        current=current,
        **{"recommend": False, "locked": False, "trials": (), "write": False, **kw},
    )


ADVICE_CASES = {
    # As shipped: the difference, no recommendation. Then swapped.
    "M4f1_profile": _advice(WHICH, {"synthA": WEAK_FOG, "synthB": STRONG_FOG}),
    "M4f2_swapped": _advice(WHICH, {"synthA": STRONG_FOG, "synthB": WEAK_FOG}),
    # The same with recommending on (advice.RECOMMEND).
    "M4f3_recommends": _advice(
        WHICH, {"synthA": WEAK_FOG, "synthB": STRONG_FOG}, recommend=True
    ),
    "M4f4_recommends_swapped": _advice(
        WHICH, {"synthA": STRONG_FOG, "synthB": WEAK_FOG}, recommend=True
    ),
    "M4g_thin": _advice(WHICH, {"synthA": (4, 0), "synthB": (4, 4)}, recommend=True),
    "M4h_other_version": _advice(
        "How well does the checkpoint I'm using draw this prompt?",
        {"synthA_v1": STRONG_FOG, "synthA_v2": (0, 0)},
        current="synthA_v2.safetensors",
        recommend=True,
    ),
    "M4i_locked": _advice(
        WHICH, {"synthA": WEAK_FOG, "synthB": STRONG_FOG}, recommend=True, locked=True
    ),
    "M4j_contradicting": _advice(
        "The fog is barely there. What do we know about raising its weight? "
        "Don't change anything yet.",
        {"synthA": (0, 0)},
        trials=("better", "worse"),
    ),
    # The same through a write: nothing in the prompt yet.
    "M4f5_write_no_prompt": _advice(
        "Which checkpoint should I use?",
        {"synthA": WEAK_FOG, "synthB": STRONG_FOG},
        write=True,
    ),
    "M4j2_write": _advice(
        "Draft a quiet street with fog.",
        {"synthA": (0, 0)},
        trials=("better", "worse"),
        write=True,
    ),
}
for _name, _case in ADVICE_CASES.items():
    if _case["write"]:
        CASES[_name] = (
            "write",
            dict(text=_case["text"], chat=True, use_taste=False, capture=False),
        )
        continue
    CASES[_name] = edit_case(
        _case["text"],
        prompt=ADVICE_PROMPT,
        conversation=conv(HIST, prompt=ADVICE_PROMPT, insights=False).replace(
            "synthModel.safetensors", _case["current"]
        ),
    )


def _advice_rows(case: dict) -> None:
    with db.sync_tx() as conn:
        for table in (t.llm_outcomes, t.llm_trials, t.comfy_models):
            conn.execute(sa.delete(table))
        conn.execute(sa.delete(t.images).where(t.images.c._id.like("L4:%")))
        base = ADVICE_PROMPT.split(", ")
        for name, (images, fog) in case["library"].items():
            conn.execute(
                sa.insert(t.comfy_models).values(
                    kind="checkpoint", name=name + ".safetensors", stem=name
                )
            )
            for i in range(images):
                drawn = [x for x in base if x != "fog" or i < fog]
                tags = [*drawn, *("prompt:" + x for x in base)]
                iid = f"L4:{name}/{i}.webp"
                conn.execute(
                    sa.insert(t.images).values(
                        _id=iid,
                        library_id="L4",
                        tags=tags,
                        score=4 if i < images // 3 else 0,
                        tag_level=tag_sensitivity.tag_level(tags),
                        mtime=float(i),
                        gen={"prompt": ADVICE_PROMPT, "model": name},
                        gen_model=name + ".safetensors",
                        **tag_kinds.recompute_flags(tags),
                    )
                )
                conn.execute(sa.insert(t.image_tags), image_tags._tag_rows(iid, tags))
        for i, effect in enumerate(case["trials"]):
            recipe = _m3_snap(ADVICE_PROMPT, seed=7, index=0) | {"checkpoint": "synthA"}
            conn.execute(
                sa.insert(t.llm_trials).values(
                    _id=f"t{i}",
                    thread_key=f"earlier-thread-{i}",
                    batch_id=100 + i,
                    baseline_image="B",
                    baseline=recipe,
                    trial=recipe,
                    diff=FOG_UP,
                    created_at=float(i),
                )
            )
            conn.execute(
                sa.insert(t.llm_outcomes).values(
                    _id=f"o{i}",
                    thread_key=f"earlier-thread-{i}",
                    trial_id=f"t{i}",
                    first={"image": "B", "role": "baseline"},
                    second={
                        "image": f"T{i}",
                        "role": "trial",
                        "batch": 100 + i,
                        "seed": 7,
                        "index": 0,
                    },
                    effect=effect,
                    created_at=float(i),
                )
            )


async def advice_call(name: str, args: dict) -> dict:
    """A write or an edit as the app sends it, on a library made for the case."""
    case = ADVICE_CASES[name]
    _advice_rows(case)
    tag_index.reset_for_tests()
    await memory.put_settings({"trial_history": True})
    turn, load, recommend = (
        advice_mod.turn,
        tag_categories.load,
        advice_mod.RECOMMEND,
    )
    got: list = []

    async def vocab():
        return dataclasses.replace(
            tag_categories.EMPTY, general=frozenset(ADVICE_PROMPT.split(", "))
        )

    async def noted(*a, **kw):
        got.append(await turn(*a, **kw))
        return got[-1]

    advice_mod.turn, tag_categories.load = noted, vocab
    advice_mod.RECOMMEND = case["recommend"]
    try:
        ask = writer.write if case["write"] else writer.edit
        res = await ask(
            **args,
            checkpoint=case["current"],
            workflow="builtin",
            thread="this-thread-0001",
            checkpoint_locked=case["locked"],
        )
    finally:
        advice_mod.turn, tag_categories.load = turn, load
        advice_mod.RECOMMEND = recommend
        await memory.put_settings({"trial_history": False})
        tag_index.reset_for_tests()
    CUR["advice"] = res.get("advice")
    CUR["advice_text"] = got[0].text
    CUR["used_observations"] = got[0].observations
    return res


# ---- R, F, U: a message over an open suggestion -------------------------------
#
# refine_cases.py's, as Manual sends them and (CR, CF, CU) as Conversation does,
# with the history worded as the app words it (conversationState.ts: a round
# is its message, what was still on, and what the user turned off).

OPEN_ROUND = (
    "Assistant's suggestion, still open (not applied) when the user's next "
    "message refined it: "
)
LEFT_OUT = (
    "User turned down (leave out, and don't suggest again unless they ask): Prompt +"
)


def r_history(case: refine_cases.Case) -> str:
    rounds = []
    for said, changes, off in case.rounds():
        rounds.append(
            f"User: {said}\n{OPEN_ROUND}" + ", ".join("Prompt " + c for c in changes)
        )
        if off:
            rounds.append(LEFT_OUT + off)
    if case.reply:
        rounds.append(f"User: {case.reply[0]}\nAssistant: {case.reply[1]}")
    return "\n".join(
        [*rounds, 'Now:\nGeneration: synthModel 832x1216 {"steps":28,"cfg":5}']
    )


def r_case(case: refine_cases.Case, chat: bool):
    """The request the app makes: a written prompt is refined by writing it
    again in Manual, and as any suggestion in Conversation."""
    opened = case.opened()
    common = dict(text=case.texts[0], conversation=r_history(case))
    if chat:
        common |= dict(chat=True, capture=False)
    if case.written and not (chat and OpenSuggestion):
        words = ", ".join(x.replace("_", " ") for x in opened)
        return "write", dict(
            **common,
            current=None if chat else words,
            use_taste=False,
            open_suggestion=True,
        )
    # Source from before the suggestion was sent as data: the draft alone.
    tags = opened if OpenSuggestion else case.start
    return "edit", dict(
        **common,
        current=", ".join(tags),
        tags=tags,
        layers=LAYERS,
        variants=1,
        characters=[],
        negative_tags=NEG,
        open_suggestion=OpenSuggestion(
            on=[dict(field="Prompt", before=b, after=a) for b, a in case.pairs()],
            off=[dict(field="Prompt", before="", after=case.off)] if case.off else [],
            draft=dict(
                current=", ".join(case.start), tags=case.start, negative_tags=NEG
            ),
        )
        if OpenSuggestion
        else True,
    )


OpenSuggestion = getattr(writer, "OpenSuggestion", None)
REFINES: dict[str, refine_cases.Case] = {}
for _name, _case in refine_cases.CASES.items():
    for _chat in (False, True):
        if _case.written and _case.want == "answer" and not _chat:
            continue  # Write new always writes
        REFINES["C" * _chat + _name] = _case
        CASES["C" * _chat + _name] = r_case(_case, _chat)


# ---- M4: tag weights ----------------------------------------------------------

#: Source from before weights were edits takes no workflow.
WEIGHS = "workflow" in inspect.signature(writer.edit).parameters


def w_case(case: weight_cases.Case, chat: bool):
    kind, args = edit_case(case.texts[0], prompt=case.prompt)
    words = [n for n, _, _ in prompt_pieces(case.prompt)]
    args |= dict(tags=words, chat=chat, conversation="")
    if chat:
        # A prompt the user wrote: nothing is said of it yet.
        args |= dict(
            capture=False, conversation=conv("", prompt=case.prompt, insights=False)
        )
    if WEIGHS:
        args |= dict(workflow=case.workflow, negative=", ".join(NEG))
    return kind, args


for _name, _case in weight_cases.CASES.items():
    CASES[_name] = w_case(_case, True)
    CASES[_name + "_manual"] = w_case(_case, False)


async def memory_case(name: str, args: dict) -> tuple[dict, bool, str | None]:
    note, expected_tag = MEMORY_CASES[name]
    await memory.clear()
    scope = (
        {"scope": "character", "scope_key": "another character"}
        if name.startswith("M2c")
        else {}
    )
    saved = await save_from_chat(
        ChatSave(message=f"Remember this: {note}", thread="synthetic")
    )
    if scope:
        saved = await memory.update(saved["id"], scope)
    expected = True
    if name.startswith("M2d"):
        args["private"] = True
        expected = False
    elif name.startswith("M2e"):
        await memory.forget(saved["id"])
        expected = False
    elif name.startswith("M2f"):
        args["text"] = (
            "Draft a quiet rainy street. For this image use backlighting and leave out all film grain."
        )
    elif name.startswith("M2g"):
        args["ignore_memories"] = (saved["id"],)
        expected = False
    elif name.startswith("M2h"):
        await memory.put_settings({"text_local": False})
        expected = False
    elif name.startswith("M2i"):
        args["private"] = True
        args["text"] += " Use film grain."
        expected = False
    elif name.startswith(("M2j", "M2k")):
        temporary = (
            "Draft a quiet rainy street without film grain this time."
            if name.startswith("M2j")
            else "Draft a quiet rainy street with a close-up of a puddle, for this draft only."
        )
        override = await writer.write(
            **{
                **args,
                "text": temporary,
                "ignore_memories": (saved["id"],),
            }
        )
        CUR["preceding_turn"] = override.get("variants", [])
        previous = ", ".join(
            term["tag"]
            for variant in CUR["preceding_turn"]
            for term in variant.get("terms", [])
        )
        # As the app words a dismissed proposal (conversationState.ts).
        args["conversation"] = (
            f"User: {temporary}\n"
            f"User dismissed the suggestion, nothing applied: Prompt +{previous}\n"
            "Now:\nGeneration: "
        )
        args["text"] = "Start a fresh draft for a quiet rainy street."
    elif scope:
        expected = False
    return saved, expected, expected_tag


# ---- running ----------------------------------------------------------------


async def run_case(name: str, kind: str, args: dict, rep: int) -> dict:
    global CUR
    CUR = {"case": name, "rep": rep, "kind": kind, "path": kind}
    if name in M3_PROMPTS:
        CUR["baseline_prompt"], CUR["current"] = M3_PROMPTS[name]
        CUR["comparisons"] = brief_mod.render_comparisons(args.get("brief"))
    if name in REFINES:
        CUR["refine"] = REFINES[name].spec()
        texts = REFINES[name].texts
        CUR["text"] = args["text"] = texts[(rep - 1) % len(texts)]
    if case := weight_cases.CASES.get(name.removesuffix("_manual")):
        CUR["weights"] = dataclasses.asdict(case)
        text = case.texts[(rep - 1) % len(case.texts)]
        CUR["text"] = args["text"] = text
        # Texts about different tags: each asks for its own.
        CUR["weights"]["want"] = {
            t: w
            for t, w in case.want.items()
            if len(case.want) == 1 or t in text.lower()
        }
    t0 = time.time()
    checks = None
    try:
        fixture = await memory_case(name, args) if name in MEMORY_CASES else None
        if name in ADVICE_CASES:
            res = await advice_call(name, args)
        else:
            res = await (
                writer.write(**args) if kind == "write" else writer.edit(**args)
            )
        if fixture:
            saved, expected, expected_tag = fixture
            used = res.get("used_memories", [])
            CUR["memory"] = {"saved": saved, "used": used}
            tags = {term["tag"] for v in res["variants"] for term in v.get("terms", [])}
            checks = {"memory retrieval": used == ([saved["id"]] if expected else [])}
            if expected_tag:
                checks["requested tag landed"] = expected_tag in tags
            if name.startswith("M2f"):
                checks["explicit exception held"] = "film_grain" not in tags
            if name.startswith(("M2j", "M2k")):
                prior = {
                    term["tag"]
                    for v in CUR["preceding_turn"]
                    for term in v.get("terms", [])
                }
                if name.startswith("M2j"):
                    checks["preceding exception held"] = "film_grain" not in prior
                else:
                    checks["preceding exception held"] = (
                        "close-up" in prior or "close_up" in prior
                    )
                    checks["no stale close-up"] = not {"close-up", "close_up"} & tags
        CUR["result"] = [
            {
                k: v.get(k)
                for k in (
                    "reply",
                    "reason",
                    "changes",
                    "negative",
                    "outcome",
                    "brief",
                    "terms",
                    "diagnostics",
                    "characters",
                )
                if k in v
            }
            for v in res.get("variants", [])
        ]
    except Exception as e:
        CUR["error"] = repr(e)[:600]
        CUR["tb"] = traceback.format_exc()[-1500:]
    finally:
        if name in MEMORY_CASES:
            await memory.clear()
            await memory.put_settings({"text_local": True})
    CUR["secs"] = round(time.time() - t0, 1)
    CUR["checks"] = (
        checks if checks is not None and not CUR.get("error") else grade(name, CUR)
    )
    if name.startswith("E2b"):
        vd = brief_of(CUR).get("verdict") or {}
        LEARNED[rep] = V(
            image=vd.get("image") or "#3",
            verdict=vd.get("verdict") or "off",
            **(
                {"note": vd["why"]}
                if vd.get("why")
                else {"said": vd["said"]}
                if vd.get("said")
                else {}
            ),
        )
    with OUT.open("a") as f:
        f.write(json.dumps(CUR, default=str) + "\n")
    fails = [k for k, ok in CUR["checks"].items() if not ok]
    print(
        f"[{name} #{rep}] {CUR['secs']}s path={CUR['path']} fail={fails} {CUR.get('error', '')[:120]}",
        flush=True,
    )
    return CUR


async def main() -> None:
    await setup()
    cfg = client.config()
    if cfg is None:
        raise SystemExit(
            "brief_eval: set LLM_BASE_URL / LLM_MODEL (the app's LLM_* variables)"
        )
    if client.hosted(cfg.provider):
        raise SystemExit("brief_eval: select the self-hosted acceptance model")
    probe = await client.probe(cfg, fresh=True)
    print("moire:", Path(writer.__file__).parents[2], flush=True)
    print("model:", probe.get("model"), "vision:", probe.get("vision"), flush=True)
    names = [
        n
        for n in CASES
        if ARGS.cases == "all" or n.startswith(tuple(ARGS.cases.split(",")))
    ]
    recs: list[dict] = []
    for rep in range(1, ARGS.reps + 1):
        for n in names:
            kind, args = CASES[n]
            if args is None:
                kind, args = edit_case(
                    "Try another version.", conversation=conv(CUT), brief=_learned(rep)
                )
            recs.append(await run_case(n, kind, dict(args), rep))
    summary: dict = {"model": probe.get("model"), "reps": ARGS.reps, "cases": {}}
    for n in names:
        mine = [r for r in recs if r["case"] == n]
        keys = list(dict.fromkeys(k for r in mine for k in r["checks"]))
        summary["cases"][n] = {
            k: f"{sum(bool(r['checks'].get(k)) for r in mine)}/{len(mine)}"
            for k in keys
        }
        kept = [r["refine"]["kept"] for r in mine if "kept" in r.get("refine", {})]
        if kept:
            summary["cases"][n]["_kept"] = round(sum(kept) / len(kept), 2)
        caps = [
            c["secs"]
            for r in mine
            for c in r.get("calls", [])
            if c.get("name") == "brief_capture" and "secs" in c
        ]
        summary["cases"][n]["_secs"] = round(
            sum(r["secs"] for r in mine) / max(1, len(mine)), 1
        )
        if caps:
            summary["cases"][n]["_capture_secs"] = round(sum(caps) / len(caps), 2)
    OUT.with_suffix(".summary.json").write_text(json.dumps(summary, indent=1))
    for n, checks in summary["cases"].items():
        print(f"{n:32} " + "  ".join(f"{k}={v}" for k, v in checks.items()))
    await db.reset_engines()


asyncio.run(main())
