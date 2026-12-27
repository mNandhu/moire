"""An experiment's side of the engine, with a planner that says what the test
tells it: Supervised and Auto, approval, skipping and what it may change."""

from __future__ import annotations

import asyncio

import pytest
import pytest_asyncio
import sqlalchemy as sa

from moire.database import schema as t
from moire.database.db import async_tx
from moire.services.generate.inputs import replay_body
from moire.services.generate.jobs import get_generation_manager
from moire.services.generate.runs import engine as run_engine, model, store
from moire.services.generate.runs.engine import get_run_engine
from tests.runs_kit import BODY, CKPT, announced, batches


class Script:
    """Proposes prompts in turn; anything else in ``moves`` is the move."""

    def __init__(self) -> None:
        self.moves: list = []
        self.asked: list[list[model.Step]] = []
        self.wait: asyncio.Event | None = None
        self.thinking = asyncio.Event()

    async def approve(self, asked):
        return model.Approved(plan={}, allowed=asked.allowed)

    async def next(self, run, steps):
        self.asked.append(steps)
        self.thinking.set()
        if self.wait is not None:
            await self.wait.wait()
        move = self.moves.pop(0) if self.moves else model.End()
        if isinstance(move, str):
            base = replay_body(steps[0].inputs)
            return model.Next(body={**base, "base": move}, parent=0, label=move)
        return move


@pytest_asyncio.fixture
async def script(kit, monkeypatch):
    planner = Script()
    monkeypatch.setitem(run_engine._PLANNERS, model.EXPERIMENT, planner)
    return planner


RAIN = "1girl, solo, night, rain"
SNOW = "1girl, solo, night, snow"


async def begin(kit, **kw):
    """Started, with the baseline's image made: that needs no approval."""
    run = await kit.start(
        **{
            "kind": "experiment",
            "plan": {},
            "goal": "more weather",
            "allowed": ["prompt", "weights"],
            **kw,
        }
    )
    await kit.make()
    return run


async def held(kit, script, **kw):
    script.moves = [RAIN, SNOW]
    await begin(kit, **kw)
    await get_run_engine().tick()
    assert await kit.at() == ("waiting", "approve")


async def test_supervised_holds_each_step_and_queues_nothing(kit, script):
    await held(kit, script)
    run = await kit.run()
    assert run["mode"] == "supervised"
    assert (run["images"]["used"], len(await batches())) == (1, 1)
    assert run["held"]["n"] == 1 and run["held"]["positive"] == RAIN
    assert run["held"]["before_positive"] == BODY["base"]
    assert run["checkpoint"] == CKPT
    assert [c["text"] for c in run["held"]["change"]]
    assert run["steps"][1]["state"] == "proposed"
    assert announced() == [("waiting", "approve")]
    for _ in range(3):
        await kit.turn()
    assert len(await batches()) == 1


async def test_approved_it_is_queued_once(kit, script):
    await held(kit, script)
    for r in await asyncio.gather(kit.do("steps/1/approve"), kit.do("steps/1/approve")):
        assert r["state"] == "running"
    await kit.make()
    await kit.do("steps/1/approve")
    assert await kit.states() == ["done", "done"]
    assert kit.fake.prompts[kit.fake.order[-1]]["6"]["inputs"]["text"] == RAIN
    assert (await kit.run())["images"]["used"] == 2
    await get_run_engine().tick()
    # The next one is held again: the old approval isn't for it.
    await kit.do("steps/1/approve")
    assert await kit.at() == ("waiting", "approve")
    assert (await kit.run())["held"]["n"] == 2


async def test_skipped_the_planner_is_told_and_asked_again(kit, script):
    await held(kit, script)
    await kit.do("steps/1/skip")
    await kit.do("steps/1/skip")
    await kit.do("steps/1/approve", expect=400)
    await get_run_engine().tick()
    assert [s.state for s in script.asked[-1]] == ["done", "skipped"]
    run = await kit.run()
    assert run["held"]["positive"] == SNOW and run["images"]["used"] == 1


async def test_a_skipped_change_isnt_held_again(kit, script):
    await held(kit, script)
    script.moves = [RAIN]
    await kit.do("steps/1/skip")
    await get_run_engine().tick()
    assert await kit.at() == ("paused", "stalled")
    assert await kit.states() == ["done", "skipped"]


async def test_stop_on_a_held_step(kit, script):
    await held(kit, script)
    run = await kit.do("stop")
    assert (run["state"], run["reason"], run["held"]) == ("ended", "stopped", None)
    await kit.turn()
    assert await kit.states() == ["done", "cancelled"]
    assert len(await batches()) == 1


async def test_going_auto_approves_nothing_held(kit, script):
    await held(kit, script)
    assert (await kit.do("mode", mode="auto"))["mode"] == "auto"
    await kit.turn()
    assert await kit.at() == ("waiting", "approve") and len(await batches()) == 1
    await kit.do("steps/1/approve")
    await kit.make()
    await kit.make()  # the next isn't held
    assert await kit.states() == ["done"] * 3


