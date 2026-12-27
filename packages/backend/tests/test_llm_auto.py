"""The background LLM checks over Generate's outputs (services/llm/auto.py):
the waiting list in ``llm_checks``, the worker, and the routes over them."""

import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
import pytest
import sqlalchemy as sa

from moire.database import db, schema as t
from moire.services.llm import auto, client as llm_client, feedback
from moire.services.generate import comfy_settings, finished
from moire.services.tags import sensitivity_filter
from tests.test_generate_integration import OUT, comfy, make_ready, scanned, tick  # noqa: F401


@pytest.fixture
def quiet(monkeypatch, temp_db):
    """Queueing writes rows but starts no worker: the test drives it."""
    monkeypatch.setattr(auto, "_kick", lambda: None)
    monkeypatch.setattr(auto, "_stopped", False)
    monkeypatch.setattr(auto, "_task", None)
    monkeypatch.setattr(auto, "POLL_SECONDS", 0)
    finished.listen(auto.generated)
    yield
    finished.listen(None)


def rows() -> dict[str, SimpleNamespace]:
    with db.sync_conn() as conn:
        got = conn.execute(sa.select(t.llm_checks)).fetchall()
    return {r.image_id: SimpleNamespace(**r._mapping) for r in got}


def thumbed(seed, tmp_path, monkeypatch, image_id="L1:a.png", **kw):
    seed(image_id, thumb_key="a.webp", **kw)
    thumb = tmp_path / "a.webp"
    thumb.write_bytes(b"x")
    monkeypatch.setattr(auto.storage_fs, "thumb_path", lambda key: thumb)


def auto_tag(monkeypatch, on: bool):
    monkeypatch.setattr(
        auto.ai_settings, "get_ai_settings", AsyncMock(return_value={"auto_tag": on})
    )


async def test_an_image_is_ready_with_its_thumbnail_and_tags(
    seed, monkeypatch, tmp_path
):
    thumbed(seed, tmp_path, monkeypatch, rating="general")
    now = time.time()
    auto_tag(monkeypatch, False)
    assert await auto._ready("L1:a.png", None) == "ready"
    auto_tag(monkeypatch, True)
    assert await auto._ready("L1:a.png", None) == "tags"
    assert await auto._ready("L1:a.png", now) == "tags"
    # Tags that never come (the tagger missing or paused): checked without.
    assert await auto._ready("L1:a.png", now - auto.TAGS_SECONDS - 1) == "ready"
    # A missing row can also mean the scan is still in progress.
    assert await auto._ready("L1:none.png", None) == "missing"
    seed("L1:nothumb.png")
    assert await auto._ready("L1:nothumb.png", None) == "wait"
    # Above the sensitivity filter: hidden, not missing.
    monkeypatch.setattr(sensitivity_filter, "_max", 0)
    seed("L1:above.png", thumb_key="a.webp", rating="sensitive")
    assert await auto._ready("L1:above.png", None) == "hidden"
    # No level yet: its tags will bring one.
    seed("L1:unrated.png", thumb_key="a.webp")
    assert await auto._ready("L1:unrated.png", None) == "tags"
    auto_tag(monkeypatch, False)
    assert await auto._ready("L1:unrated.png", None) == "hidden"


async def test_the_wait_for_tags_counts_from_the_thumbnail(quiet, monkeypatch):
    monkeypatch.setattr(feedback, "cached", AsyncMock(return_value=None))
    monkeypatch.setattr(auto, "_ready", AsyncMock(return_value="tags"))
    await auto._step(await _waiting("a", since=time.time() - 3600))
    row = rows()["a"]
    assert row.state == "waiting" and row.thumb_at >= time.time() - 5
    await auto._step(row)
    assert rows()["a"].thumb_at == row.thumb_at


