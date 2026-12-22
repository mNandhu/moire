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
    from moire.services.llm.writer import resolve_cast

    rows = [{"tag": "hestia_(danmachi)", "aliases": []}]
    original = ["other", "nahida_(genshin_impact)"]
    assert resolve_cast(original, [{"slot": 2, "name": "Hestia"}], rows) == [
        "other",
        "hestia_(danmachi)",
    ]
    assert original[1] == "nahida_(genshin_impact)"


def test_cast_changes_add_remove_and_add_a_second():
    import pytest

    from moire.services.llm import client
    from moire.services.llm.writer import resolve_cast

    rows = [
        {"tag": "alice_(series)", "aliases": [], "name": "Alice"},
        {"tag": "bob_(series)", "aliases": ["bobby"], "name": None},
    ]
    # To an empty cast, beside one already there, and once only.
    assert resolve_cast([], [{"slot": 0, "name": "Alice"}], rows) == ["alice_(series)"]
    assert resolve_cast(["bob_(series)"], [{"slot": 2, "name": "alice"}], rows) == [
        "bob_(series)",
        "alice_(series)",
    ]
    assert resolve_cast(["bob_(series)"], [{"slot": 0, "name": "bobby"}], rows) == [
        "bob_(series)"
    ]
    # Removed by an empty name; the others keep their order.
    assert resolve_cast(
        ["x", "bob_(series)", "y"], [{"slot": 1, "name": ""}], rows
    ) == ["bob_(series)", "y"]
    with pytest.raises(client.LlmError):
        resolve_cast([], [{"slot": 1, "name": ""}], rows)
    with pytest.raises(client.LlmError):
        resolve_cast(["x"], [{"slot": 0, "name": "nobody"}], rows)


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


async def test_unknown_tag_with_no_options_keeps_what_landed_first(monkeypatch):
    from unittest.mock import AsyncMock

    first = {
        "changes": [
            {"before": "gift", "after": ""},
            {"before": "", "after": "invented"},
        ]
    }
    chat = AsyncMock(return_value=first)
    writer = _setup(monkeypatch, chat)
    writer_g = await writer.grounding()
    writer_g.status.side_effect = lambda t: {
        "tag": t,
        "status": "unknown" if t == "invented" else "known",
    }
    monkeypatch.setattr(writer, "tag_options", Mock(return_value=""))
    out = await writer.edit("wrap the gift", "gift", ["gift"], "", 1, [])
    assert out["variants"][0]["changes"] == [{"before": "gift", "after": ""}]
    chat.assert_awaited_once()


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


async def test_a_refinement_of_an_open_suggestion_skips_the_facet_shortcut(
    monkeypatch,
):
    from unittest.mock import AsyncMock

    from moire.services.llm import creative

    chat = AsyncMock(return_value={"changes": [], "reply": "Sitting, then."})
    writer = _setup(monkeypatch, chat)
    shortcut = AsyncMock(return_value=[{"changes": [], "characters": []}])
    monkeypatch.setattr(writer, "alternatives", shortcut)
    monkeypatch.setattr(creative, "place", lambda t, *_: {"section": "other"})
    monkeypatch.setattr(writer, "sparks", lambda _g: ["library"])
    await writer.edit(
        "another pose", "hat", ["hat"], "", 1, [], chat=True, open_suggestion=True
    )
    shortcut.assert_not_awaited()
    assert chat.await_args.kwargs["name"] == "edit_prompt"
    # A pose refinement gets no setting ideas.
    assert "library" not in chat.await_args.args[1][1]["content"]
    await writer.edit("another pose", "hat", ["hat"], "", 1, [], chat=True)
    shortcut.assert_awaited_once()


async def test_a_refinement_outside_a_chat_asks_for_the_whole_suggestion_back(
    monkeypatch,
):
    from unittest.mock import AsyncMock

    chat = AsyncMock(return_value={"changes": [{"before": "", "after": "smile"}]})
    writer = _setup(monkeypatch, chat)
    history = "User: friendlier\nAssistant's suggestion, still open: Prompt +smile"

    async def said(**extra) -> tuple[str, str]:
        chat.reset_mock()
        await writer.edit("less red", "hat", ["hat"], "", 1, [], **extra)
        system, user = chat.await_args_list[0].args[1][:2]
        return system["content"], user["content"]

    _, plain = await said()
    assert "still open" not in plain
    system, refined = await said(conversation=history, open_suggestion=True)
    assert history in refined
    # Read before the request: what to do with it.
    assert refined.index(writer.REFINE) < refined.index("Request: less red")
    assert writer.CHAT not in system
    # In a chat the rules say it already.
    _, chatted = await said(conversation=history, open_suggestion=True, chat=True)
    assert writer.REFINE not in chatted