async def test_auto_and_back_to_supervised(kit, script):
    script.moves = [RAIN, SNOW]
    await begin(kit, mode="auto")
    await kit.make()
    await kit.do("mode", mode="supervised")
    await get_run_engine().tick()
    assert await kit.at() == ("waiting", "approve")


async def test_the_mode_changed_while_it_plans_holds_the_step(kit, script):
    script.moves, script.wait = [RAIN], asyncio.Event()
    await begin(kit, mode="auto")
    script.thinking.clear()
    pass_ = asyncio.create_task(get_run_engine().tick())
    await script.thinking.wait()
    await kit.do("mode", mode="supervised")
    script.wait.set()
    await pass_
    assert await kit.at() == ("waiting", "approve")


async def test_a_held_step_survives_a_restart(kit, script):
    await held(kit, script)
    await kit.restart()
    await kit.turn()  # connected again
    assert await kit.at() == ("waiting", "approve")
    await kit.do("steps/1/approve")
    await kit.make()
    assert await kit.states() == ["done", "done"]


async def test_the_check_runs_again_when_approved(kit, script):
    await held(kit, script)
    async with async_tx() as conn:
        await conn.execute(sa.update(t.runs).values(locks=["rain"]))
    await kit.do("steps/1/approve")
    await get_run_engine().tick()
    run = await kit.run()
    assert (run["state"], run["reason"], run["detail"]) == (
        "paused",
        "outside",
        "rain is locked",
    )
    assert run["steps"][1]["state"] == "cancelled" and len(await batches()) == 1


async def test_the_budget_is_checked_again_when_approved(kit, script):
    await held(kit, script)
    async with async_tx() as conn:
        await conn.execute(sa.update(t.runs).values(max_images=1))
    await kit.do("steps/1/approve")
    await get_run_engine().tick()
    assert await kit.at() == ("ended", "budget") and len(await batches()) == 1


@pytest.mark.parametrize(
    "text, kw",
    [
        ("1girl, solo, night", {"locks": ["fog"]}),
        ("1girl, solo, night, (fog:1.3)", {"allowed": ["prompt"]}),
        ("1girl, solo, day, rain", {}),
    ],
)
async def test_what_isnt_allowed_isnt_even_shown(kit, script, text, kw):
    script.moves = [text]
    await begin(kit, **kw)
    await get_run_engine().tick()
    assert await kit.at() == ("paused", "outside")
    assert await kit.states() == ["done"] and len(await batches()) == 1


async def test_a_body_with_anything_else_changed_is_refused(kit, script):
    script.moves = [model.Next(body={**BODY, "base": RAIN, "width": 1024}, parent=0)]
    await begin(kit, mode="auto")
    await get_run_engine().tick()
    assert await kit.at() == ("paused", "outside")


async def test_the_seed_and_the_count_are_the_runs(kit, script):
    body = {**BODY, "base": RAIN, "count": 8, "seed": {"mode": "random"}}
    script.moves = [model.Next(body=body, parent=0)]
    await begin(kit, mode="auto")
    await kit.make()
    sent = kit.fake.prompts[kit.fake.order[-1]]
    assert sent["3"]["inputs"]["seed"] == 100
    assert sent["5"]["inputs"]["batch_size"] == 1


async def test_a_stop_cancels_a_planner_at_work(kit, script):
    script.moves, script.wait = [RAIN], asyncio.Event()
    await begin(kit, mode="auto")
    script.thinking.clear()
    pass_ = asyncio.create_task(get_run_engine().tick())
    await script.thinking.wait()
    run = await asyncio.wait_for(kit.do("stop"), 5)
    await pass_
    assert (run["state"], run["reason"]) == ("ended", "stopped")
    assert len(await batches()) == 1


async def test_waits_pauses_and_ends_are_the_planners_to_ask(kit, script):
    script.moves = [
        model.Wait("unsure", "Which is foggier?", notes={0: {"read": 1}}),
    ]
    await begin(kit)
    await get_run_engine().tick()
    run = await kit.run()
    assert (run["state"], run["reason"], run["detail"]) == (
        "waiting",
        "unsure",
        "Which is foggier?",
    )
    assert run["steps"][0]["data"]["read"] == 1


async def test_a_planner_that_breaks_ends_the_run(kit, script):
    script.moves = [model.Next(body={}, parent=0)]

    async def broken(run, steps):
        raise RuntimeError("no")

    script.next = broken
    await begin(kit)
    await get_run_engine().tick()
    assert await kit.at() == ("ended", "error")
    assert announced() == [("ended", "error")]


async def test_a_sweep_has_no_mode(kit):
    await kit.start()
    assert (await kit.run())["mode"] is None
    await kit.do("mode", expect=400, mode="auto")


