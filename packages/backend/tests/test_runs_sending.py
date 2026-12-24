"""Between a run and ComfyUI: what a Stop, a clock, an edit or a lost answer
does to a step about to be sent, just sent, or never heard of again."""

from __future__ import annotations

import asyncio

import httpx
import pytest
import sqlalchemy as sa
from sqlalchemy.dialects import sqlite

from moire.database import schema as t
from moire.database.db import async_conn, async_tx
from moire.services.generate import jobs as generation_jobs
from moire.services.generate.generators_store import load_generator
from moire.services.generate.jobs import get_generation_manager
from moire.services.generate.runs import engine as run_engine, single, store
from moire.services.generate.runs.engine import get_run_engine
from moire.services.tags import index as tag_index
from tests.runs_kit import BODY, OUT, batches


async def reserved(kit, **kw):
    """A run with its first step queued here, not sent."""
    await kit.start(**kw)
    await get_run_engine().tick()
    assert len(await batches()) == 1


async def used(seconds: float) -> None:
    async with async_tx() as conn:
        await conn.execute(sa.update(t.runs).values(seconds_used=seconds))


# --- One gate -----------------------------------------------------------------


@pytest.mark.parametrize("press", ["stop", "pause", "delete"])
async def test_a_press_waits_for_the_submission_under_way(kit, monkeypatch, press):
    """Marked as sent, not posted yet: the press can't come in between."""
    await reserved(kit, thread="thread-00001")
    m = get_generation_manager()
    real, order = m.client.queue_prompt, []

    async def user():
        if press == "delete":
            await kit.client.delete("/llm/conversations/thread-00001")
        else:
            await kit.do(press)

    async def post(*args):
        pressed.append(asyncio.create_task(user()))
        for _ in range(20):
            await asyncio.sleep(0.005)
        async with async_conn() as conn:
            order.append((await conn.execute(sa.select(t.runs.c.state))).scalar())
        return await real(*args)

    pressed: list[asyncio.Task] = []
    monkeypatch.setattr(m.client, "queue_prompt", post)
    await m.tick()
    await pressed[0]
    assert order == ["running"]
    await get_run_engine().tick()
    if press != "pause":  # and it is then known to be there, and taken out
        assert kit.fake.deleted == [kit.fake.order[-1]]


# --- The workflow it was approved on ------------------------------------------


@pytest.mark.parametrize("change", ["graph", "ready"])
async def test_a_workflow_edited_after_the_reservation_isnt_sent(
    kit, monkeypatch, change
):
    await reserved(kit)

    async def edited(gen_id):
        gen = await load_generator(gen_id)
        if change == "ready":
            return {**gen, "ready": False}
        graph = {**gen["graph"], "99": {"class_type": "Note", "inputs": {}}}
        return {**gen, "graph": graph}

    monkeypatch.setattr(generation_jobs, "load_generator", edited)
    await get_generation_manager().tick()
    assert len(kit.fake.order) == 1
    monkeypatch.setattr(run_engine, "load_generator", edited)
    await get_run_engine().tick()
    run = await kit.run()
    assert (run["state"], run["reason"]) == ("paused", "outside")
    assert run["images"]["used"] == 0 and await batches() == []


# --- One image per request ----------------------------------------------------


def _gen(graph=None, slots=None):
    base = {
        "1": {"class_type": "EmptyLatentImage", "inputs": {"batch_size": 1}},
        "2": {"class_type": "KSampler", "inputs": {"latent_image": ["1", 0]}},
        "9": {"class_type": "SaveImage", "inputs": {"images": ["2", 0]}},
    }
    return {
        "_id": "g",
        "graph": {**base, **(graph or {})},
        "slots": slots if slots is not None else {},
    }


