from unittest.mock import Mock

from moire.services.llm.writer import validated_changes


def test_edit_only_accepts_unambiguous_grounded_changes():
    vocab = Mock()
    vocab.boilerplate.return_value = False
    vocab.status.side_effect = lambda tag: {
        "tag": tag,
        "status": "unknown" if tag == "invented" else "known",
    }
    changes = [
        {"before": "forest", "after": "invented"},
        {"before": "forest"},
        {"before": "missing", "after": "rain"},
        {"before": "hat", "after": ""},
        {"before": "daytime", "after": "night"},
        {"before": "daytime", "after": "sunset"},
        {"before": "", "after": "night"},
        {"before": "", "after": "wind"},
        {"before": "smile", "after": ""},
    ]
    assert validated_changes(
        changes, ["forest", "hat", "hat", "daytime", "smile"], vocab
    ) == [
        changes[4],
        changes[7],
        changes[8],
    ]


def test_swap_resolves_library_name_without_reordering_other_slots():
    from moire.services.llm.writer import resolve_swaps

    rows = [{"tag": "hestia_(danmachi)", "aliases": []}]
    original = ["other", "nahida_(genshin_impact)"]
    assert resolve_swaps(original, [{"slot": 2, "name": "Hestia"}], rows) == [
        "other",
        "hestia_(danmachi)",
    ]
    assert original[1] == "nahida_(genshin_impact)"


def test_bundled_additions_keep_source_and_filter_each_tag():
    vocab = Mock()
    vocab.boilerplate.side_effect = lambda tag: tag == "masterpiece"
    vocab.status.side_effect = lambda tag: {
        "tag": tag,
        "status": "unknown" if tag == "invented" else "known",
    }
    changes = [
        {
            "before": "soft_lighting",
            "after": "soft_lighting, smile, cinematic_lighting",
        },
        {"before": "forest", "after": "wind, forest, smile, invented, masterpiece"},
        {"before": "", "after": "rain, wind, ,"},
    ]
    assert validated_changes(changes, ["soft_lighting", "forest"], vocab) == [
        {"before": "", "after": tag}
        for tag in ["smile", "cinematic_lighting", "wind", "rain"]
    ]


def test_bundle_only_replaces_with_a_valid_first_tag():
    vocab = Mock()
    vocab.boilerplate.return_value = False
    vocab.status.side_effect = lambda tag: {
        "tag": tag,
        "status": "unknown" if tag == "invented" else "known",
    }
    changes = [
        {"before": "daytime", "after": "night, stars"},
        {"before": "forest", "after": "invented, moon"},
    ]
    assert validated_changes(changes, ["daytime", "forest"], vocab) == [
        {"before": "daytime", "after": "night"},
        {"before": "", "after": "stars"},
        {"before": "", "after": "moon"},
    ]


def test_recommendations_use_distinct_library_ids_and_preserve_other_slots(monkeypatch):
    import asyncio
    from unittest.mock import AsyncMock

    from moire.services.llm import recommend

    rows = [{"tag": "first"}, {"tag": "second"}, {"tag": "third"}]
    monkeypatch.setattr(recommend, "candidates", AsyncMock(return_value=rows))
    monkeypatch.setattr(
        recommend.client,
        "chat_json",
        AsyncMock(
            return_value={
                "picks": [
                    {"id": i, "reason": "Matches the pose"} for i in [2, 2, 99, 1, 3]
                ]
            }
        ),
    )
    original = ["keep", "replace"]
    results = asyncio.run(recommend.recommend(Mock(), "scene", [], original, 2, 3, []))
    assert [r["characters"] for r in results] == [
        ["keep", "second"],
        ["keep", "first"],
        ["keep", "third"],
    ]
    assert all(r["reason"] and not r["changes"] for r in results)
    assert original == ["keep", "replace"]
    single = asyncio.run(recommend.recommend(Mock(), "scene", [], [], 1, 1, []))
    assert len(single) == 1 and single[0]["characters"] == ["second"]


