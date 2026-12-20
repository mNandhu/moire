"""The feedback reply held to its schema, and the auto-check worker over
Generate's outputs (services/llm/auto.py)."""

import time
from unittest.mock import AsyncMock

from moire.services.llm import auto, feedback


def test_a_malformed_reply_is_held_to_the_schema():
    out = feedback.shaped(
        {
            "missed": [
                {"tag": "hat", "verdict": "absent", "note": "No hat"},
                {"tag": "hat2", "verdict": "absent", "note": "Not asked about"},
                {"tag": "scarf", "verdict": "maybe", "note": "Off the list"},
                "junk",
            ],
            "unwanted": None,
            "fixes": [
                {"op": "add", "tag": "hat", "where": "positive", "why": "Missing"},
                {"op": "add", "tag": "", "where": "positive", "why": "No tag"},
                {"op": "boost", "tag": "hat", "where": "positive", "why": "Bad op"},
            ],
            "summary": None,
        },
        ["hat", "scarf"],
    )
    assert out == {
        "missed": [{"tag": "hat", "verdict": "absent", "note": "No hat"}],
        "unwanted": [],
        "fixes": [{"op": "add", "tag": "hat", "where": "positive", "why": "Missing"}],
        "summary": "",
    }


async def test_an_output_without_ai_tags_is_checked_when_auto_tag_is_off(
    seed, monkeypatch, tmp_path
):
    seed("L1:a.png", thumb_key="a.webp")
    thumb = tmp_path / "a.webp"
    thumb.write_bytes(b"x")
    monkeypatch.setattr(auto.storage_fs, "thumb_path", lambda key: thumb)
    monkeypatch.setattr(
        auto.ai_settings, "get_ai_settings", AsyncMock(return_value={"auto_tag": False})
    )
    assert await auto._ready("L1:a.png") is True
    monkeypatch.setattr(
        auto.ai_settings, "get_ai_settings", AsyncMock(return_value={"auto_tag": True})
    )
    assert await auto._ready("L1:a.png") is False
    # A missing row can also mean the scan is still in progress.
    assert await auto._ready("L1:none.png") is None


async def test_the_worker_carries_on_past_a_failing_image(monkeypatch):
    monkeypatch.setattr(feedback, "cached", AsyncMock(return_value=None))
    monkeypatch.setattr(auto, "_ready", AsyncMock(return_value=True))
    ran = []

    async def run(image_id):
        ran.append(image_id)
        if image_id == "bad":
            raise RuntimeError("database is locked")

    monkeypatch.setattr(feedback, "run", run)
    auto._waiting.clear()
    auto._waiting.update({"bad": 1e12, "good": 1e12})
    await auto._work()
    assert ran == ["bad", "good"]
    assert auto.waiting() == 0
    assert auto.failed("bad") == "database is locked" and auto.failed("good") == ""


async def test_auto_check_waits_for_library_scan(monkeypatch):
    monkeypatch.setattr(feedback, "cached", AsyncMock(return_value=None))
    monkeypatch.setattr(auto, "_ready", AsyncMock(side_effect=[None, True, None]))
    run = AsyncMock()
    monkeypatch.setattr(feedback, "run", run)
    assert not await auto._step("new", 1e12)
    assert await auto._step("new", 1e12)
    assert await auto._step("expired", 0)
    run.assert_awaited_once_with("new")


async def test_a_missing_row_is_waited_for_briefly(monkeypatch):
    monkeypatch.setattr(feedback, "cached", AsyncMock(return_value=None))
    # Queued long enough ago that a row would be there by now.
    until = time.time() + auto.WAIT_SECONDS - auto.MISSING_SECONDS - 1
    monkeypatch.setattr(auto, "_ready", AsyncMock(return_value=None))
    assert await auto._step("gone", until)
    # An image still waiting on its thumbnail or tags keeps the full wait.
    monkeypatch.setattr(auto, "_ready", AsyncMock(return_value=False))
    assert not await auto._step("tagging", until)


async def test_an_asked_check_is_queued_with_the_setting_off(monkeypatch):
    monkeypatch.setattr(auto, "_waiting", {})
    monkeypatch.setattr(auto, "_failed", {})
    monkeypatch.setattr(auto, "_work", AsyncMock())
    monkeypatch.setattr(auto.client, "config", lambda: None)
    await auto.ask("a")
    assert not auto.pending("a") and auto.failed("a") == "No LLM is set up"
    monkeypatch.setattr(auto.client, "config", lambda: object())
    await auto.ask("a")
    assert auto.pending("a") and auto.failed("a") == ""
    await auto.stop()
