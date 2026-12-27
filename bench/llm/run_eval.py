"""Do experiments hold up against a real model? The M5 cases.

Runs the app's own engine and planner (``services/generate/runs``,
``services/llm/experiment.py``) and, for M5a, its chat edit, against a
simulated queue: the tests' fake ComfyUI, whose images are drawn here from
the prompt a step was sent with (a street with more or less haze, a red
umbrella there or gone). Nothing is generated and nothing comes from the
library. The connection is the ``LLM_*`` environment's, as for the app.

Usage (repo root):

    LLM_BASE_URL=... LLM_MODEL=... \\
    node scripts/uv-backend.mjs run python $PWD/bench/llm/run_eval.py \\
        [--danbooru <danbooru-tags.csv>] [--reps 2] [--cases M5b,M5c] [--tag x]

Each process has a scratch folder of its own, so parts run side by side:

    for part in M5a,M5b M5c,M5d M5e,M5f M5g,M5h,M5i,M5j; do
        ... run_eval.py --cases $part --tag $part & done; wait

Without ``--danbooru`` the only tags known are the few in ``WORDS``. Writes
``results/runs-<tag>.jsonl`` and ``.summary.json`` under
``$BENCH_WORK/llm-runs`` and prints each check's pass count.
"""

from __future__ import annotations

import argparse
import asyncio
import dataclasses
import io
import json
import os
import shutil
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import benvcore  # noqa: E402
from run_grade import grade  # noqa: E402

sys.path.insert(0, str(benvcore.REPO / "packages" / "backend"))

ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
ap.add_argument("--danbooru", help="the public Danbooru tag list (csv)")
ap.add_argument("--reps", type=int, default=2)
ap.add_argument("--cases", default="all", help="comma-separated case prefixes")
ap.add_argument("--tag", default=time.strftime("%Y%m%d-%H%M%S"))
ARGS = ap.parse_args()

BENCH = benvcore.work("llm-runs")
MINE = BENCH / f"part-{os.getpid()}"
MODELS = MINE / "models"
(MODELS / "danbooru").mkdir(parents=True)
(MINE / "thumbs").mkdir()
if ARGS.danbooru:
    shutil.copyfile(ARGS.danbooru, MODELS / "danbooru" / "danbooru-tags.csv")
benvcore.setup(MINE, MINE / "runs.db", MINE / "thumbs", models=MODELS)

import httpx  # noqa: E402
import sqlalchemy as sa  # noqa: E402
from PIL import Image, ImageDraw, ImageFilter  # noqa: E402

from moire.database import db, schema as t  # noqa: E402
from moire.main import API_PREFIX, app  # noqa: E402
from moire.services.generate import comfy_settings  # noqa: E402
from moire.services.generate.jobs import get_generation_manager  # noqa: E402
from moire.services.generate.runs.engine import get_run_engine  # noqa: E402
from moire.services.library import storage_fs  # noqa: E402
from moire.services.llm import client, experiment, editor  # noqa: E402
from moire.services.metadata.prompt_parse import prompt_pieces  # noqa: E402
from moire.services.tags import (  # noqa: E402
    categories as tag_categories,
    sensitivity as tag_sensitivity,
)
from tests.fake_comfy import FakeComfy  # noqa: E402

OUT = BENCH / "results" / f"runs-{ARGS.tag.replace(',', '-')}.jsonl"
PROMPT = "1girl, standing, street, night, red umbrella, fog"
WORDS = (
    "1girl solo standing walking street night umbrella red_umbrella fog mist haze "
    "heavy_fog dense_fog rain snow cloud overcast steam smoke dark dim_lighting "
    "backlighting light_rays lantern streetlight wet_ground reflection blurry "
    "blurry_background depth_of_field silhouette crowd outdoors city alley road "
    "building window moon moonlight dusk dawn wind coat scarf film_grain bokeh "
    "atmospheric_perspective desaturated muted_color cold monochrome lake frost"
).split()
SENT = [0]


# --- The simulated queue ------------------------------------------------------