@pytest.mark.parametrize(
    "graph, slots, says",
    [
        ({}, {}, False),
        ({"1": {"class_type": "X", "inputs": {"batch_size": 4}}}, {}, True),
        # The one Moiré sets is set to one.
        (
            {"1": {"class_type": "X", "inputs": {"batch_size": 4}}},
            {"batch_size": ["1", "batch_size"]},
            False,
        ),
        # On a number node: what it feeds is one as well.
        (
            {
                "1": {"class_type": "X", "inputs": {"batch_size": ["5", 0]}},
                "5": {"class_type": "PrimitiveInt", "inputs": {"value": 4}},
            },
            {"batch_size": ["5", "value"]},
            False,
        ),
        # From a number node.
        (
            {
                "1": {"class_type": "X", "inputs": {"batch_size": ["5", 0]}},
                "5": {"class_type": "PrimitiveInt", "inputs": {"value": 4}},
            },
            {},
            True,
        ),
        (
            {
                "2": {
                    "class_type": "RepeatLatentBatch",
                    "inputs": {"samples": ["1", 0], "amount": 3},
                }
            },
            {},
            True,
        ),
        (
            {"8": {"class_type": "SaveImage", "inputs": {"images": ["1", 0]}}},
            {},
            True,
        ),
        # Nothing saves what it makes.
        ({"7": {"class_type": "X", "inputs": {"batch_size": 4}}}, {}, False),
    ],
)
def test_what_a_graph_shows_of_its_images(graph, slots, says):
    assert (single.several(_gen(graph, slots)) is not None) is says


async def test_a_test_run_counts_only_for_the_graph_it_ran(kit, monkeypatch):
    gen = await load_generator("builtin")
    slots = {k: v for k, v in gen["slots"].items() if k != "batch_size"}
    assert await single.one_image(gen) is None
    # Its own graph no longer shows how many, and the test ran another one.
    node = gen["slots"]["batch_size"][0]
    custom = {**gen["graph"][node], "class_type": "CustomLatent"}
    gen = {**gen, "graph": {**gen["graph"], node: custom}}
    assert await single.one_image({**gen, "slots": slots})
    assert await single.one_image(gen)
    r = t.generation_requests
    async with async_tx() as conn:
        await conn.execute(
            sa.update(r).values(graph=single.graph_hash({**gen, "slots": slots}))
        )
    assert await single.one_image({**gen, "slots": slots}) is None
    # Nor against what the graph itself shows.
    twice = {**gen["graph"], "99": gen["graph"]["9"]}
    gen = {**gen, "graph": twice, "slots": slots}
    async with async_tx() as conn:
        await conn.execute(sa.update(r).values(graph=single.graph_hash(gen)))
    assert await single.one_image(gen)


# --- Cancel from the queue ----------------------------------------------------


async def _pid():
    async with async_conn() as conn:
        r = t.generation_requests
        q = sa.select(r.c.state, r.c.prompt_id).order_by(r.c._id.desc()).limit(1)
        return tuple((await conn.execute(q)).one())


@pytest.mark.parametrize("whole", [True, False])
async def test_a_cancel_comfyui_doesnt_confirm_keeps_the_job(kit, monkeypatch, whole):
    await kit.start()
    await kit.turn()
    pid = kit.fake.order[-1]
    batch = (await batches())[-1]["_id"]
    url = f"/generate/batches/{batch}"
    if not whole:
        req = (await kit.client.get(url)).json()["requests"][0]["_id"]
        url += f"/requests/{req}"
    kit.fake.up = False
    r = await kit.client.post(f"{url}/cancel")
    assert r.status_code == 503, r.text
    assert await _pid() == ("queued", pid)
    kit.fake.up = True
    r = await kit.client.post(f"{url}/cancel")
    assert r.status_code == 200 and kit.fake.deleted == [pid]
    await kit.turn()
    assert await kit.at() == ("paused", "user")


async def test_a_cancel_that_loses_to_the_start_is_an_interrupt(kit, monkeypatch):
    """ComfyUI began it as it was taken out: it isn't called cancelled."""
    await kit.start()
    await kit.turn()
    pid = kit.fake.order[-1]
    m = get_generation_manager()

    async def too_late(ids):
        kit.fake.start(pid)

    monkeypatch.setattr(m.client, "delete_queued", too_late)
    batch = (await batches())[-1]["_id"]
    await kit.client.post(f"/generate/batches/{batch}/cancel")
    assert kit.fake.interrupted == [pid]
    assert (await _pid())[1] == pid and (await kit.states()) == ["queued"]


# --- The time limit -----------------------------------------------------------


async def test_a_step_not_sent_in_time_isnt_sent(kit):
    await reserved(kit)
    await used(600)
    await get_generation_manager().tick()
    assert len(kit.fake.order) == 1
    await get_run_engine().tick()
    run = await kit.run()
    assert (run["state"], run["reason"]) == ("ended", "time")
    assert run["images"]["used"] == 0 and await batches() == []