async def test_the_worker_carries_on_past_a_failing_image(quiet, monkeypatch):
    monkeypatch.setattr(feedback, "cached", AsyncMock(return_value=None))
    monkeypatch.setattr(auto, "_ready", AsyncMock(return_value="ready"))
    ran = []

    async def run(image_id):
        ran.append(image_id)
        if image_id == "bad":
            raise RuntimeError("database is locked")

    monkeypatch.setattr(feedback, "run", run)
    await auto._enqueue(["bad", "good"], reset=False)
    await auto._work()
    assert ran == ["bad", "good"]
    assert {i: (r.state, r.reason) for i, r in rows().items()} == {
        "bad": ("failed", "The check failed")
    }
    assert await auto.state("bad") == {"pending": False, "failed": "The check failed"}
    assert await auto.state("good") == {"pending": False, "failed": ""}


async def _waiting(image_id: str, **values) -> SimpleNamespace:
    await auto._enqueue([image_id], reset=True)
    if values:
        async with db.async_tx() as conn:
            await conn.execute(
                sa.update(t.llm_checks)
                .where(t.llm_checks.c.image_id == image_id)
                .values(**values)
            )
    return rows()[image_id]


async def test_a_missing_row_is_waited_for_briefly(quiet, monkeypatch):
    monkeypatch.setattr(feedback, "cached", AsyncMock(return_value=None))
    monkeypatch.setattr(auto, "_ready", AsyncMock(return_value="missing"))
    await auto._step(await _waiting("new"))
    assert rows()["new"].state == "waiting"
    long_ago = time.time() - auto.MISSING_SECONDS - 1
    await auto._step(await _waiting("gone", since=long_ago))
    assert rows()["gone"].reason == "The image isn't in any library"
    # One still waiting on its thumbnail keeps the full wait.
    monkeypatch.setattr(auto, "_ready", AsyncMock(return_value="wait"))
    await auto._step(await _waiting("thumb", since=long_ago))
    assert rows()["thumb"].state == "waiting"
    await auto._step(await _waiting("late", until=time.time() - 1))
    assert rows()["late"].reason == "The image wasn't ready in time"


async def test_a_hidden_image_is_dropped_quietly(quiet, monkeypatch):
    monkeypatch.setattr(feedback, "cached", AsyncMock(return_value=None))
    monkeypatch.setattr(auto, "_ready", AsyncMock(return_value="hidden"))
    await auto._step(await _waiting("hidden"))
    assert rows() == {}


class _Status(Exception):
    """A provider SDK's error for a server status; ``client._fail`` turns it
    into the ``LlmError`` the check sees."""

    def __init__(self, status: int):
        super().__init__("server said no")
        self.status_code = status


@pytest.mark.parametrize(
    "error, again",
    [
        (llm_client._fail(_Status(503)), True),
        (llm_client._fail(_Status(429)), True),
        (llm_client.LlmUnreachable("No server"), True),
        (httpx.ConnectError("refused"), True),
        # The SDK's own, as the model list raises it.
        (llm_client._fail(ConnectionError("Connection error.")), True),
        (llm_client._fail(_Status(400)), False),
        (llm_client.LlmError("The model can't see images"), False),
        (llm_client.NotSetUp(), False),
    ],
)
def test_only_a_server_failure_is_asked_again(error, again):
    assert llm_client.transient(error) is again


async def test_a_busy_server_is_asked_again_later(quiet, monkeypatch):
    monkeypatch.setattr(feedback, "cached", AsyncMock(return_value=None))
    monkeypatch.setattr(auto, "_ready", AsyncMock(return_value="ready"))
    monkeypatch.setattr(
        feedback, "run", AsyncMock(side_effect=llm_client._fail(_Status(503)))
    )
    await auto._step(await _waiting("a"))
    row = rows()["a"]
    assert row.state == "waiting" and row.tries == 1
    assert row.next_at >= time.time() + auto.BACKOFF_SECONDS - 5
    await auto._step(rows()["a"])
    assert rows()["a"].tries == 2
    # Past its deadline, it fails with what the server said.
    await auto._step(await _waiting("b", until=time.time() + 1))
    assert rows()["b"].state == "failed" and "overloaded" in rows()["b"].reason
    # A verdict on the check itself is final.
    monkeypatch.setattr(
        feedback,
        "run",
        AsyncMock(side_effect=llm_client.LlmError("The model can't see images")),
    )
    await auto._done("a")
    await auto._enqueue(["c"], reset=True)
    await auto._work()
    assert rows()["c"].reason == "The model can't see images"


