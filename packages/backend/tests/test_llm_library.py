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


ROWS = [
    {"tag": "hero_(series)", "aliases": [], "name": "Hero", "count": 900},
    {"tag": "hero_sister_(series)", "aliases": ["sis"], "name": None, "count": 40},
    {"tag": "villain_(series)", "aliases": [], "name": None, "count": 5000},
]


@pytest.fixture
def cast(monkeypatch):
    from types import SimpleNamespace

    from moire.services.llm import tools

    monkeypatch.setattr(tools.characters, "listing", AsyncMock(return_value=ROWS))
    names = frozenset({"hero_(series)", "hero_(other)", "hero_(hidden)"})
    monkeypatch.setattr(
        tools.tag_categories,
        "load",
        AsyncMock(return_value=SimpleNamespace(names=names)),
    )

    async def key(tag):
        return (tag, [], {}, []) if any(r["tag"] == tag for r in ROWS) else None

    monkeypatch.setattr(tools.recipes, "character_key", key)
    return tools


async def test_search_ranks_the_library_first_then_tagger_names(cast, monkeypatch):
    from moire.services.tags import sensitivity_filter

    got = await cast.search("hero")
    # The library's by images; tagger-only names (none in the library) after.
    tags = [h["tag"] for h in got]
    assert tags[:2] == ["hero_(series)", "hero_sister_(series)"]
    assert set(tags[2:]) == {"hero_(hidden)", "hero_(other)"}
    assert got[0] == {
        "tag": "hero_(series)",
        "name": "Hero",
        "series": "series",
        "images": 900,
    }
    assert {h["images"] for h in got[2:]} == {0}
    # A tagger name above the sensitivity filter never comes back.
    monkeypatch.setattr(sensitivity_filter, "allowed", lambda t: t != "hero_(hidden)")
    assert "hero_(hidden)" not in [h["tag"] for h in await cast.search("hero")]


async def test_only_a_drawn_character_is_selected(cast):
    s = cast.Session(selected=["villain_(series)"])
    out = await s.call(
        "select_characters",
        {"tags": ["hero_(series)"], "role": "colour_or_style_reference"},
    )
    assert s.selected == ["villain_(series)"] and "not_selected" in out
    out = await s.call(
        "select_characters",
        {
            "tags": ["hero_(series)", "nobody", "villain_(series)"],
            "role": "drawn_in_image",
        },
    )
    assert s.selected == ["villain_(series)", "hero_(series)"]
    assert out["not_found"] == ["nobody"] and out["hint"]
    assert s.calls[-1]["result"] == (
        "In the Character slot: villain_(series), hero_(series); not found: nobody"
    )
    assert await s.call("nonsense", {}) == {"error": "Unknown tool nonsense"}


@pytest.mark.asyncio
async def test_a_search_says_what_sets_its_top_rated_images_apart(temp_db, seed):
    for i in range(4):
        seed(f"L1:top{i}.png", tags=("hat", "outdoors", "smile"), score=5)
    for i in range(4):
        seed(f"L1:low{i}.png", tags=("hat", "indoors", "smile"), score=2)
    seed("L1:unrated.png", tags=("hat", "indoors"))

    out = await library.find_images({"query": "hat", "sort": "newest"})
    p = out["patterns"]
    assert p["top_rated"] == 4 and p["rated_lower"] == 4
    assert p["more_in_top_rated"] == ["outdoors 4/4 vs 0/4"]
    assert p["less_in_top_rated"] == ["indoors 0/4 vs 4/4"]

    few = await library.find_images({"query": "outdoors", "sort": "best"})
    assert "patterns" not in few


@pytest.mark.asyncio
async def test_a_character_put_in_the_tag_lookup_searches_the_library(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    g = Mock()
    g.danbooru.tags = {}
    monkeypatch.setattr(writer, "grounding", AsyncMock(return_value=g))
    found = {"images": [{"id": "L1:a.png", "score": 5, "size": "1x1", "prompt": "hat"}]}
    search = AsyncMock(return_value=found)
    monkeypatch.setattr(library, "find_images", search)
    ask = AsyncMock(
        side_effect=[
            {
                "reply": "",
                "changes": [],
                "search": ["character:hu_tao_(genshin_impact)"],
            },
            {
                "reply": "Her best are outdoors.",
                "changes": [],
                "search": [],
                "show": ["L1:a.png"],
            },
        ]
    )
    monkeypatch.setattr(client, "chat_json", ask)
    out = await writer.edit(
        "what scores best for her", "hat", ["hat"], "", 1, [], chat=True
    )
    (v,) = out["variants"]
    search.assert_awaited_once_with(
        {"query": "character:hu_tao_(genshin_impact)", "sort": "best"}
    )
    assert v["images"] == ["L1:a.png"]
    assert [c["did"] for c in v["calls"]] == [
        "Searched your library · character:hu_tao_(genshin_impact) · best"
    ]