async def test_setting_ideas_only_when_the_request_asks_for_scene_content(
    monkeypatch,
):
    from unittest.mock import AsyncMock

    chat = AsyncMock(return_value={"changes": [], "reply": "ok"})
    writer = _setup(monkeypatch, chat)
    g = await writer.grounding()
    g.section.side_effect = lambda t: "other"
    monkeypatch.setattr(writer, "sparks", lambda _g: ["library"])

    await writer.edit(
        "why did the eyes turn red?", "1girl", ["1girl"], "", 1, [], chat=True
    )
    said = chat.await_args_list[0].args[1][1]["content"]
    assert "background" in said  # the missing parts are still said
    assert "library" not in said and writer.BUILD not in said

    chat.reset_mock()
    await writer.edit("put her somewhere", "1girl", ["1girl"], "", 1, [], chat=True)
    said = chat.await_args_list[0].args[1][1]["content"]
    assert "library" in said and writer.BUILD in said


async def test_fewer_options_than_asked_say_so(monkeypatch):
    from unittest.mock import AsyncMock

    from moire.services.llm import client

    add = {"before": "", "after": "rain"}
    chat = AsyncMock(
        side_effect=[
            {"changes": [add], "reply": "Rain."},
            client.LlmError("boom"),
            client.LlmError("boom"),
        ]
    )
    writer = _setup(monkeypatch, chat)
    out = await writer.edit("add rain", "hat", ["hat"], "", 3, [], chat=True)
    assert len(out["variants"]) == 1 and out["failed"] == 2
    assert out["variants"][0]["calls"][-1]["did"] == "Only 1 of 3 options came back"

    chat = AsyncMock(return_value={"changes": [add]})
    _setup(monkeypatch, chat)
    out = await writer.edit("add rain", "hat", ["hat"], "", 2, [])
    assert "failed" not in out and len(out["variants"]) == 2


async def test_a_cast_change_adds_a_character_to_an_empty_cast(monkeypatch):
    from unittest.mock import AsyncMock

    chat = AsyncMock(
        return_value={"changes": [], "cast_changes": [{"slot": 0, "name": "Alice"}]}
    )
    writer = _setup(monkeypatch, chat)
    rows = [{"tag": "alice_(series)", "aliases": [], "name": "Alice"}]
    monkeypatch.setattr(writer.pages, "listing", AsyncMock(return_value=rows))
    out = await writer.edit("add alice", "hat", ["hat"], "", 1, [])
    assert out["variants"][0]["characters"] == ["alice_(series)"]
    assert chat.await_count == 1  # an answer about the cast looks no tag up


async def test_unknown_tag_repair_keeps_valid_edits_and_obeys_brief(monkeypatch):
    from unittest.mock import AsyncMock

    from moire.services.llm import brief

    remove = {"before": "hat", "after": ""}
    unknown = {"before": "", "after": "candid"}
    chat = AsyncMock(
        side_effect=[
            {"changes": [remove, unknown], "reply": "I've added distant figures."},
            {"choices": [1]},
        ]
    )
    writer = _setup(monkeypatch, chat)
    g = await writer.grounding()
    g.status.side_effect = lambda t: {
        "tag": t,
        "status": "unknown" if t == "candid" else "known",
    }
    monkeypatch.setattr(writer, "tag_options", Mock(return_value=""))
    run = writer._Edit(
        cfg=Mock(),
        g=g,
        text="Remove the hat and try a candid pose.",
        tags=["hat"],
        characters=[],
        negative_tags=[],
        reference_id=None,
        chat=True,
        messages=[],
        temperature=0.2,
        rules=AsyncMock(
            return_value=brief.Rules(
                None, {"avoid": [{"text": "walking"}]}, "Try a candid pose."
            )
        ),
    )

    v = await run.proposal()
    assert v["changes"] == [remove, {"before": "", "after": "mid_step"}]
    assert "mid step" in v["reply"]
    assert "figures" not in v["reply"]
    assert chat.await_args.kwargs["name"] == "repair_tags"
    assert '"after": "mid_step"' in chat.await_args.args[1][-1]["content"]
    assert '"walking"' not in chat.await_args.args[1][-1]["content"]
    assert chat.await_count == 2