async def test_an_asked_check_is_queued_with_the_setting_off(quiet, monkeypatch):
    monkeypatch.setattr(auto.client, "config", lambda: None)
    await auto.ask("a")
    assert await auto.state("a") == {"pending": False, "failed": "No LLM is set up"}
    monkeypatch.setattr(auto.client, "config", lambda: object())
    await auto.ask("a")
    assert await auto.state("a") == {"pending": True, "failed": ""}


async def test_a_check_under_way_reads_as_pending(quiet, monkeypatch):
    # One asked for by hand, from another view: its Check buttons wait too.
    monkeypatch.setitem(feedback._running, "L1:a\\b.png", Mock())
    assert await auto.state("L1:a/b.png") == {"pending": True, "failed": ""}
    assert await auto.state("L1:c.png") == {"pending": False, "failed": ""}


@pytest.mark.parametrize(
    "check_all, conversation, queued",
    [(False, False, ["c"]), (True, False, ["a", "b"]), (False, True, ["a", "b"])],
)
async def test_queue_takes_the_batch_last_unless_every_image(
    quiet, monkeypatch, check_all, conversation, queued
):
    monkeypatch.setattr(auto.client, "config", Mock(return_value=Mock()))
    await auto.put_settings({"check_generated": True, "check_all": check_all})
    await auto.queue(["a", "b", ""], last="c", all_outputs=conversation)
    assert sorted(rows()) == queued
    # A request before the batch's last queues nothing on its own.
    if not (check_all or conversation):
        await auto.queue(["d"], last=None)
        assert sorted(rows()) == ["c"]


async def test_queueing_again_keeps_a_waiting_deadline(quiet):
    first = await _waiting("a", until=123.0)
    await auto._enqueue(["a"], reset=False)
    assert rows()["a"].until == first.until == 123.0
    await auto._fail("a", "No")
    await auto._enqueue(["a"], reset=False)
    assert rows()["a"].state == "waiting" and rows()["a"].until > 123.0


async def test_start_resumes_waiting_checks_and_prunes_old_failures(
    quiet, monkeypatch, seed
):
    seed("L1:kept.png")
    await _waiting("waiting", since=1.0, until=2.0, next_at=99e9, tries=3)
    await auto._fail("L1:kept.png", "No")
    await auto._fail("gone", "No")
    await auto._fail("L1:old.png", "No")
    seed("L1:old.png")
    async with db.async_tx() as conn:
        await conn.execute(
            sa.update(t.llm_checks)
            .where(t.llm_checks.c.image_id == "L1:old.png")
            .values(ended_at=time.time() - auto.KEEP_FAILED_SECONDS - 1)
        )
    await auto.start()
    resumed = rows()["waiting"]
    assert resumed.until > time.time() + auto.WAIT_SECONDS - 60
    assert resumed.since > 2.0 and resumed.tries == 0 and resumed.next_at == 0
    await auto._prune()
    # The waiting one has no image row yet either, and is kept.
    assert sorted(rows()) == ["L1:kept.png", "waiting"]


async def test_after_stop_a_queued_check_waits_for_the_next_start(temp_db, monkeypatch):
    monkeypatch.setattr(auto, "_task", None)
    monkeypatch.setattr(auto, "_stopped", False)
    await auto.stop()
    await auto._enqueue(["a"], reset=False)
    assert auto._task is None and rows()["a"].state == "waiting"
    work = AsyncMock()
    monkeypatch.setattr(auto, "_work", work)
    await auto.start()
    await auto._task
    work.assert_awaited_once()
    await auto.stop()


async def test_the_worker_skips_an_image_being_checked(quiet, monkeypatch):
    monkeypatch.setattr(feedback, "running", lambda image_id: True)
    step = AsyncMock()
    monkeypatch.setattr(auto, "_step", step)
    await _waiting("a")
    # One pass skips it; the row is then cleared so the worker ends.
    real_sleep = auto.asyncio.sleep

    async def clear(_s):
        await auto._done("a")
        await real_sleep(0)

    monkeypatch.setattr(auto.asyncio, "sleep", clear)
    await auto._work()
    step.assert_not_awaited()