def _setup(monkeypatch, chat):
    from unittest.mock import AsyncMock

    from moire.services.llm import client, writer

    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    g = Mock()
    g.danbooru.tags = {}
    g.boilerplate.return_value = False
    g.status.side_effect = lambda t: {"tag": t, "status": "known"}
    monkeypatch.setattr(writer, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(client, "chat_json", chat)
    return writer


def test_validated_changes_takes_a_list_only():
    import pytest

    from moire.services.llm import client

    with pytest.raises(client.LlmError):
        validated_changes(None, ["hat"], Mock())


async def test_an_answer_with_null_changes_still_proposes(monkeypatch):
    from unittest.mock import AsyncMock

    chat = AsyncMock(
        return_value={"changes": None, "negative_add": ["rain"], "reason": "No rain."}
    )
    writer = _setup(monkeypatch, chat)
    out = await writer.edit("no rain", "hat", ["hat"], "", 1, [])
    (v,) = out["variants"]
    assert v["changes"] == [] and v["negative"] == [{"before": "", "after": "rain"}]


async def test_a_recommendation_asks_once_then_fans_out_otherwise(monkeypatch):
    from unittest.mock import AsyncMock

    chat = AsyncMock(return_value={"changes": [], "recommend_slot": 1})
    writer = _setup(monkeypatch, chat)
    picks = [{"changes": [], "characters": [c], "reason": ""} for c in "abc"]
    rec = AsyncMock(return_value=picks)
    monkeypatch.setattr(writer, "recommend", rec)
    out = await writer.edit("pick someone", "hat", ["hat"], "", 3, [])
    assert chat.await_count == 1 and len(out["variants"]) == 3
    assert rec.await_args.args[5] == 3

    add = {"before": "", "after": "rain"}
    chat = AsyncMock(return_value={"changes": [add], "negative_add": []})
    _setup(monkeypatch, chat)
    out = await writer.edit("add rain", "hat", ["hat"], "", 3, [])
    assert chat.await_count == 3 and len(out["variants"]) == 3


async def test_a_failed_first_proposal_still_fans_out(monkeypatch):
    from unittest.mock import AsyncMock

    from moire.services.llm import client

    add = {"before": "", "after": "rain"}
    chat = AsyncMock(
        side_effect=[client.LlmError("boom"), {"changes": [add]}, {"changes": [add]}]
    )
    writer = _setup(monkeypatch, chat)
    out = await writer.edit("add rain", "hat", ["hat"], "", 3, [])
    assert len(out["variants"]) == 2


async def test_an_open_edit_in_a_chat_says_what_it_changed(monkeypatch):
    from unittest.mock import AsyncMock

    from moire.services.llm import creative

    chat = AsyncMock(return_value={"picks": ["sitting"]})
    writer = _setup(monkeypatch, chat)
    monkeypatch.setattr(
        creative,
        "place",
        lambda t, *_: {"section": "pose" if t == "standing" else "other"},
    )
    out = await writer.edit(
        "different pose", "standing, hat", ["standing", "hat"], "", 1, [], chat=True
    )
    (v,) = out["variants"]
    assert v["changes"][0] == {"before": "standing", "after": "sitting"}
    assert v["reply"] == "A different pose: sitting, hands on lap."
    out = await writer.edit(
        "different pose", "standing, hat", ["standing", "hat"], "", 1, []
    )
    assert "reply" not in out["variants"][0]


async def test_an_open_background_edit_gets_settings_in_its_menu(monkeypatch):
    from unittest.mock import AsyncMock

    from moire.services.llm import creative

    chat = AsyncMock(return_value={"picks": ["park"]})
    writer = _setup(monkeypatch, chat)
    monkeypatch.setattr(
        creative,
        "place",
        lambda t, *_: {"section": "background" if t == "forest" else "other"},
    )
    out = await writer.edit(
        "change the background", "forest, hat", ["forest", "hat"], "", 1, []
    )
    assert (
        "park"
        in chat.await_args.kwargs["schema"]["properties"]["picks"]["items"]["enum"]
    )
    assert out["variants"][0]["changes"] == [{"before": "forest", "after": "park"}]


async def test_a_retry_answering_null_keeps_what_landed_first(monkeypatch):
    from unittest.mock import AsyncMock

    first = {
        "changes": [
            {"before": "gift", "after": ""},
            {"before": "", "after": "invented"},
        ]
    }
    chat = AsyncMock(side_effect=[first, {"changes": None}])
    writer = _setup(monkeypatch, chat)
    writer_g = await writer.grounding()
    writer_g.status.side_effect = lambda t: {
        "tag": t,
        "status": "unknown" if t == "invented" else "known",
    }
    monkeypatch.setattr(writer, "tag_options", Mock(return_value=""))
    out = await writer.edit("wrap the gift", "gift", ["gift"], "", 1, [])
    assert out["variants"][0]["changes"] == [{"before": "gift", "after": ""}]


async def test_an_edit_is_told_what_the_prompt_leaves_unsaid(monkeypatch):
    from unittest.mock import AsyncMock

    chat = AsyncMock(return_value={"changes": [], "negative_add": [], "reply": "ok"})
    writer = _setup(monkeypatch, chat)
    g = await writer.grounding()
    parts = {"1girl": "subject", "outdoors": "background", "full_body": "framing"}
    g.section.side_effect = lambda t: parts.get(t, "other")
    monkeypatch.setattr(writer, "sparks", lambda _g: ["library"])

    await writer.edit(
        "build it out",
        "1girl, outdoors",
        ["1girl", "outdoors"],
        "Character: full_body",
        1,
        [],
        chat=True,
    )
    said = chat.await_args_list[0].args[1][1]["content"]
    assert (
        "doesn't say yet (a note, not a list to fill): pose & action, lighting" in said
    )
    assert "library" not in said  # it has a setting: no setting ideas

    chat.reset_mock()
    await writer.edit("build it out", "1girl", ["1girl"], "", 1, [], chat=True)
    said = chat.await_args_list[0].args[1][1]["content"]
    assert "pose & action, framing, background, lighting" in said
    assert "library" in said
