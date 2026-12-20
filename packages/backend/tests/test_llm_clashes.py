"""The writer's clash check (a blind read-back of the tags, then which side
of a contradiction to drop) and its random settings for fresh pictures."""

from unittest.mock import AsyncMock, Mock

import pytest

from moire.services.llm import client, writer

REAL_CLASHES = writer.clashes
REAL_SPARKS = writer.sparks


@pytest.fixture
def real(monkeypatch):
    monkeypatch.setattr(writer, "clashes", REAL_CLASHES)
    monkeypatch.setattr(writer, "sparks", REAL_SPARKS)


@pytest.mark.asyncio
async def test_a_contradiction_drops_the_side_that_does_not_fit(monkeypatch, real):
    chat = AsyncMock(
        side_effect=[
            {
                "picture": "A girl on a beach.",
                "conflicts": ["black_dress and swimsuit"],
            },
            {"remove": ["black_dress", "not_in_prompt"]},
        ]
    )
    monkeypatch.setattr(client, "chat_json", chat)
    tags = ["1girl", "black_dress", "swimsuit", "beach"]
    assert await writer.clashes(Mock(), tags, "put her in a swimsuit") == [
        "black_dress"
    ]
    # The read-back sees only the tags: no intent to agree with.
    assert chat.await_args_list[0].args[1][1]["content"] == ", ".join(tags)
    assert "put her in a swimsuit" in chat.await_args_list[1].args[1][1]["content"]


@pytest.mark.asyncio
async def test_no_contradiction_is_one_call_and_a_failure_is_none(monkeypatch, real):
    chat = AsyncMock(return_value={"picture": "A girl on a beach.", "conflicts": []})
    monkeypatch.setattr(client, "chat_json", chat)
    assert await writer.clashes(Mock(), ["1girl", "beach"], "beach") == []
    assert chat.await_count == 1

    monkeypatch.setattr(
        client, "chat_json", AsyncMock(side_effect=client.LlmError("down"))
    )
    assert await writer.clashes(Mock(), ["1girl", "beach"], "beach") == []


@pytest.mark.asyncio
async def test_a_reply_that_would_empty_the_prompt_is_ignored(monkeypatch, real):
    chat = AsyncMock(
        side_effect=[
            {"picture": "", "conflicts": ["day and night"]},
            {"remove": ["day", "night"]},
        ]
    )
    monkeypatch.setattr(client, "chat_json", chat)
    assert await writer.clashes(Mock(), ["day", "night"], "") == []


def test_without_drops_whole_pieces_weights_included():
    prompt = "1girl, (black_dress:1.2), swimsuit, beach"
    assert writer._without(prompt, {"black_dress"}) == "1girl, swimsuit, beach"


@pytest.mark.asyncio
async def test_an_edit_removes_what_clashes_with_the_request(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    g = Mock()
    g.danbooru.tags = {}
    g.tagger = set()
    g.boilerplate.return_value = False
    g.status.side_effect = lambda t: {"tag": t, "status": "known"}
    monkeypatch.setattr(writer, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(writer, "checkpoint_note", AsyncMock(return_value=("", None)))
    add = {"before": "", "after": "swimsuit"}
    monkeypatch.setattr(
        client,
        "chat_json",
        AsyncMock(return_value={"changes": [add], "negative_add": [], "reason": ""}),
    )
    seen = {}

    async def clashes(cfg, tags, intent):
        seen["tags"], seen["intent"] = tags, intent
        return ["black_dress"]

    monkeypatch.setattr(writer, "clashes", clashes)
    result = await writer.edit(
        "put her in a swimsuit",
        "1girl, black_dress, beach",
        ["1girl", "black_dress", "beach"],
        "",
        1,
        [],
    )
    assert seen == {
        "tags": ["1girl", "black_dress", "beach", "swimsuit"],
        "intent": "put her in a swimsuit",
    }
    assert result["variants"][0]["changes"] == [
        add,
        {"before": "black_dress", "after": ""},
    ]

    # An answer that changes nothing is never checked.
    seen.clear()
    monkeypatch.setattr(
        client,
        "chat_json",
        AsyncMock(
            return_value={"changes": [], "negative_add": [], "reason": "It is a beach."}
        ),
    )
    await writer.edit(
        "what is this?",
        "1girl, black_dress, beach",
        ["1girl", "black_dress", "beach"],
        "",
        1,
        [],
    )
    assert seen == {}


def test_sparks_are_common_places_only(monkeypatch, real):
    monkeypatch.setattr(writer, "_sparks", [])
    g = Mock()
    g.danbooru.tags = {
        "park": (0, 90000),
        "library": (0, 40000),
        "simple_background": (0, 900000),
        "rare_place": (0, 10),
        "aqua_hair": (0, 90000),
    }
    monkeypatch.setattr(
        writer.attire, "facet_of", lambda t: "look" if t == "aqua_hair" else "scene"
    )
    assert sorted(writer.sparks(g, 5)) == ["library", "park"]


def test_without_keeps_a_group_holding_other_tags():
    prompt = "1girl, (black_dress, white_gloves:1.2), swimsuit, (night:1.1)"
    assert writer._without(prompt, {"black_dress", "night"}) == (
        "1girl, (black_dress, white_gloves:1.2), swimsuit"
    )


@pytest.mark.asyncio
async def test_a_tag_named_another_way_still_matches(monkeypatch, real):
    chat = AsyncMock(
        side_effect=[
            {"picture": "", "conflicts": ["dress and swimsuit"]},
            {"remove": ["Black Dress"]},
        ]
    )
    monkeypatch.setattr(client, "chat_json", chat)
    assert await writer.clashes(Mock(), ["black_dress", "swimsuit"], "") == [
        "black_dress"
    ]