# --- routes -----------------------------------------------------------------


async def test_settings_route_saves_what_it_is_sent(client, monkeypatch):
    monkeypatch.setattr(llm_client, "hosted", lambda provider=None: False)
    got = (await client.get("/llm/settings")).json()
    assert got == {
        "check_generated": False,
        "attach_latest": False,
        "check_all": False,
        "use_taste": True,
    }
    r = await client.put("/llm/settings", json={"check_generated": True})
    assert r.status_code == 200 and r.json()["check_generated"] is True
    # A field left out keeps what it was.
    r = await client.put("/llm/settings", json={"check_all": True})
    assert r.json() == {**got, "check_generated": True, "check_all": True}


async def test_pending_routes(client, monkeypatch, quiet):
    monkeypatch.setattr(auto.client, "config", lambda: object())
    r = await client.get("/llm/pending/L1:a.png")
    assert r.json() == {"pending": False, "failed": ""}
    r = await client.post("/llm/pending/L1:a.png")
    assert r.json() == {"pending": True, "failed": ""}
    await auto._fail("L1:a.png", "The image wasn't ready in time")
    r = await client.get("/llm/pending/L1:a.png")
    assert r.json() == {"pending": False, "failed": "The image wasn't ready in time"}


async def test_a_check_by_hand_clears_an_old_failure(client, monkeypatch, quiet):
    await auto._fail("L1:a.png", "No")
    monkeypatch.setattr(feedback, "run", AsyncMock(return_value={"summary": "ok"}))
    r = await client.post("/llm/feedback/L1:a.png")
    assert r.status_code == 200
    assert rows() == {}


async def test_write_and_edit_routes(client, monkeypatch):
    from moire.services.llm import editor, writer

    write = AsyncMock(return_value={"variants": []})
    edit = AsyncMock(return_value={"variants": []})
    monkeypatch.setattr(writer, "write", write)
    monkeypatch.setattr(editor, "edit", edit)
    monkeypatch.setattr(llm_client, "hosted", lambda provider=None: False)
    r = await client.post("/llm/write", json={"text": "a garden", "variants": 2})
    assert r.status_code == 200, r.text
    assert write.call_args.kwargs["text"] == "a garden"
    assert write.call_args.kwargs["variants"] == 2
    # Taste as Settings says, for a local connection: on.
    assert write.call_args.kwargs["use_taste"] is True
    body = {"text": "less sky", "current": "sky", "tags": ["sky"], "layers": "{}"}
    r = await client.post("/llm/edit", json=body)
    assert r.status_code == 200, r.text
    assert edit.call_args.kwargs["text"] == "less sky"
    assert edit.call_args.kwargs["checkpoint"] is None
    # Not set up is this app's state (409); a bad answer is the LLM's (502).
    write.side_effect = llm_client.NotSetUp()
    assert (await client.post("/llm/write", json={"text": "x"})).status_code == 409
    edit.side_effect = llm_client.LlmError("The reply ran past its token limit")
    assert (await client.post("/llm/edit", json=body)).status_code == 502


# --- Generate's queueing ------------------------------------------------------


async def test_last_image_mode_checks_only_the_batch_last(
    client,
    comfy,  # noqa: F811 (the fixture, imported)
    seed,
    monkeypatch,
    quiet,
):
    await make_ready(client, comfy, seed)
    await comfy_settings.update_settings({"builtin_per_request": 1})
    monkeypatch.setattr(auto.client, "config", Mock(return_value=Mock()))
    await auto.put_settings({"check_generated": True})
    async with db.async_tx() as conn:  # the test run's own check
        await conn.execute(sa.delete(t.llm_checks))
    r = await client.post("/generate/batches", json={"base": "garden", "count": 3})
    assert r.status_code == 200, r.text
    made = []
    for n in range(3):
        paths = comfy.finish(comfy.order[-1])
        scanned(seed, paths)
        made += [f"{OUT}:{p}" for p in paths]
        await tick()
        # Nothing before the batch's last request ends.
        assert sorted(rows()) == ([] if n < 2 else [made[-1]])


