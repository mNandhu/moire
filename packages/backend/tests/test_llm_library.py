from unittest.mock import AsyncMock, Mock

import pytest

from moire.services.llm import client, library, writer


@pytest.mark.asyncio
async def test_find_images_reads_the_feed_best_first(temp_db, seed):
    seed(
        "L1:a.png",
        tags=("hat", "smile"),
        score=5,
        width=832,
        height=1216,
        rating="sensitive",
        gen={"prompt": "1girl, hat, smile"},
    )
    seed("L1:b.png", tags=("hat",), score=3, rating="general", gen={"prompt": "hat"})
    seed("L1:c.png", tags=("hat",), score=5, quarantined=True)
    seed("L1:d.png", tags=("tree",), score=5)

    out = await library.find_images({"query": "hat", "sort": "best"})
    assert [im["id"] for im in out["images"]] == ["L1:a.png", "L1:b.png"]
    first = out["images"][0]
    assert first["score"] == 5 and first["size"] == "832x1216"
    assert first["prompt"] == "1girl, hat, smile"

    best = await library.find_images({"query": "hat", "sort": "best", "min_score": 4})
    assert [im["id"] for im in best["images"]] == ["L1:a.png"]
    without = await library.find_images({"query": "hat -smile", "sort": "best"})
    assert [im["id"] for im in without["images"]] == ["L1:b.png"]
    rated = await library.find_images({"query": "hat level:general", "sort": "best"})
    assert [im["id"] for im in rated["images"]] == ["L1:b.png"]
    broken = await library.find_images({"query": "(hat", "sort": "best"})
    assert broken["error"]
    none = await library.find_images({"query": "nothing_like_it", "sort": "newest"})
    assert none["images"] == [] and none["note"]


@pytest.mark.asyncio
async def test_an_edit_can_look_in_the_library_and_show_what_it_found(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    g = Mock()
    g.danbooru.tags = {}
    monkeypatch.setattr(writer, "grounding", AsyncMock(return_value=g))
    found = {"images": [{"id": "L1:a.png", "score": 5, "size": "1x1", "prompt": "hat"}]}
    monkeypatch.setattr(library, "find_images", AsyncMock(return_value=found))
    ask = AsyncMock(
        side_effect=[
            {"reply": "", "changes": [], "find_images": {"sort": "best"}},
            {
                "reply": "Here is your best one.",
                "changes": [],
                "show": ["L1:a.png", "made_up"],
            },
        ]
    )
    monkeypatch.setattr(client, "chat_json", ask)
    out = await writer.edit("show me my best", "hat", ["hat"], "", 1, [], chat=True)
    (v,) = out["variants"]
    assert v["reply"] == "Here is your best one."
    assert v["images"] == ["L1:a.png"] and v["changes"] == []
    assert v["calls"] == [
        {"did": "Searched your library · best", "got": "1 image · 5 stars"}
    ]
    assert "L1:a.png" in ask.call_args_list[1].args[1][-1]["content"]


def test_tool_calls_read_as_what_was_done():
    from moire.services.llm.tools import described

    assert (
        described("search_characters", {"query": "genshin"})
        == "Searched characters · genshin"
    )
    assert (
        described("character_look", {"tag": "furina_(genshin_impact)"})
        == "Looked at furina's look"
    )
    assert (
        described(
            "find_images", {"sort": "newest", "query": "hat -smile", "min_score": 4}
        )
        == "Searched your library · hat -smile · newest · 4+ stars"
    )


def test_tool_results_read_as_what_came_back():
    from moire.services.llm.tools import outcome

    assert outcome("search_characters", []) == "Nothing found"
    assert (
        outcome("search_characters", [{"name": "Furina"}, {"name": "Nahida"}])
        == "Furina, Nahida"
    )
    assert (
        outcome("character_look", {"identity": ["blue_hair"], "outfit": ["hat"]})
        == "blue_hair, hat"
    )
    assert outcome("character_look", {"error": "Not a character"}) == "Not a character"
    assert outcome("find_images", {"images": []}) == "Nothing matched"
