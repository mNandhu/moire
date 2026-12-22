from unittest.mock import AsyncMock, Mock

import pytest

from moire.services.llm import client, writer


@pytest.mark.asyncio
async def test_reference_in_edit_and_write(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(
        client, "probe", AsyncMock(return_value={"vision": True, "model": "local"})
    )
    monkeypatch.setattr(writer, "grounding", AsyncMock(return_value=Mock()))
    monkeypatch.setattr(writer, "_taste", Mock(return_value={}))
    image = {"type": "image_url", "image_url": {"url": "data:image/webp;base64,AAAA"}}
    monkeypatch.setattr(
        writer, "_reference", AsyncMock(return_value=([image], "original scene"))
    )
    chat = AsyncMock(return_value={"changes": [], "swaps": []})
    monkeypatch.setattr(client, "chat_json", chat)
    await writer.edit(
        "fix pose",
        "forest",
        ["forest"],
        "",
        1,
        [],
        reference_id="sample",
        conversation="User: keep the sky",
    )
    edit = chat.call_args.args[1][1]["content"]
    write = AsyncMock(return_value={})
    monkeypatch.setattr(writer, "_one", write)
    await writer.write(
        "fix pose",
        current="forest",
        reference_id="sample",
        use_taste=False,
        conversation="User: keep the sky",
    )
    # What changes least first: the history and the recipe, then the
    # image, then the request.
    for content in (edit, write.call_args.args[3]):
        assert "User: keep the sky" in content[0]["text"]
        assert "forest" in content[0]["text"]
        assert content[1] == image
        assert "original scene" in content[2]["text"]
        assert content[-1]["text"].startswith("Request: fix pose")


@pytest.mark.asyncio
async def test_refining_a_written_prompt_asks_for_all_of_it_back(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(
        client, "probe", AsyncMock(return_value={"vision": True, "model": "m"})
    )
    monkeypatch.setattr(writer, "grounding", AsyncMock(return_value=Mock()))
    monkeypatch.setattr(writer, "visual_context", AsyncMock(return_value=[]))
    monkeypatch.setattr(writer, "sparks", Mock(return_value=["a pier"]))
    monkeypatch.setattr(writer, "look_sparks", Mock(return_value=[]))
    one = AsyncMock(return_value={})
    monkeypatch.setattr(writer, "_one", one)

    async def said(**kw) -> str:
        await writer.write("warmer light", use_taste=False, **kw)
        return "\n".join(part["text"] for part in one.call_args.args[3])

    whole = "Current prompt:\npier\nChange it as asked and return the whole"
    # A reference alone is written from; an open suggestion is revised, the
    # reference still attached.
    ref = {"current": "pier", "reference_id": "sample"}
    assert whole not in await said(**ref)
    assert whole in await said(**ref, open_suggestion=True)
    # All of it turned down: refined from the conversation, no random setting.
    assert "a pier" in await said()
    assert "a pier" not in await said(open_suggestion=True)
    # What it refines is kept: said only with the prompt it is about.
    refined = await said(current="pier", open_suggestion=True)
    assert refined.index(writer.REFINE_WRITTEN) < refined.index("Request: warmer")
    assert writer.REFINE_WRITTEN not in await said(current="pier")
    assert writer.REFINE_WRITTEN not in await said(open_suggestion=True)


@pytest.mark.asyncio
async def test_a_chat_refining_its_first_draft_gets_no_random_setting(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(
        client, "probe", AsyncMock(return_value={"vision": False, "model": "m"})
    )
    g = Mock()
    g.boilerplate.return_value = False
    monkeypatch.setattr(writer, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(writer, "checkpoint_note", AsyncMock(return_value=("", None)))
    monkeypatch.setattr(writer, "sparks", Mock(return_value=["a pier"]))
    monkeypatch.setattr(writer, "look_sparks", Mock(return_value=["ponytail"]))
    answer = '{"reply": "Noted.", "title": "", "prompt": ""}'
    run = AsyncMock(side_effect=lambda cfg, msgs, **kw: (msgs, answer, True))
    monkeypatch.setattr(client, "run_tools", run)
    monkeypatch.setattr(client, "chat_json", AsyncMock(return_value={}))

    async def said(**kw) -> str:
        await writer.write(
            "warmer light",
            chat=True,
            use_taste=False,
            conversation="User: a quiet scene\nAssistant's suggestion, still open: pond",
            **kw,
        )
        return str(run.call_args.args[1])

    first = await said()
    assert "a pier" in first and "ponytail" in first
    refined = await said(open_suggestion=True)
    assert "a pier" not in refined and "ponytail" not in refined
    # A chat's rules say how to refine already.
    assert writer.REFINE_WRITTEN not in refined


@pytest.mark.asyncio
async def test_reference_never_silently_downgrades(monkeypatch):
    monkeypatch.setattr(writer, "_reference", AsyncMock(return_value=([], "scene")))
    with pytest.raises(client.LlmError):
        await writer.visual_context("missing", True)
    with pytest.raises(client.LlmError):
        await writer.visual_context("missing", False)


@pytest.mark.asyncio
async def test_diagnostic_retry_keeps_reference_and_separates_negative_tags(
    monkeypatch,
):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(client, "probe", AsyncMock(return_value={"vision": True}))
    image = {"type": "image_url", "image_url": {"url": "data:image/webp;base64,AAAA"}}
    monkeypatch.setattr(
        writer, "_reference", AsyncMock(return_value=([image], "cross_swimsuit"))
    )
    g = Mock()
    g.danbooru.tags = {"criss-cross_halter": (0, 34431), "cross_swimsuit": (0, 42)}
    g.tagger = set()
    g.boilerplate.return_value = False
    g.section.return_value = "attire"
    g.status.side_effect = lambda t: {
        "tag": t,
        "status": "unknown" if t == "cross_wrapped_swimsuit" else "known",
    }
    monkeypatch.setattr(writer, "grounding", AsyncMock(return_value=g))
    swap = {"before": "cross_swimsuit", "after": "criss-cross_halter"}
    chat = AsyncMock(
        side_effect=[
            {
                "changes": [
                    {"before": "cross_swimsuit", "after": "cross_wrapped_swimsuit"}
                ],
                "negative_add": ["cross", "smile", "rain"],
                "reason": "The symbol is unintended.",
            },
            {"choices": [1]},
        ]
    )
    monkeypatch.setattr(client, "chat_json", chat)
    result = await writer.edit(
        "model doesn't seem to understand cross swimsuit",
        "cross_swimsuit, smile",
        ["cross_swimsuit", "smile"],
        "",
        1,
        [],
        reference_id="sample",
        negative_tags=["rain"],
    )
    # The correction keeps the original image and names the rejected operation.
    msgs = chat.call_args.args[1]
    assert msgs[1]["content"][1] == image
    assert "cross_wrapped_swimsuit" in msgs[-1]["content"]
    assert '"after": "criss-cross_halter"' in msgs[-1]["content"]
    assert '"after": "cross_swimsuit"' not in msgs[-1]["content"]
    (variant,) = result["variants"]
    assert variant["changes"] == [swap]
    assert variant["negative"] == [{"before": "", "after": "cross"}]


@pytest.mark.asyncio
@pytest.mark.parametrize("count", [1, 3])
async def test_creative_pose_keeps_scene_and_fills_duplicate_picks(monkeypatch, count):
    from moire.services.llm import creative

    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(client, "probe", AsyncMock(return_value={"vision": True}))
    image = {"type": "image_url", "image_url": {"url": "data:image/webp;base64,AAAA"}}
    monkeypatch.setattr(
        writer, "_reference", AsyncMock(return_value=([image], "standing"))
    )
    g = Mock()
    g.status.side_effect = lambda t: {"tag": t, "status": "known"}
    g.boilerplate.return_value = False
    monkeypatch.setattr(writer, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(
        creative,
        "place",
        lambda t, *_: {
            "section": "pose"
            if t in {"standing", "hand_on_own_hip", "holding_book"}
            else "other"
        },
    )
    chat = AsyncMock(
        return_value={
            "picks": ["sitting", "sitting", "invalid", "standing", "kneeling"]
        }
    )
    monkeypatch.setattr(client, "chat_json", chat)
    tags = ["standing", "hand_on_own_hip", "smile", "holding_book", "forest"]
    result = await writer.edit(
        "This is good, let's change the pose",
        ", ".join(tags),
        tags,
        "",
        count,
        ["cast"],
        reference_id="test",
        negative_tags=["kneeling"],
    )
    assert chat.await_count == 1
    assert chat.call_args.args[1][1]["content"][1] == image
    options = result["variants"]
    assert len({v["changes"][0]["after"] for v in options}) == count
    for option in options:
        assert [c["before"] for c in option["changes"]] == tags[:2]
        assert option["changes"][0]["after"] not in ("standing", "kneeling", "invalid")
        assert option["characters"] == ["cast"] and not option["negative"]


def test_open_edits_leave_specific_and_compound_instructions_to_normal_writer():
    from moire.services.llm.creative import open_facet

    assert open_facet("Let’s try a different pose!") == "pose"
    assert open_facet("Change the expression") == "expression"
    for request in (
        "Change the pose to sitting",
        "Don't change the pose",
        "Change the lighting, change the pose",
    ):
        assert open_facet(request) is None


@pytest.mark.asyncio
async def test_the_write_prompt_keeps_what_changes_least_first(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(
        client, "probe", AsyncMock(return_value={"vision": False, "model": "m"})
    )
    monkeypatch.setattr(writer, "grounding", AsyncMock(return_value=Mock()))
    monkeypatch.setattr(writer, "_taste", Mock(return_value={}))
    monkeypatch.setattr(writer, "profile_text", Mock(return_value="TASTE"))
    monkeypatch.setattr(
        writer, "checkpoint_note", AsyncMock(return_value=("CHECKPOINT", None))
    )
    one = AsyncMock(return_value={})
    monkeypatch.setattr(writer, "_one", one)
    for chat in (True, False):
        await writer.write("a garden", current="hat", chat=chat)
        system = one.call_args.args[2]
        # One answer shape, after the rules (and the chat), before taste.
        assert system.count("reply with JSON only") == 1
        assert ('"reply"' in system) is chat
        order = [RULE_END, writer._output(chat), "TASTE", "CHECKPOINT"]
        if chat:
            order.insert(1, writer.CHAT)
        at = [system.index(x) for x in order]
        assert at == sorted(at)


RULE_END = writer.RULES[-40:]