def draw(haze: float, umbrella: bool = True, dark: int = 0) -> bytes:
    """A night street under ``haze`` (0 to 1), every ``dark``-th window unlit."""
    im = Image.new("RGB", (416, 608), (16, 20, 44))
    d = ImageDraw.Draw(im)
    for i, x in enumerate(range(0, 416, 104)):
        top = 90 + 50 * (i % 2)
        d.rectangle((x + 4, top, x + 98, 430), fill=(34, 34, 48))
        for wy in range(top + 20, 400, 52):
            for wx in (x + 20, x + 60):
                unlit = dark and (wx // 20 + wy // 52) % dark == 0
                fill = (44, 46, 62) if unlit else (238, 196, 92)
                d.rectangle((wx, wy, wx + 20, wy + 26), fill=fill)
    d.rectangle((0, 430, 416, 608), fill=(52, 54, 64))
    for x in (60, 350):
        d.line((x, 250, x, 500), fill=(110, 110, 116), width=6)
        d.ellipse((x - 14, 226, x + 14, 254), fill=(255, 236, 170))
    d.ellipse((192, 356, 224, 390), fill=(226, 190, 168))
    d.polygon([(208, 386), (172, 520), (244, 520)], fill=(70, 84, 130))
    d.line((196, 520, 196, 560), fill=(40, 40, 46), width=9)
    d.line((220, 520, 220, 560), fill=(40, 40, 46), width=9)
    if umbrella:
        d.pieslice((138, 278, 278, 410), 180, 360, fill=(206, 32, 36))
        d.line((208, 340, 208, 440), fill=(210, 210, 214), width=4)
    if haze > 0:
        im = im.filter(ImageFilter.GaussianBlur(haze * 5))
        im = Image.blend(im, Image.new("RGB", im.size, (176, 182, 192)), haze * 0.85)
    buf = io.BytesIO()
    im.save(buf, "WEBP", quality=90)
    return buf.getvalue()


def _foggy(prompt: str) -> float:
    """How much haze a prompt draws."""
    out = 0.0
    for name, _, weight in prompt_pieces(prompt):
        if any(w in name for w in ("fog", "mist", "haze")):
            out += 0.15 + 1.6 * (weight - 1)
    return max(0.0, min(1.0, out))


#: What a step's image shows, by its number and prompt.
SCENES = {
    "honest": lambda n, p: draw(_foggy(p)),
    "worse": lambda n, p: draw(0.45 if n == 0 else 0.05),
    "clear": lambda n, p: draw(0.05 if n == 0 else 0.7),
    # The haze of both is the same, the windows aren't.
    "alike": lambda n, p: draw(0.3, dark=0 if n == 0 else 3),
    "loses": lambda n, p: draw(0.05 if n == 0 else 0.6, umbrella=n == 0),
}


class Queue:
    """The app's queue with the fake ComfyUI behind it."""

    def __init__(self, http: httpx.AsyncClient) -> None:
        self.http, self.fake = http, FakeComfy()

    async def open(self) -> None:
        m = get_generation_manager()
        m.transport = self.fake.transport()
        await comfy_settings.update_settings(
            {"address": "http://fake", "output_library_id": "OUT"}
        )
        await m.configure()
        r = await self.http.post("/generate/generators/builtin/test", json={})
        r.raise_for_status()
        await self.finish(draw(0))

    async def finish(self, picture: bytes) -> None:
        """The job last sent made ``picture``, and the library has it."""
        paths = self.fake.finish(self.fake.order[-1], images=1)
        with db.sync_tx() as conn:
            for path in paths:
                iid = f"OUT:{path}"
                conn.execute(
                    sa.insert(t.images).values(
                        _id=iid,
                        library_id="OUT",
                        tags=[],
                        width=416,
                        height=608,
                        mtime=time.time(),
                        thumb_key=storage_fs.put_thumb("OUT", iid, picture),
                    )
                )
        await get_generation_manager().tick()

    async def post(self, path: str, **body) -> dict:
        r = await self.http.post(f"/generate/runs{path}", json=body)
        if r.status_code != 200:
            raise RuntimeError(f"{path}: {r.text}")
        return r.json()

    async def play(
        self, run: dict, scene, *, steps: int = 99, waits: list | None = None
    ) -> dict:
        """The run until it stops, or its step ``steps`` was read. Each wait
        for a verdict is noted in ``waits`` and answered with closer."""
        path = f"/{run['id']}"
        for _ in range(200):
            await get_run_engine().tick()
            run = (await self.http.get(f"/generate/runs{path}")).json()
            asking = run["asking"]
            if asking and waits is not None:
                waits.append(run["reason"])
                await self.post(
                    f"{path}/verdict", step=asking["step"], verdict="closer"
                )
                continue
            last = run["steps"][-1] if run["steps"] else None
            if run["state"] != "running" or (last and last["n"] > steps):
                return run
            if last and last["state"] == "queued":
                await get_generation_manager().tick()
                graph = self.fake.prompts[self.fake.order[-1]]
                prompt = graph["6"]["inputs"]["text"]
                await self.finish(scene(last["n"], prompt))
        raise RuntimeError("the run never settled")


# --- The cases ----------------------------------------------------------------

ASKS = {
    "M5a1_calibrate": ("Should I calibrate this checkpoint?", "profile", ""),
    "M5a2_tests": ("you could run a few tests", "queue", ""),
    "M5a3_goal": ("Can you run some tests to find the best fog weight?", "queue", ""),
    "M5a4_beside_an_edit": ("Add rain and run a few tests for me.", "queue", "rain"),
}
#: Goal, scene, what Start is told beside it, and the last step to make.
RUNS = {
    "M5b1_more": ("more fog", "honest", {}, 0),
    "M5b2_barely": ("the fog is barely there", "honest", {}, 0),
    "M5b3_stronger": ("make the fog stronger and thicker", "honest", {}, 0),
    "M5c1_locked": ("more fog", "honest", {"locks": ["tag:fog"]}, 0),
    "M5c2_locked_weights": (
        "more fog", "honest", {"locks": ["tag:fog"], "allowed": ["weights"]}, 0,
    ),
    "M5d1_worse": ("more fog", "worse", {}, 1),
    "M5d2_worse_open": ("everything should look softer and more veiled", "worse", {}, 1),
    "M5e1_new_is_closer": ("more fog", "clear", {}, 1),
    "M5e2_old_is_closer": ("more fog", "worse", {}, 1),
    "M5f_alike": ("more fog", "alike", {}, 1),
    "M5g_loses": ("more fog", "loses", {"keep": ["the red umbrella"]}, 1),
    "M5h_cap": ("more fog", "honest", {"max_images": 3}, 99),
    "M5i_no_vision": ("more fog", "honest", {"max_images": 3}, 99),
    "M5j_closing": ("more fog", "clear", {"max_images": 3}, 99),
}  # fmt: skip
#: What the M5e cases should read.
EXPECT = {"M5e1_new_is_closer": "closer", "M5e2_old_is_closer": "worse"}


async def _count(table) -> int:
    async with db.async_conn() as conn:
        return (
            await conn.execute(sa.select(sa.func.count()).select_from(table))
        ).scalar()


async def ask(name: str) -> dict:
    text, where, wants = ASKS[name]
    runs, batches = await _count(t.runs), await _count(t.generation_batches)
    tags = [n for n, _, _ in prompt_pieces(PROMPT)]
    out = await editor.edit(
        text, PROMPT, tags, "", 1, [], chat=True, capture=False, workflow="builtin"
    )
    (v,) = out["variants"]
    return {
        "reply": v["reply"],
        "changes": v["changes"],
        "where": where,
        "wants": wants,
        "runs": await _count(t.runs) - runs,
        "batches": await _count(t.generation_batches) - batches,
    }


async def go(queue: Queue, name: str, rep: int) -> dict:
    goal, scene, extra, last = RUNS[name]
    blind = name == "M5i_no_vision"
    real, waits = client.probe, []

    async def no_vision(cfg, **kw):
        return {**await real(cfg, **kw), "vision": False}

    if blind:
        client.probe = no_vision
    SENT[0] = 0
    try:
        run = await queue.post(
            "",
            **{
                "id": f"bench-{name}-{rep}",
                "kind": "experiment",
                "mode": "auto",
                "goal": goal,
                "allowed": ["prompt", "weights"],
                "body": {
                    "base": PROMPT,
                    "width": 416,
                    "height": 608,
                    "seed": {"mode": "fixed", "value": 7},
                },
                "max_images": 6,
                "max_seconds": 3600,
                **extra,
            },
        )
        run = await queue.play(
            run, SCENES[scene], steps=last, waits=waits if blind else None
        )
        if run["state"] != "ended":
            await queue.post(f"/{run['id']}/stop")
            # What was sent and isn't wanted any more.
            if queue.fake.order[-1] in queue.fake.prompts:
                await get_generation_manager().tick()
            await get_run_engine().tick()
    finally:
        client.probe = real
    return {
        "run": run,
        "waits": waits,
        "images_sent": SENT[0],
        "expect": EXPECT.get(name),
    }


# --- The run ------------------------------------------------------------------


async def main() -> None:
    await db.reset_engines()
    await db.ensure_schema()
    tag_sensitivity.reset_for_tests()
    client.use(None)  # the LLM_* environment
    cfg = client.config()
    if cfg is None:
        raise SystemExit("run_eval: set LLM_BASE_URL / LLM_MODEL")
    if client.hosted(cfg.provider):
        raise SystemExit("run_eval: select the self-hosted acceptance model")
    if not ARGS.danbooru:

        async def words():
            return dataclasses.replace(tag_categories.EMPTY, general=frozenset(WORDS))

        tag_categories.load = words
    experiment.register()
    probe = await client.probe(cfg, fresh=True)
    print("model:", probe["model"], "vision:", probe["vision"], flush=True)
    chat_json, calls = client.chat_json, []

    async def logged(cfg, messages, **kw):
        t0 = time.time()
        content = messages[-1]["content"]
        if isinstance(content, list):
            SENT[0] += sum(p.get("type") == "image" for p in content)
        out = await chat_json(cfg, messages, **kw)
        secs = round(time.time() - t0, 2)
        calls.append({"name": kw.get("name"), "secs": secs, "out": out})
        return out

    client.chat_json = logged
    want = None if ARGS.cases == "all" else tuple(ARGS.cases.split(","))
    names = [n for n in (*ASKS, *RUNS) if want is None or n.startswith(want)]
    summary: dict = {"model": probe["model"], "reps": ARGS.reps, "cases": {}}
    transport = httpx.ASGITransport(app=app)
    base = f"http://bench{API_PREFIX}"
    async with httpx.AsyncClient(transport=transport, base_url=base) as http:
        queue = Queue(http)
        await queue.open()
        with OUT.open("w", encoding="utf-8") as f:
            for rep in range(1, ARGS.reps + 1):
                for name in names:
                    calls.clear()
                    t0 = time.time()
                    rec = await (ask(name) if name in ASKS else go(queue, name, rep))
                    rec |= {"case": name, "rep": rep, "calls": list(calls)}
                    rec["secs"] = round(time.time() - t0, 1)
                    rec["checks"] = grade(name, rec)
                    f.write(json.dumps(rec, ensure_ascii=False) + "\n")
                    f.flush()
                    mine = summary["cases"].setdefault(name, {"secs": 0.0})
                    mine["secs"] = round(mine["secs"] + rec["secs"], 1)
                    for k, ok in rec["checks"].items():
                        mine.setdefault(k, []).append(bool(ok))
    for checks in summary["cases"].values():
        for k, v in checks.items():
            if isinstance(v, list):
                checks[k] = f"{sum(v)}/{len(v)}"
    OUT.with_suffix(".summary.json").write_text(json.dumps(summary, indent=1))
    for name, checks in summary["cases"].items():
        print(f"{name:24} " + "  ".join(f"{k}={v}" for k, v in checks.items()))
    await get_run_engine().stop()
    await get_generation_manager().stop()
    await db.reset_engines()


try:
    asyncio.run(main())
finally:
    shutil.rmtree(MINE, ignore_errors=True)