async def test_supervised_chosen_just_before_the_reservation_holds_it(
    kit, script, monkeypatch
):
    script.moves = [RAIN]
    await begin(kit, mode="auto")
    m = get_generation_manager()
    real = m.queue_step

    async def late(*args):
        await kit.do("mode", mode="supervised")
        return await real(*args)

    monkeypatch.setattr(m, "queue_step", late)
    await get_run_engine().tick()
    assert len(await batches()) == 1
    script.moves = [RAIN]
    await get_run_engine().tick()
    assert await kit.at() == ("waiting", "approve")


async def test_a_mode_change_keeps_an_approval(kit, script):
    await held(kit, script)
    await kit.do("steps/1/approve")
    await kit.do("mode", mode="auto")
    await kit.do("mode", mode="supervised")
    await kit.make()
    assert await kit.states() == ["done", "done"]


async def test_the_time_ends_a_planner_at_work(kit, script):
    script.moves, script.wait = [RAIN], asyncio.Event()
    await begin(kit, mode="auto")
    async with async_tx() as conn:
        await conn.execute(sa.update(t.runs).values(seconds_used=599.9))
    await asyncio.wait_for(get_run_engine().tick(), 5)
    await get_run_engine().tick()
    assert await kit.at() == ("ended", "time")


@pytest.mark.parametrize("what", ["several", "unresolved", "cancelled"])
async def test_a_mode_change_doesnt_lose_a_pause(kit, script, monkeypatch, what):
    """What came of a step is written once, so its pause has one chance."""
    script.moves = [RAIN, SNOW]
    await begin(kit, mode="auto")
    await kit.turn()
    pid, m = kit.fake.order[-1], get_generation_manager()
    if what == "several":
        kit.fake.finish(pid, images=2)
        await m.tick()
    else:
        r = t.generation_requests
        error = {"type": "unresolved", "message": "?"} if what == "unresolved" else None
        kit.fake.pending.remove(pid)
        async with async_tx() as conn:
            await conn.execute(
                sa.update(r)
                .where(r.c.prompt_id == pid)
                .values(state="lost" if error else "cancelled", error=error)
            )
    real = store.settle

    async def settle(*args, **kw):
        await store.set_mode("run-00001", "supervised")
        await real(*args, **kw)

    monkeypatch.setattr(store, "settle", settle)
    await get_run_engine().tick()
    assert (await kit.at())[0] == "paused"


async def test_a_late_plan_cannot_replace_the_users_choice(kit, script, monkeypatch):
    await begin(kit, mode="auto")
    script.moves = [RAIN]
    await kit.make()
    engine = get_run_engine()
    ask = engine._ask

    async def late(run, steps):
        move = await ask(run, steps)
        await kit.do("best", step=1)
        return move

    script.moves = [model.Again(progress={"best": 0}, notes={1: {"stale": True}})]
    monkeypatch.setattr(engine, "_ask", late)
    await engine.tick()
    run = await kit.run()
    assert run["best"] == 1
    assert "stale" not in run["steps"][1]["data"]


async def test_held_text_matches_the_graph_with_text_loras(kit, script, monkeypatch):
    from moire.services.generate import builtin_generator

    slots = builtin_generator._SLOTS
    monkeypatch.delitem(slots, "lora_model")
    monkeypatch.delitem(slots, "lora_clip")
    monkeypatch.setitem(slots, "lora_text", True)
    script.moves = [
        model.Next(
            body={
                **BODY,
                "base": RAIN,
                "loras": [{"name": "fog.safetensors", "strength": 0.8}],
            },
            parent=0,
        )
    ]
    await begin(
        kit, body={**BODY, "loras": [{"name": "fog.safetensors", "strength": 0.8}]}
    )
    await get_run_engine().tick()
    run = await kit.run()
    assert run["held"] is not None
    await kit.do("steps/1/approve")
    await kit.make()
    sent = kit.fake.prompts[kit.fake.order[-1]]
    assert run["held"]["positive"] == sent["6"]["inputs"]["text"]
    assert run["held"]["negative"] == sent["7"]["inputs"]["text"]
    assert "<lora:fog.safetensors:0.8>" in run["held"]["positive"]


@pytest.mark.parametrize("negative", ["fog", "", "(mist:1.1)"])
async def test_the_full_negative_can_be_locked(kit, script, negative):
    body = {**BODY, "negative_base": "mist"}
    script.moves = [model.Next(body={**body, "negative_base": negative}, parent=0)]
    run = await begin(kit, body=body, lock_negative=True)
    assert run["lock_negative"] is True
    await get_run_engine().tick()
    assert await kit.at() == ("paused", "outside")
    assert await kit.states() == ["done"]


async def test_the_negative_lock_includes_preset_tags(kit, script):
    prompt = {"kind": "text", "role": "prompt", "text": BODY["base"]}
    negative = {"kind": "text", "role": "negative", "text": "mist"}
    preset = {"kind": "text", "role": "preset", "text": "rain"}
    body = {**BODY, "positive": [prompt], "negative": [negative]}
    script.moves = [model.Next(body={**body, "negative": [negative, preset]}, parent=0)]
    await begin(kit, body=body, lock_negative=True)
    await get_run_engine().tick()
    assert (await kit.run())["detail"] == "The negative prompt is locked"