async def test_unknown_negative_tag_repair_can_decline(monkeypatch):
    from unittest.mock import AsyncMock

    chat = AsyncMock(
        side_effect=[
            {
                "changes": [],
                "negative_add": ["candid"],
                "reply": "I've excluded the people.",
            },
            {"choices": [0]},
        ]
    )
    writer = _setup(monkeypatch, chat)
    g = await writer.grounding()
    g.status.side_effect = lambda t: {
        "tag": t,
        "status": "unknown" if t == "candid" else "known",
    }
    monkeypatch.setattr(writer, "tag_options", Mock(return_value=""))
    run = writer._Edit(
        cfg=Mock(),
        g=g,
        text="Exclude candid poses.",
        tags=["hat"],
        characters=[],
        negative_tags=[],
        reference_id=None,
        chat=True,
        messages=[],
        temperature=0.2,
    )
    v = await run.proposal()
    assert v["changes"] == v["negative"] == []
    assert v["reply"].startswith("None of the suggested edits could be applied")
    assert "people" not in v["reply"]
    assert '"section": "negative"' in chat.await_args.args[1][-1]["content"]
    assert chat.await_count == 2


async def test_brief_exception_reply_does_not_claim_unproposed_people(monkeypatch):
    from unittest.mock import AsyncMock

    from moire.services.llm import brief

    change = {"before": "", "after": "blurry_background"}
    chat = AsyncMock(
        return_value={
            "changes": [change],
            "reply": "I've added a blurry background to make room for distant figures.",
            "reason": "The figures are now visible.",
        }
    )
    writer = _setup(monkeypatch, chat)
    request = "Just for this one, add people in the background."
    run = writer._Edit(
        cfg=Mock(),
        g=await writer.grounding(),
        text=request,
        tags=["empty_street"],
        characters=[],
        negative_tags=[],
        reference_id=None,
        chat=True,
        messages=[],
        temperature=0.2,
        rules=AsyncMock(
            return_value=brief.Rules(
                None, {"avoid": [{"text": "people in the background"}]}, request
            )
        ),
    )
    v = await run.proposal()
    assert v["changes"] == [change]
    assert v["reply"] == "I'd add blurry background."
    assert v["reason"] == ""
    assert chat.await_count == 1


def test_recovery_of_a_people_tag_keeps_the_subject(monkeypatch):
    from moire.services.llm import writer

    g = Mock()
    g.boilerplate.return_value = False
    g.status.side_effect = lambda tag: {"tag": tag, "status": "known"}
    monkeypatch.setattr(
        writer, "tag_options", Mock(return_value="blurry_background (9999)")
    )
    assert writer._recovery_options(g, "blurry_people_in_background") == [
        "people",
        "crowd",
    ]


async def test_read_only_reference_keeps_description_and_skips_recovery(monkeypatch):
    from unittest.mock import AsyncMock

    chat = AsyncMock(
        return_value={
            "changes": [],
            "negative_add": ["candid"],
            "reply": "I see a red umbrella. I've excluded candid poses.",
        }
    )
    writer = _setup(monkeypatch, chat)
    g = await writer.grounding()
    g.status.side_effect = lambda t: {
        "tag": t,
        "status": "unknown" if t == "candid" else "known",
    }
    run = writer._Edit(
        cfg=Mock(),
        g=g,
        text="What do you see? Don't change anything yet.",
        tags=["hat"],
        characters=[],
        negative_tags=[],
        reference_id="image",
        chat=True,
        messages=[],
        temperature=0.2,
    )

    v = await run.proposal()
    assert v["changes"] == v["negative"] == []
    assert v["reply"] == "I see a red umbrella."
    assert chat.await_count == 1


def test_a_reply_from_the_edits_alone_reads_as_a_sentence():
    from moire.services.llm import writer

    def edit(before, after):
        return {"before": before, "after": after}

    assert writer.suggested([], []) == ""
    assert (
        writer.suggested(
            [edit("", "fog"), edit("", "dim_lighting"), edit("street", "")],
            [edit("", "warm_colors")],
        )
        == "I'd add fog and dim lighting, and take out street, and keep out warm colors."
    )
    assert writer.suggested([edit("day", "night")], []) == "I'd swap day for night."
    many = [edit("", x) for x in ("a", "b", "c", "d", "e", "f")]
    assert writer.suggested(many, []) == "I'd add a, b, c and 3 more."
