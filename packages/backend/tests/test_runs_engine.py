"""The run engine against a fake ComfyUI: what is reserved, sent, settled and
stopped, at every point a run can be cut."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from unittest.mock import Mock

import pytest
import sqlalchemy as sa

from moire.database import schema as t
from moire.database.db import async_conn, async_tx
from moire.services.generate import jobs as generation_jobs
from moire.services.generate.jobs import get_generation_manager
from moire.services.generate.runs import engine as run_engine, model, store
from moire.services.generate.runs.engine import get_run_engine
from tests.runs_kit import BODY, OUT, announced, batches


# --- One step after another ---------------------------------------------------


async def test_a_sweep_makes_its_baseline_and_values_one_at_a_time(kit):
    run = await kit.start()
    assert (run["state"], run["images"]) == ("running", {"used": 0, "cap": 10})
    assert await batches() == []  # queued by the loop, in the reservation
    await kit.make()
    await kit.make()
    await kit.make()
    await kit.turn()
    run = await kit.run()
    assert (run["state"], run["reason"]) == ("waiting", "pick")
    assert run["images"]["used"] == 3
    assert [(s["state"], s["width"], s["height"]) for s in run["steps"]] == [
        ("done", 832, 1216)
    ] * 3
    assert all(s["thumb_url"] and s["seconds"] == 12.5 for s in run["steps"])
    assert [s["baseline"] for s in run["steps"]] == [True, False, False]
    graphs = [kit.fake.prompts[p] for p in kit.fake.order[-3:]]
    assert [g["3"]["inputs"]["cfg"] for g in graphs] == [6, 4, 8]
    assert {g["3"]["inputs"]["seed"] for g in graphs} == {100}
    assert {g["6"]["inputs"]["text"] for g in graphs} == {BODY["base"]}
    assert announced() == [("waiting", "pick")]
    assert announced("generate") == []


async def test_a_random_seed_is_settled_once(kit):
    run = await kit.start(body={**BODY, "seed": {"mode": "random"}})
    await kit.make()
    await kit.make()
    seeds = [kit.fake.prompts[p]["3"]["inputs"]["seed"] for p in kit.fake.order[-2:]]
    assert seeds == [run["seed"]] * 2


async def test_a_batch_names_its_run_from_the_insert_and_isnt_replayed(kit):
    await kit.start()
    await get_run_engine().tick()
    (batch,) = await batches()
    assert batch["inputs"]["run"] == {"id": "run-00001", "step": 0}
    assert (await kit.run())["steps"][0]["batch_id"] == batch["_id"]
    assert len(kit.fake.order) == 1  # the test run: not sent yet
    # Queue again makes a plain batch, whatever the run does.
    r = await kit.client.post(f"/generate/batches/{batch['_id']}/requeue")
    assert r.status_code == 200, r.text
    again = (await batches())[-1]
    assert again["inputs"].get("run") is None
    assert (await kit.run())["images"]["used"] == 1


async def test_the_same_start_twice_is_one_run(kit):
    results = await asyncio.gather(kit.start(), kit.start())
    assert {r["id"] for r in results} == {"run-00001"}
    async with async_conn() as conn:
        n = (
            await conn.execute(sa.select(sa.func.count()).select_from(t.runs))
        ).scalar()
    assert n == 1
    await kit.make()
    await kit.start()
    assert len(await batches()) == 1


async def test_a_second_run_is_told_which_is_active(kit):
    await kit.start()
    r = await kit.start("run-00002", expect=409)
    assert r["active"] == "run-00001"
    assert (await kit.client.get("/generate/runs/active")).json()["id"] == "run-00001"
    await kit.do("stop")
    assert (await kit.client.get("/generate/runs/active")).json() is None
    await kit.start("run-00002")


async def test_two_starts_at_once_make_one_run(kit):
    rs = await asyncio.gather(
        *(
            kit.client.post(
                "/generate/runs",
                json={
                    "id": f"run-0000{i}",
                    "kind": "sweep",
                    "body": BODY,
                    "plan": {"stages": [{"setting": "cfg", "values": [4]}]},
                    "max_images": 5,
                    "max_seconds": 60,
                },
            )
            for i in (1, 2)
        )
    )
    assert sorted(r.status_code for r in rs) == [200, 409]


# --- The budget ---------------------------------------------------------------


async def test_the_cap_ends_a_stage_early(kit):
    await kit.start(max_images=2)
    await kit.make()
    await kit.make()
    await kit.turn()
    assert await kit.at() == ("ended", "budget")
    assert len(await batches()) == 2
    assert announced() == [("ended", "budget")]
    # What there is can still be picked, and is all that is.
    run = await kit.run()
    assert [s["value"] for s in run["pick"]["steps"]] == [6, 4]
    assert (run["pick"]["next"], run["pick"]["closer"]) == (None, {})


async def test_the_cap_on_the_last_image_still_asks_for_the_pick(kit):
    await kit.start(max_images=3)
    for _ in range(3):
        await kit.make()
    await kit.turn()
    assert await kit.at() == ("waiting", "pick")
    await kit.do("pick", expect=400, stage=0, step=1, then="closer")
    await kit.do("pick", stage=0, step=1, then="finish")
    assert await kit.at() == ("ended", "finished")


async def test_time_up_queues_nothing_more(kit):
    await kit.start(max_seconds=100)
    await kit.make()
    await kit.turn()
    async with async_tx() as conn:
        await conn.execute(sa.update(t.runs).values(seconds_used=100))
    n = len(await batches())
    await kit.scan(kit.fake.finish(kit.fake.order[-1]))
    await get_generation_manager().tick()
    await kit.turn()
    assert await kit.at() == ("ended", "time")
    assert len(await batches()) == n


async def test_the_reservation_itself_holds_the_budget(kit):
    """Whatever the loop believed when it decided."""
    await kit.start(max_images=1)
    await kit.make()
    run = await store.get("run-00001")
    if run.state != "running":
        async with async_tx() as conn:
            await conn.execute(sa.update(t.runs).values(state="running", clock_at=0.0))
        run = await store.get("run-00001")
    step = model.Step(9, "", 0, {})
    for change, why in (
        ({}, "budget"),
        ({"max_images": 5, "max_seconds": 0}, "time"),
        ({"rev": 99}, "state"),
    ):
        async with async_tx() as conn:
            if change:
                await conn.execute(sa.update(t.runs).values(**change))
        with pytest.raises(store.NotReserved) as e:
            async with async_tx() as conn:
                await store.reserve(conn, run, step, 1)
        assert e.value.why == why


async def test_only_running_time_counts(kit):
    await kit.start()
    await kit.do("pause")
    async with async_tx() as conn:
        await conn.execute(sa.update(t.runs).values(seconds_used=5))
    assert (await store.get("run-00001")).seconds() == 5


# --- Stop ---------------------------------------------------------------------


async def test_stop_before_anything_is_queued(kit):
    await kit.start()
    run = await kit.do("stop")
    assert (run["state"], run["reason"]) == ("ended", "stopped")
    await kit.turn()
    assert await batches() == []
    assert announced() == []  # who stopped it knows


async def test_stop_takes_back_a_step_not_sent(kit):
    await kit.start()
    await get_run_engine().tick()
    run = await kit.do("stop")
    assert (run["state"], run["images"]["used"]) == ("ended", 0)
    assert run["steps"][0]["state"] == "cancelled"
    await kit.turn()
    assert await batches() == [] and len(kit.fake.order) == 1


async def test_stop_while_the_step_is_being_inserted(kit, monkeypatch):
    """The Stop is written first: the reservation then undoes the batch."""
    await kit.start()
    m = get_generation_manager()
    real = m.queue_step

    async def late(*args):
        await store.move("run-00001", ("running",), "stopping")
        return await real(*args)

    monkeypatch.setattr(m, "queue_step", late)
    await get_run_engine().tick()
    assert await batches() == []
    await get_run_engine().tick()
    assert await kit.at() == ("ended", "stopped")


async def test_stop_between_the_queue_and_comfyui(kit, monkeypatch):
    """The manager picked the step up to send it as the user pressed Stop."""
    await kit.start()
    await get_run_engine().tick()
    m = get_generation_manager()
    real = m._claim

    async def late(*args):
        await store.move("run-00001", ("running",), "stopping")
        return await real(*args)

    monkeypatch.setattr(m, "_claim", late)
    await m.tick()
    assert len(kit.fake.order) == 1
    await get_run_engine().tick()
    assert await kit.at() == ("ended", "stopped")


async def test_stop_takes_a_waiting_job_out_of_comfyui(kit):
    await kit.start()
    await kit.turn()
    pid = kit.fake.order[-1]
    run = await kit.do("stop")
    assert kit.fake.deleted == [pid]
    assert (run["state"], run["images"]["used"]) == ("ended", 1)


async def test_stop_interrupts_and_waits_for_it_to_end(kit):
    await kit.start()
    await kit.turn()
    pid = kit.fake.order[-1]
    kit.fake.start(pid)
    await get_generation_manager().tick()
    run = await kit.do("stop")
    assert run["state"] == "stopping" and kit.fake.interrupted == [pid]
    kit.fake.running.remove(pid)
    kit.fake.history[pid] = {
        "outputs": {},
        "status": {"status_str": "error", "messages": [["execution_interrupted", {}]]},
    }
    await get_generation_manager().tick()
    await get_run_engine().tick()
    assert await kit.at() == ("ended", "stopped")
    assert await kit.states() == ["cancelled"]


async def test_stop_as_the_image_was_finished_keeps_it(kit):
    await kit.start()
    await kit.turn()
    paths = kit.fake.finish(kit.fake.order[-1])
    await kit.do("stop")
    await get_generation_manager().tick()
    await kit.scan(paths)
    await get_run_engine().tick()
    assert await kit.at() == ("ended", "stopped")
    assert await kit.states() == ["done"]


async def test_stop_doesnt_wait_for_the_library(kit):
    await kit.start()
    await kit.turn()
    paths = kit.fake.finish(kit.fake.order[-1])
    await get_generation_manager().tick()
    await get_run_engine().tick()
    run = await kit.do("stop")
    assert (run["state"], run["unstopped"]) == ("ended", None)
    await kit.scan(paths)
    await get_run_engine().tick()
    assert await kit.states() == ["done"]


async def test_a_step_cancelled_before_it_was_sent_costs_nothing(kit):
    """Only then does its batch go: one sent keeps it, and its cost."""
    await kit.start()
    await get_run_engine().tick()
    (batch,) = await batches()
    await kit.client.post(f"/generate/batches/{batch['_id']}/cancel")
    assert await batches() == []
    await get_run_engine().tick()
    assert await kit.at() == ("paused", "user")
    assert (await kit.run())["images"]["used"] == 0


async def test_stop_with_comfyui_gone_names_the_job(kit, monkeypatch):
    await kit.start()
    await kit.turn()
    kit.fake.up = False
    await get_generation_manager().tick()
    assert (await kit.do("stop"))["state"] == "stopping"
    monkeypatch.setattr(run_engine, "STOP_SECONDS", 0)
    await get_run_engine().tick()
    run = await kit.run()
    assert (run["state"], run["reason"]) == ("ended", "stopped")
    assert run["unstopped"] == {"n": 0, "batch_id": run["steps"][0]["batch_id"]}
    assert announced() == [("ended", "stopped")]
    # Back again, it is still stopped.
    monkeypatch.setattr(run_engine, "HALT_EVERY", 0)
    kit.fake.up = True
    await get_generation_manager().tick()
    await get_run_engine().tick()
    await get_run_engine().tick()
    run = await kit.run()
    assert run["unstopped"] is None and kit.fake.deleted


async def test_a_stopped_run_stays_stopped(kit):
    await kit.start()
    await kit.do("stop")
    await kit.do("stop")
    await kit.do("resume", expect=400)
    await kit.do("pause", expect=400)
    assert await kit.at() == ("ended", "stopped")


# --- Pause and resume ---------------------------------------------------------


async def test_a_pause_lets_the_job_finish_and_resume_goes_on(kit):
    await kit.start()
    await kit.turn()
    await kit.do("pause")
    await kit.scan(kit.fake.finish(kit.fake.order[-1]))
    await get_generation_manager().tick()
    for _ in range(3):
        await kit.turn()
    assert await kit.states() == ["done"] and await kit.at() == ("paused", "user")
    await kit.do("resume")
    await kit.make()
    assert await kit.states() == ["done", "done"]


async def test_a_pause_takes_back_a_step_not_sent(kit):
    await kit.start()
    await get_run_engine().tick()
    await kit.do("pause")
    await kit.turn()
    run = await kit.run()
    assert await batches() == [] and run["images"]["used"] == 0
    await kit.do("resume")
    await kit.make()
    assert await kit.states() == ["cancelled", "done"]


async def test_cancelling_its_image_in_the_queue_pauses_the_run(kit):
    await kit.start()
    await kit.make()
    await kit.turn()
    batch = (await batches())[-1]
    await kit.client.post(f"/generate/batches/{batch['_id']}/cancel")
    await kit.turn()
    assert await kit.at() == ("paused", "user")
    assert (await kit.run())["images"]["used"] == 2


async def test_comfyui_gone_for_a_while_pauses(kit, monkeypatch):
    await kit.start()
    await kit.make()
    kit.fake.up = False
    await get_generation_manager().tick()
    await get_run_engine().tick()
    assert (await kit.at())[0] == "running"  # it can be back in a moment
    monkeypatch.setattr(run_engine, "DOWN_SECONDS", 0)
    await get_run_engine().tick()
    assert await kit.at() == ("paused", "comfyui")
    await kit.do("resume", expect=503)


# --- Restart ------------------------------------------------------------------


async def test_restart_with_a_step_reserved_but_not_sent(kit):
    await kit.start()
    await get_run_engine().tick()
    await kit.restart()
    assert await kit.at() == ("paused", "restart")
    assert announced() == [("paused", "restart")]
    await kit.turn()
    assert len(kit.fake.order) == 1 and await batches() == []
    await kit.do("resume")
    await kit.make()
    assert (await kit.run())["images"]["used"] == 1


async def test_a_run_that_cant_be_read_is_paused_all_the_same(kit, monkeypatch):
    await kit.start()
    with monkeypatch.context() as m:
        m.setattr(store, "_run", Mock(side_effect=KeyError("plan")))
        assert await store.recover() == []
    assert await kit.at() == ("paused", "restart")


async def test_restart_with_the_job_in_comfyui_finds_it(kit):
    await kit.start()
    await kit.turn()
    pid = kit.fake.order[-1]
    await kit.restart()
    await kit.turn()
    assert await kit.states() == ["queued"]
    await kit.scan(kit.fake.finish(pid))
    await kit.turn()
    await get_run_engine().tick()
    assert await kit.states() == ["done"]
    assert await kit.at() == ("paused", "restart")
    assert kit.fake.order[-1] == pid
    await kit.do("resume")
    await kit.make()
    assert (await kit.run())["images"]["used"] == 2


async def test_restart_between_the_send_and_its_answer(kit, monkeypatch):
    """ComfyUI took it, the server died before it heard so: it is found by
    the id it was sent under."""
    await kit.start()
    await get_run_engine().tick()
    m = get_generation_manager()
    real = m.client.queue_prompt

    async def cut(*args):
        await real(*args)
        raise asyncio.CancelledError

    monkeypatch.setattr(m.client, "queue_prompt", cut)
    with pytest.raises(asyncio.CancelledError):
        await m.tick()
    sent = len(kit.fake.order)
    await kit.restart()
    await kit.scan(kit.fake.finish(kit.fake.order[-1]))
    await kit.turn()  # found
    await kit.turn()
    await get_run_engine().tick()
    assert await kit.states() == ["done"] and len(kit.fake.order) == sent


async def test_restart_before_the_send_leaves_it_unresolved(kit, monkeypatch):
    """Marked as sent, never sent: counted, and not made again unasked."""
    monkeypatch.setattr(generation_jobs, "UNSURE_SECONDS", 0)
    await kit.start()
    await get_run_engine().tick()
    m = get_generation_manager()

    async def cut(*args):
        raise asyncio.CancelledError

    monkeypatch.setattr(m.client, "queue_prompt", cut)
    with pytest.raises(asyncio.CancelledError):
        await m.tick()
    await kit.restart()
    for _ in range(3):
        await kit.turn()
    run = await kit.run()
    assert (run["steps"][0]["state"], run["images"]["used"]) == ("failed", 1)
    assert run["steps"][0]["error"] == generation_jobs.UNRESOLVED
    assert (run["state"], run["reason"]) == ("paused", "comfyui")
    assert run["detail"] == generation_jobs.UNRESOLVED


async def test_restart_with_the_image_made_but_not_in_the_library(kit):
    await kit.start()
    await kit.turn()
    paths = kit.fake.finish(kit.fake.order[-1])
    await get_generation_manager().tick()
    await get_run_engine().tick()
    assert await kit.states() == ["made"]
    await kit.restart()
    await kit.turn()
    await kit.scan(paths)
    await kit.turn()
    assert await kit.states() == ["done"]


async def test_restart_while_stopping_ends_it(kit):
    await kit.start()
    await kit.turn()
    kit.fake.up = False
    await get_generation_manager().tick()
    await kit.do("stop")
    kit.fake.up = True
    await kit.restart()
    await kit.turn()
    await kit.turn()
    assert await kit.at() == ("ended", "stopped") and kit.fake.deleted


async def test_an_older_comfyui_that_names_prompts_itself(kit):
    kit.fake.old = True
    await kit.start()
    await kit.make()
    assert await kit.states() == ["done"]


# --- What goes wrong ----------------------------------------------------------

REJECTION = {"error": {"message": "Prompt outputs failed validation"}}


async def test_a_rejected_graph_costs_nothing_and_two_pause(kit):
    await kit.start()
    for _ in range(2):
        kit.fake.reject_next = dict(REJECTION)
        await kit.turn()
    await kit.turn()
    run = await kit.run()
    assert (run["state"], run["reason"]) == ("paused", "failures")
    assert [s["state"] for s in run["steps"]] == ["failed", "failed"]
    assert run["images"]["used"] == 0 and "validation" in run["detail"]
    assert announced() == [("paused", "failures")]
    # Resumed, what failed has another try.
    await kit.do("resume")
    await kit.make()
    assert (await kit.states())[-1] == "done"


async def test_two_failures_in_a_row_pause_and_count(kit):
    await kit.start(plan={"stages": [{"setting": "cfg", "values": [4, 5, 7, 8]}]})
    await kit.make()
    for _ in range(2):
        await kit.turn()
        kit.fake.fail(kit.fake.order[-1])
        await get_generation_manager().tick()
        await get_run_engine().tick()
    await kit.turn()
    run = await kit.run()
    assert (run["state"], run["reason"]) == ("paused", "failures")
    assert run["images"]["used"] == 3
    assert run["steps"][-1]["error"] == "CUDA out of memory"


async def test_an_image_deleted_before_it_is_read_says_so(kit, monkeypatch):
    await kit.start()
    monkeypatch.setattr(run_engine, "ARRIVE_SECONDS", 0)
    await kit.make(scan=False)
    run = await kit.run()
    assert run["steps"][0]["state"] == "missing"
    assert run["steps"][0]["error"]
    assert run["steps"][0]["thumb_url"] is None


async def test_an_image_hidden_before_it_is_read_says_so(kit):
    await kit.start()
    await kit.turn()
    paths = kit.fake.finish(kit.fake.order[-1])
    await get_generation_manager().tick()
    await kit.scan(paths, quarantined=True)
    await get_run_engine().tick()
    run = await kit.run()
    assert run["steps"][0]["state"] == "hidden"
    assert run["steps"][0]["thumb_url"] is None


async def test_an_image_hidden_later_says_so_when_looked_at(kit):
    await kit.start()
    await kit.make()
    image = (await kit.run())["steps"][0]["image_id"]
    await kit.client.post(f"/images/{image}/quarantine", json={"quarantined": True})
    assert await kit.states() == ["hidden"]


async def test_several_images_from_one_request_all_count(kit):
    await kit.start()
    await kit.make(images=3)
    await kit.turn()
    run = await kit.run()
    assert run["images"]["used"] == 3 and len(run["steps"]) == 1
    assert (run["state"], run["reason"]) == ("paused", "outside")
    assert run["detail"] == "Its workflow made 3 images at once"


async def test_a_workflow_edited_mid_run_pauses(kit, monkeypatch):
    await kit.start()
    await kit.make()
    monkeypatch.setattr(store, "graph_hash", lambda gen: "another")
    await kit.turn()
    assert await kit.at() == ("paused", "outside")


# --- What Start refuses -------------------------------------------------------


async def test_start_refuses_a_private_turn(kit):
    r = await kit.start(expect=400, private=True)
    assert "private" in r["detail"]


async def test_start_refuses_a_private_draft(kit):
    r = await kit.start(expect=400, body={**BODY, "private": True})
    assert "private" in r["detail"]


@pytest.mark.parametrize(
    "bad",
    [
        {"max_images": 0},
        {"max_images": 1000},
        {"max_seconds": 0},
        {"id": "x"},
        {"thread": "no"},
        {"kind": "experiment"},  # no planner in this build
        {"plan": {}},
    ],
)
async def test_start_refuses(kit, bad):
    body = {
        "id": "run-00001",
        "kind": "sweep",
        "body": BODY,
        "plan": {"stages": [{"setting": "cfg", "values": [4]}]},
        "max_images": 5,
        "max_seconds": 60,
        **bad,
    }
    r = await kit.client.post("/generate/runs", json=body)
    assert r.status_code == 400, r.text
    assert await batches() == []


async def test_start_refuses_without_comfyui(kit):
    kit.fake.up = False
    await kit.start(expect=503)


async def test_start_refuses_a_workflow_making_several(kit, monkeypatch):
    # Its test run returned two.
    async with async_tx() as conn:
        (req,) = (await conn.execute(sa.select(t.generation_requests.c._id))).scalars()
        await conn.execute(
            sa.insert(t.generation_outputs).values(
                request_id=req, idx=1, image_id=f"{OUT}:other.png", filename="other.png"
            )
        )
    r = await kit.start(expect=400)
    assert r["detail"] == "This workflow makes 2 images each time"


# --- Starting from an image ---------------------------------------------------


async def _image(kit, count=1, **body):
    r = await kit.client.post(
        "/generate/batches",
        json={**BODY, "count": count, "per_request": count, **body},
    )
    assert r.status_code == 200, r.text
    ids = await kit.scan(kit.fake.finish(kit.fake.order[-1]))
    await get_generation_manager().tick()
    return ids[0]


async def test_the_same_image_alone_is_the_baseline(kit):
    image = await _image(kit)
    run = await kit.start(image=image)
    assert [(s["state"], s["image_id"], s["images"]) for s in run["steps"]] == [
        ("done", image, 0)
    ]
    await kit.make()
    assert (await kit.run())["images"]["used"] == 1


@pytest.mark.parametrize(
    "made, started",
    [
        ({"count": 2}, {}),
        ({}, {"base": "1girl, day"}),
        ({}, {"sampling": {**BODY["sampling"], "cfg": 5}}),
        ({}, {"seed": {"mode": "fixed", "value": 7}}),
    ],
)
async def test_another_image_isnt(kit, made, started):
    image = await _image(kit, **made)
    run = await kit.start(image=image, body={**BODY, **started})
    assert run["steps"] == []


async def test_an_image_alone_gives_a_random_start_its_seed(kit):
    image = await _image(kit)
    run = await kit.start(image=image, body={**BODY, "seed": {"mode": "random"}})
    assert run["seed"] == 100 and len(run["steps"]) == 1


# --- Batches of a run ---------------------------------------------------------


async def test_retries_wait_for_the_run_to_end(kit):
    await kit.start()
    await kit.turn()
    kit.fake.fail(kit.fake.order[-1])
    await get_generation_manager().tick()
    batch = (await batches())[-1]
    url = f"/generate/batches/{batch['_id']}"
    req = (await kit.client.get(url)).json()["requests"][0]["_id"]
    for path in (f"/requests/{req}/retry", "/retry-failed", "/clear-failed"):
        r = await kit.client.post(url + path, json={})
        assert r.status_code == 400, (path, r.text)
        assert "hasn't ended" in r.json()["detail"]
    await kit.do("stop")
    r = await kit.client.post(f"{url}/requests/{req}/retry", json={})
    assert r.status_code == 200, r.text
    await get_generation_manager().tick()
    assert len(kit.fake.order) == 3
    assert (await kit.run())["images"]["used"] == 1


async def test_no_image_of_a_run_is_checked_and_each_is_marked(kit, monkeypatch):
    from moire.services.llm import auto

    asked = []

    async def queue(ids, **kw):
        asked.append(ids)

    monkeypatch.setattr(auto, "queue", queue)
    await kit.start()
    await kit.make()
    assert asked == []
    async with async_conn() as conn:
        kept = list((await conn.execute(sa.select(t.run_images))).scalars())
    assert kept == [(await kit.run())["steps"][0]["image_id"]]


async def test_steps_outlive_their_batches(kit):
    await kit.start()
    await kit.make()
    batch = (await batches())[-1]
    async with async_tx() as conn:
        await conn.execute(
            sa.delete(t.generation_batches).where(
                t.generation_batches.c._id == batch["_id"]
            )
        )
    step = (await kit.run())["steps"][0]
    assert step["state"] == "done" and step["image_id"]


# --- Conversations ------------------------------------------------------------

KEY = "thread-00001"


async def test_a_conversations_runs_are_listed(kit):
    await kit.start(thread=KEY)
    listed = (await kit.client.get("/generate/runs", params={"thread": KEY})).json()
    assert [r["id"] for r in listed] == ["run-00001"]


@pytest.mark.parametrize("active", [True, False])
async def test_run_disappears_while_reading_collection(kit, monkeypatch, active):
    await kit.start(thread=KEY)

    async def gone(_run_id):
        raise store.NotFound("No such run")

    monkeypatch.setattr(get_run_engine(), "view", gone)
    path = "/generate/runs/active" if active else f"/generate/runs?thread={KEY}"
    answer = await kit.client.get(path)
    assert answer.status_code == 200
    assert answer.json() == (None if active else [])


async def test_deleting_a_conversation_stops_and_deletes_its_run(kit):
    await kit.start(thread=KEY)
    await kit.make()
    await kit.turn()
    pid = kit.fake.order[-1]
    r = await kit.client.delete(f"/llm/conversations/{KEY}")
    assert r.status_code == 200, r.text
    assert (await kit.client.get("/generate/runs/run-00001")).status_code == 404
    assert (await kit.client.get("/generate/runs/active")).json() is None
    await get_run_engine().tick()
    await get_run_engine().tick()
    assert kit.fake.deleted == [pid]
    async with async_conn() as conn:
        assert (await conn.execute(sa.select(t.runs))).first() is None
        assert (await conn.execute(sa.select(t.run_steps))).first() is None
        images = (await conn.execute(sa.select(t.images.c._id))).all()
    assert len(images) == 2  # the test's and the baseline's stay
    await kit.start("run-00002", expect=400, thread=KEY)


async def test_deleting_one_with_an_ended_run_deletes_it_at_once(kit):
    await kit.start(thread=KEY)
    await kit.make()
    await kit.do("stop")
    await kit.client.delete(f"/llm/conversations/{KEY}")
    async with async_conn() as conn:
        assert (await conn.execute(sa.select(t.runs))).first() is None


# --- Both loops at once -------------------------------------------------------


async def test_the_loops_together_make_each_step_once(kit):
    """The run's loop, the manager's and the user's own batch, unscripted."""
    m, engine = get_generation_manager(), get_run_engine()
    m.transport = kit.fake.transport(latency=0.002)
    m.ws_connect = kit.fake.connect
    old = m.client
    m.start()
    for _ in range(1000):
        if m.client is not None and m.client is not old and m.connected:
            break
        await asyncio.sleep(0.001)
    m.interval = m.idle_interval = engine.interval = 0.005
    engine.start()
    await kit.start()
    r = await kit.client.post("/generate/batches", json={"base": "x", "count": 2})
    assert r.status_code == 200, r.text
    for _ in range(800):
        await asyncio.sleep(0.005)
        if kit.fake.pending:
            await kit.scan(kit.fake.finish(kit.fake.pending[0]))
        if (await kit.at())[0] == "waiting":
            break
    run = await kit.run()
    assert (run["state"], run["reason"]) == ("waiting", "pick")
    assert [s["state"] for s in run["steps"]] == ["done"] * 3
    assert run["images"]["used"] == 3 and len(await batches()) == 4