async def test_an_image_being_made_may_finish_then_the_run_ends(kit):
    """On a stage's last value too: the pick is then for the finding only."""
    await kit.start(plan={"stages": [{"setting": "cfg", "values": [4]}]})
    await kit.make()
    await kit.turn()
    await used(600)
    await get_run_engine().tick()
    assert (await kit.at())[0] == "running"
    paths = kit.fake.finish(kit.fake.order[-1])
    await get_generation_manager().tick()
    await kit.scan(paths)
    await get_run_engine().tick()
    assert await kit.at() == ("ended", "time")
    assert await kit.states() == ["done", "done"]
    assert (await kit.run())["pick"]["steps"]


@pytest.mark.parametrize("jump", [-86400, 86400])
async def test_a_clock_set_back_or_forward_changes_no_time(kit, monkeypatch, jump):
    import time

    await kit.start()
    real = time.time
    monkeypatch.setattr(time, "time", lambda: real() + jump)
    assert 0 <= (await kit.run())["seconds"]["used"] < 5
    await kit.make()
    await store.tick_clock("run-00001")
    await kit.do("pause")
    assert 0 <= (await kit.run())["seconds"]["used"] < 5


# --- An answer that never came ------------------------------------------------


async def _cut_after(kit, monkeypatch):
    """ComfyUI took the prompt, and the server died before it heard so."""
    m = get_generation_manager()
    real = m.client.queue_prompt

    async def cut(*args):
        await real(*args)
        raise asyncio.CancelledError

    monkeypatch.setattr(m.client, "queue_prompt", cut)
    with pytest.raises(asyncio.CancelledError):
        await m.tick()


@pytest.mark.parametrize("when", ["waiting", "running", "finished"])
async def test_an_older_comfyui_is_asked_for_our_mark(kit, monkeypatch, when):
    """It names prompts itself, so the id we chose finds nothing."""
    kit.fake.old = True
    await reserved(kit)
    await _cut_after(kit, monkeypatch)
    pid, sent = kit.fake.order[-1], len(kit.fake.order)
    paths = None
    if when == "running":
        kit.fake.start(pid)
    if when == "finished":
        paths = kit.fake.finish(pid)
    await kit.restart()
    await kit.turn()
    await kit.turn()
    await kit.scan(paths or kit.fake.finish(pid))
    await kit.turn()
    await kit.turn()
    assert await kit.states() == ["done"]
    assert len(kit.fake.order) == sent and (await kit.run())["images"]["used"] == 1


@pytest.mark.parametrize("finished", [False, True])
@pytest.mark.parametrize("proxy", ["lists no history", "drops extra data"])
async def test_a_proxy_that_hides_one_way_leaves_another(
    kit, monkeypatch, proxy, finished
):
    monkeypatch.setattr(generation_jobs, "UNSURE_SECONDS", 0)
    await reserved(kit)
    await _cut_after(kit, monkeypatch)
    pid, sent = kit.fake.order[-1], len(kit.fake.order)
    paths = kit.fake.finish(pid) if finished else None
    if proxy == "drops extra data":
        kit.fake.extras[pid] = None
    else:
        real = kit.fake._handle

        def refuse(request):
            if request.url.path == "/history":
                return httpx.Response(403)
            return real(request)

        monkeypatch.setattr(kit.fake, "_handle", refuse)
    await kit.restart()
    await kit.turn()
    await kit.turn()
    await kit.scan(paths or kit.fake.finish(pid))
    await kit.turn()
    await kit.turn()
    assert await kit.states() == ["done"] and len(kit.fake.order) == sent


async def test_a_cancel_of_one_not_found_yet_says_so(kit, monkeypatch):
    await reserved(kit)
    await _cut_after(kit, monkeypatch)
    kit.fake.pending.clear()
    batch = (await batches())[-1]["_id"]
    r = await kit.client.post(f"/generate/batches/{batch}/cancel")
    assert r.status_code == 503 and "confirm" in r.json()["detail"]
    assert await kit.states() == ["queued"]


async def test_stop_finds_it_there_too(kit, monkeypatch):
    kit.fake.old = True
    await reserved(kit)
    await _cut_after(kit, monkeypatch)
    pid = kit.fake.order[-1]
    await kit.restart()
    await get_generation_manager().check()
    run = await kit.do("stop")
    assert kit.fake.deleted == [pid] and run["state"] == "ended"


