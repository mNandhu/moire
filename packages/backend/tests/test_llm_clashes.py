"""The writer's clash check (one call: the tags read back blind, then which
side of a contradiction to drop), its count check, and the random settings
and looks it offers for fresh pictures."""

from unittest.mock import AsyncMock, Mock

import pytest

from moire.services.llm import (
    client,
    changes,
    clash,
    editor,
    style,
    turns,
    vocab,
    writer,
)

REAL_CLASHES = clash.clashes
REAL_SPARKS = style.sparks
REAL_LOOKS = style.look_sparks


@pytest.fixture
def real(monkeypatch):
    monkeypatch.setattr(clash, "clashes", REAL_CLASHES)
    monkeypatch.setattr(style, "sparks", REAL_SPARKS)
    monkeypatch.setattr(style, "look_sparks", REAL_LOOKS)
    monkeypatch.setattr(style, "_pools", {})


@pytest.mark.asyncio
async def test_a_contradiction_drops_the_side_that_does_not_fit(monkeypatch, real):
    chat = AsyncMock(
        return_value={
            "picture": "A girl on a beach.",
            "conflicts": ["black_dress and swimsuit"],
            "remove": ["black_dress", "not_in_prompt"],
        }
    )
    monkeypatch.setattr(client, "chat_json", chat)
    tags = ["1girl", "black_dress", "swimsuit", "beach"]
    assert await clash.clashes(Mock(), tags, "put her in a swimsuit") == ["black_dress"]
    assert chat.await_count == 1
    # The tags come first, the intent after them, for the removal only.
    content = chat.await_args.args[1][1]["content"]
    assert content.index(", ".join(tags)) < content.index("put her in a swimsuit")
    assert list(chat.await_args.kwargs["schema"]["properties"]) == [
        "picture",
        "conflicts",
        "remove",
    ]


@pytest.mark.asyncio
async def test_no_contradiction_removes_nothing_and_a_failure_is_none(
    monkeypatch, real
):
    # A removal with no contradiction behind it is the intent talking.
    chat = AsyncMock(
        return_value={"picture": "A beach.", "conflicts": [], "remove": ["beach"]}
    )
    monkeypatch.setattr(client, "chat_json", chat)
    assert await clash.clashes(Mock(), ["1girl", "beach"], "beach") == []

    monkeypatch.setattr(
        client, "chat_json", AsyncMock(side_effect=client.LlmError("down"))
    )
    assert await clash.clashes(Mock(), ["1girl", "beach"], "beach") == []


@pytest.mark.asyncio
async def test_a_reply_that_would_empty_the_prompt_is_ignored(monkeypatch, real):
    chat = AsyncMock(
        return_value={
            "picture": "",
            "conflicts": ["day and night"],
            "remove": ["day", "night"],
        }
    )
    monkeypatch.setattr(client, "chat_json", chat)
    assert await clash.clashes(Mock(), ["day", "night"], "") == []


@pytest.mark.asyncio
async def test_a_tag_named_another_way_still_matches(monkeypatch, real):
    chat = AsyncMock(
        return_value={
            "picture": "",
            "conflicts": ["dress and swimsuit"],
            "remove": ["Black Dress"],
        }
    )
    monkeypatch.setattr(client, "chat_json", chat)
    assert await clash.clashes(Mock(), ["black_dress", "swimsuit"], "") == [
        "black_dress"
    ]


def _grounding():
    g = Mock()
    g.danbooru.tags = {}
    g.characters = frozenset()
    g.tagger = set()
    g.boilerplate.return_value = False
    g.status.side_effect = lambda t: {"tag": t, "status": "known"}
    return g


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "prompt",
    [
        "1girl, (black_dress:1.2), swimsuit, beach",
        "1girl\n(black_dress:1.2)\nswimsuit, beach",
    ],
)
async def test_a_write_drops_what_clashes_and_says_so(monkeypatch, prompt):
    reply = {"reply": "A day at the beach.", "title": "Beach", "prompt": prompt}
    monkeypatch.setattr(
        client, "run_tools", AsyncMock(return_value=([], '{"x": 1}', True))
    )
    monkeypatch.setattr(client, "parse_json", Mock(return_value=reply))
    seen = {}

    async def clashes(cfg, tags, intent):
        seen["tags"], seen["intent"] = tags, intent
        return ["black_dress"]

    monkeypatch.setattr(clash, "clashes", clashes)
    out = await writer._one(
        Mock(), _grounding(), "", [], 0.7, [], chat=True, intent="a swimsuit"
    )
    assert seen == {
        "tags": ["1girl", "black_dress", "swimsuit", "beach"],
        "intent": "a swimsuit",
    }
    assert [t["tag"] for t in out["terms"]] == ["1girl", "swimsuit", "beach"]
    assert out["calls"] == [{"did": "Removed clashing tags", "got": "black_dress"}]


def _edit_setup(monkeypatch, answer):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=_grounding()))
    monkeypatch.setattr(turns, "checkpoint_note", AsyncMock(return_value=("", None)))
    monkeypatch.setattr(client, "chat_json", AsyncMock(return_value=answer))
    seen = {}

    async def clashes(cfg, tags, intent):
        seen["tags"], seen["intent"] = tags, intent
        return ["black_dress"]

    monkeypatch.setattr(clash, "clashes", clashes)
    return seen