async def test_a_batch_cancelled_at_its_tail_checks_its_last_made_image(
    client,
    comfy,  # noqa: F811 (the fixture, imported)
    seed,
    monkeypatch,
    quiet,
):
    await make_ready(client, comfy, seed)
    await comfy_settings.update_settings({"builtin_per_request": 1})
    monkeypatch.setattr(auto.client, "config", Mock(return_value=Mock()))
    await auto.put_settings({"check_generated": True})
    async with db.async_tx() as conn:  # the test run's own check
        await conn.execute(sa.delete(t.llm_checks))
    r = await client.post("/generate/batches", json={"base": "garden", "count": 3})
    assert r.status_code == 200, r.text
    batch = r.json()["_id"]
    made = []
    for _ in range(2):
        paths = comfy.finish(comfy.order[-1])
        scanned(seed, paths)
        made += [f"{OUT}:{p}" for p in paths]
        await tick()
    assert sorted(rows()) == []
    r = await client.post(f"/generate/batches/{batch}/cancel")
    assert r.status_code == 200, r.text
    await tick()
    assert sorted(rows()) == [made[-1]]


async def test_an_edit_streams_its_lookups_as_they_happen(client, monkeypatch):
    import json

    from moire.services.llm import progress, editor

    async def edit(**kwargs):
        did = "Searched your library · hat"
        with progress.lookup(did) as step:
            step.got = "2 images · 5, 4 stars"
        progress.draft(1)
        try:
            with progress.lookup(did):
                raise ValueError("a tool broke")
        except ValueError:
            pass
        return {"variants": [{"changes": []}]}

    monkeypatch.setattr(editor, "edit", edit)
    body = {
        "text": "my best",
        "current": "hat",
        "tags": ["hat"],
        "layers": "",
        "stream": True,
    }
    r = await client.post("/llm/edit", json=body)
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/x-ndjson")
    lines = [json.loads(x) for x in r.text.splitlines()]
    did = "Searched your library · hat"
    # Each lookup by its own id and draft: the same search in two drafts
    # stays two, and one that throws ends as failed.
    assert lines == [
        {"id": 1, "draft": 0, "did": did},
        {"id": 1, "draft": 0, "did": did, "got": "2 images · 5, 4 stars"},
        {"id": 2, "draft": 1, "did": did},
        {"id": 2, "draft": 1, "did": did, "got": "Failed", "failed": True},
        {"result": {"variants": [{"changes": []}]}},
    ]

    async def failing(**kwargs):
        raise llm_client.LlmError("The reply ran past its token limit")

    monkeypatch.setattr(editor, "edit", failing)
    r = await client.post("/llm/edit", json=body)
    (last,) = [json.loads(x) for x in r.text.splitlines()]
    assert last["status"] == 502 and "token limit" in last["error"]


async def test_startup_has_generate_say_what_it_made(temp_db, monkeypatch):
    queued = []

    async def queue(ids, **kw):
        queued.append((ids, kw["last"], kw["all_outputs"], kw["private"]))

    async def last(request_id):
        return f"last of {request_id}"

    monkeypatch.setattr(auto, "queue", queue)
    monkeypatch.setattr(auto, "batch_last", last)
    small, big = auto.EVERY_OUTPUT_MAX, auto.EVERY_OUTPUT_MAX + 1
    await auto.start()
    try:
        await finished.tell(finished.Finished(1, ["a"], False, True, small))
        await finished.tell(finished.Finished(2, ["b"], True, True, big))
        await finished.tell(finished.Finished(3, ["c"], False, False, 1))
        await finished.tell(finished.Finished(4, None, False, True, small))
    finally:
        finished.listen(None)
        await auto.stop()
    assert queued == [
        (["a"], "last of 1", True, False),
        (["b"], "last of 2", False, True),
        (["c"], "last of 3", False, False),
        ([], "last of 4", False, False),
    ]