@pytest.mark.parametrize("broken", ["timeout", "gateway"])
async def test_one_never_found_is_left_unresolved_and_not_sent_again(
    kit, monkeypatch, broken
):
    await reserved(kit)
    m = get_generation_manager()

    async def post(method, path, **kw):
        if path == "/prompt":
            if broken == "timeout":
                raise httpx.ReadTimeout("too slow")
            return httpx.Response(502, json={"error": "bad gateway"})
        return await real(method, path, **kw)

    real = m.client._http.request
    monkeypatch.setattr(m.client._http, "request", post)
    await m.tick()
    assert await kit.states() == ["queued"]
    await kit.turn()
    assert await kit.states() == ["queued"]  # it can still turn up
    monkeypatch.setattr(generation_jobs, "UNSURE_SECONDS", 0)
    await kit.turn()
    await kit.turn()
    await kit.turn()
    run = await kit.run()
    assert (run["state"], run["reason"]) == ("paused", "comfyui")
    assert run["detail"] == generation_jobs.UNRESOLVED
    assert (run["steps"][0]["state"], run["images"]["used"]) == ("failed", 1)
    assert len(run["steps"]) == 1 and len(kit.fake.order) == 1


# --- Marked images ------------------------------------------------------------


async def _marked() -> set[str]:
    from moire.services.generate.image_batch import not_run_image

    im = t.images.c
    async with async_conn() as conn:
        rows = await conn.execute(sa.select(im._id).where(~not_run_image(im._id)))
        return set(rows.scalars())


async def test_marking_an_image_renews_what_is_counted(kit):
    await kit.start()
    before = tag_index.current_generation()
    await kit.turn()
    kit.fake.finish(kit.fake.order[-1])
    assert tag_index.current_generation() == before
    await get_generation_manager().tick()
    assert tag_index.current_generation() > before


async def test_a_later_image_at_the_same_path_isnt_a_runs(kit):
    await kit.start()
    await kit.make()
    image = (await kit.run())["steps"][0]["image_id"]
    assert await _marked() == {image}
    # Another file there, made long after.
    async with async_tx() as conn:
        at = (await conn.execute(sa.select(t.run_images.c.at))).scalar()
        await conn.execute(
            sa.update(t.images)
            .where(t.images.c._id == image)
            .values(mtime=at + 24 * 3600)
        )
    assert await _marked() == set()


async def test_a_plain_batch_that_makes_the_same_path_takes_it_back(kit):
    await kit.start()
    await kit.make()
    image = (await kit.run())["steps"][0]["image_id"]
    await kit.do("stop")
    r = await kit.client.post("/generate/batches", json=BODY)
    assert r.status_code == 200, r.text
    pid = kit.fake.order[-1]
    kit.fake.finish(pid)
    name = image.removeprefix(f"{OUT}:moire/")
    kit.fake.history[pid]["outputs"]["9"]["images"][0]["filename"] = name
    await get_generation_manager().tick()
    assert await _marked() == set()


# --- Polling ------------------------------------------------------------------


async def test_a_poll_reads_no_history(kit):
    """However many runs there were, only the going ones are looked at."""
    for q in (store.unfinished_query(), store.active_query()):
        sql = str(
            q.compile(
                dialect=sqlite.dialect(),
                compile_kwargs={"literal_binds": True},
            )
        )
        async with async_conn() as conn:
            plan = [
                r[-1] for r in await conn.execute(sa.text(f"EXPLAIN QUERY PLAN {sql}"))
            ]
        assert plan and not [p for p in plan if p.startswith("SCAN")], plan


@pytest.mark.parametrize("running", [False, True])
async def test_cancel_refuses_while_comfy_still_queues_the_prompt(kit, monkeypatch, running):
    await kit.start()
    await kit.turn()
    pid = kit.fake.order[-1]
    batch = (await batches())[-1]["_id"]

    async def kept(ids):
        pass

    monkeypatch.setattr(get_generation_manager().client, "delete_queued", kept)
    if running:
        kit.fake.start(pid)
    r = await kit.client.post(f"/generate/batches/{batch}/cancel")
    assert r.status_code == 503
    assert await _pid() == ("queued", pid)