async def test_an_image_batch_needs_a_test_of_this_graph(kit):
    from moire.services.generate import builtin_generator
    from moire.services.generate.runs.single import one_image

    graph = builtin_generator.graph()
    graph["10"] = {
        "class_type": "ImageBatch",
        "inputs": {"image1": ["8", 0], "image2": ["8", 0]},
    }
    graph["9"]["inputs"]["images"] = ["10", 0]
    gen = {"_id": "untested", "graph": graph, "slots": builtin_generator.slots()}
    assert (
        await one_image(gen)
        == "Test this workflow again to see how many images it makes"
    )


async def test_single_output_through_detailer_and_upscale(kit):
    from moire.services.generate.runs.single import one_image

    graph = json.loads(
        (Path(__file__).parent / "fixtures" / "graph_hires_detailer.json").read_text()
    )
    gen = {
        "_id": "untested",
        "graph": graph,
        "slots": {"batch_size": ["25", "batch_size"]},
    }
    assert await one_image(gen) is None


async def test_a_remote_output_download_resumes_after_restart(
    kit, tmp_path, monkeypatch
):
    async with async_tx() as conn:
        await conn.execute(
            sa.insert(t.libraries).values(_id=OUT, path=str(tmp_path), name="Output")
        )
    await kit.start()
    await kit.turn()
    (path,) = kit.fake.finish(kit.fake.order[-1], images=1)
    manager = get_generation_manager()
    view = manager.client.view

    async def crash(subfolder, filename):
        raise asyncio.CancelledError

    monkeypatch.setattr(manager.client, "view", crash)
    with pytest.raises(asyncio.CancelledError):
        await manager.tick()
    assert not (tmp_path / path).exists()
    monkeypatch.setattr(manager.client, "view", view)
    await kit.restart()
    await get_generation_manager().tick()
    assert (tmp_path / path).is_file()


async def test_a_known_private_batch_cannot_plan_or_start_a_run(kit):
    image = await _image(
        kit,
        positive=[{"kind": "text", "role": "prompt", "text": "fog"}],
        private=True,
    )
    plan = await kit.client.post(
        "/generate/runs/plan", json={"body": BODY, "image": image}
    )
    assert plan.status_code == 400
    assert "private" in (await kit.start(image=image, expect=400))["detail"]