@pytest.mark.asyncio
async def test_an_edit_removes_what_clashes_with_the_request(monkeypatch):
    add = {"before": "", "after": "swimsuit"}
    seen = _edit_setup(monkeypatch, {"changes": [add], "negative_add": []})
    tags = ["1girl", "black_dress", "beach"]
    result = await editor.edit(
        "put her in a swimsuit", ", ".join(tags), tags, "", 1, []
    )
    assert seen == {
        "tags": ["1girl", "black_dress", "beach", "swimsuit"],
        "intent": "put her in a swimsuit",
    }
    assert result["variants"][0]["changes"] == [
        add,
        {"before": "black_dress", "after": ""},
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "answer",
    [
        {"changes": [], "negative_add": [], "reason": "It is a beach."},
        {"changes": [{"before": "beach", "after": ""}], "reason": ""},
    ],
)
async def test_an_edit_that_adds_nothing_is_never_checked(monkeypatch, answer):
    seen = _edit_setup(monkeypatch, answer)
    tags = ["1girl", "black_dress", "beach"]
    await editor.edit("what is this?", ", ".join(tags), tags, "", 1, [])
    assert seen == {}


def test_one_selected_character_is_one_person():
    g = _grounding()
    g.characters = frozenset({"hero_(series)", "friend_(series)"})
    hero = ["hero_(series)"]

    def one(prompt, request="hero at a park", gender="girl", selected=hero):
        return writer.one_person(prompt, selected, gender, request, g)

    assert one("2girls, smile, park") == "1girl, solo, smile, park"
    assert one("2boys, solo, park", gender="boy") == "1boy, solo, park"
    # More people asked for, another character there, the other gender
    # counted, no gender known, or not one selected: left as written.
    for prompt, kw in [
        ("2girls, smile", {"request": "hero and her friends"}),
        ("2girls, friend_(series), smile", {}),
        ("2girls, 1boy, smile", {}),
        ("2girls, smile", {"gender": "boy"}),
        ("2girls, smile", {"gender": None}),
        ("2girls, smile", {"selected": []}),
        ("1girl, smile", {}),
    ]:
        assert one(prompt, **kw) == prompt


def test_sparks_are_common_places_only(monkeypatch, real):
    g = Mock()
    g.danbooru.tags = {
        "park": (0, 90000),
        "library": (0, 40000),
        "simple_background": (0, 900000),
        "rare_place": (0, 10),
        "aqua_hair": (0, 90000),
    }
    facet = Mock(side_effect=lambda t: "look" if t == "aqua_hair" else "scene")
    monkeypatch.setattr(changes.attire, "facet_of", facet)
    assert sorted(style.sparks(g, 5)) == ["library", "park"]
    # Built once per list: the same list is not read again.
    reads = facet.call_count
    style.sparks(g, 5)
    assert facet.call_count == reads
    # A reloaded list is.
    g2 = Mock()
    g2.danbooru.tags = {"beach": (0, 90000)}
    assert style.sparks(g2, 5) == ["beach"]


def test_sparks_leave_out_what_the_levels_hide_now(monkeypatch, real):
    g = Mock()
    g.danbooru.tags = {"park": (0, 90000), "library": (0, 40000)}
    monkeypatch.setattr(changes.attire, "facet_of", lambda t: "scene")
    assert sorted(style.sparks(g, 5)) == ["library", "park"]
    # A library's own level, set after the pool was built.
    monkeypatch.setattr(
        style.tag_sensitivity, "level_of", lambda t: 2 if t == "park" else 0
    )
    assert style.sparks(g, 5) == ["library"]


def test_a_look_is_one_hair_colour_hairstyle_and_outfit(monkeypatch, real):
    g = Mock()
    g.danbooru.tags = {
        "silver_hair": (0, 90000),
        "very_long_hair": (0, 900000),
        "ponytail": (0, 90000),
        "sundress": (0, 20000),
        "hair_ornament": (0, 90000),
        "rare_hair": (0, 10),
    }
    looks = {"silver_hair", "very_long_hair", "ponytail", "rare_hair"}
    monkeypatch.setattr(
        changes.attire, "facet_of", lambda t: "look" if t in looks else "outfit"
    )
    assert style.look_sparks(g) == ["silver_hair", "ponytail", "sundress"]


@pytest.mark.asyncio
async def test_a_fresh_write_gets_a_look_only_without_a_character(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(
        client, "probe", AsyncMock(return_value={"vision": False, "model": "m"})
    )
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=_grounding()))
    monkeypatch.setattr(style, "taste", Mock(return_value={}))
    one = AsyncMock(return_value={})
    monkeypatch.setattr(writer, "_one", one)

    async def asked(**kw):
        await writer.write("get creative", use_taste=False, **kw)
        return one.call_args.args[3][-1]["text"]

    text = await asked()
    assert "park" in text and "white_hair" in text
    text = await asked(characters=["hero"])
    assert "park" in text and "white_hair" not in text
    text = await asked(current="smile")
    assert "park" not in text and "white_hair" not in text


@pytest.mark.asyncio
async def test_an_open_edit_is_offered_settings_and_a_specific_one_is_not(
    monkeypatch,
):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=_grounding()))
    chat = AsyncMock(return_value={"changes": [], "reason": "Nothing to do."})
    monkeypatch.setattr(client, "chat_json", chat)
    await editor.edit("something different please", "smile", ["smile"], "", 1, [])
    assert "park, library, beach" in chat.call_args.args[1][1]["content"]
    await editor.edit("remove the smile", "smile", ["smile"], "", 1, [])
    assert "park" not in chat.call_args.args[1][1]["content"]
