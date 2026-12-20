"""What the LLM writes is read as prompt syntax and held to the sensitivity
filter: a weight or an escape never hides a tag from it."""

from unittest.mock import AsyncMock, Mock

import pytest

from moire.services.llm import client, feedback, writer
from moire.services.llm.vocab import prompt_pieces
from moire.services.tags import sensitivity as tag_sensitivity, sensitivity_filter

# A neutral stand-in for a tag above the filter.
HIDDEN = "secret_thing"


@pytest.fixture
def filter_on(monkeypatch):
    monkeypatch.setattr(sensitivity_filter, "_max", 0)
    monkeypatch.setattr(
        tag_sensitivity, "level_of", lambda tag: 3 if tag.lower() == HIDDEN else 0
    )


def test_prompt_pieces_read_weights_escapes_and_prose():
    got = prompt_pieces(
        "(red_dress:1.2), hu tao \\(genshin impact\\), <lora:x:0.8>, smile,"
        " she is standing alone in the rain"
    )
    assert got[0] == ("red_dress", "tag", 1.2)
    assert got[1] == ("hu_tao_(genshin_impact)", "tag", 1.0)
    assert ("smile", "tag", 1.0) in got
    assert got[-1][1] == "prose"
    assert not any("lora" in name for name, _, _ in got)


def test_free_text_naming_a_hidden_tag_is_not_allowed(filter_on):
    assert sensitivity_filter.text_allowed("a quiet walk at dusk")
    assert not sensitivity_filter.text_allowed("The Secret Thing at dusk")
    assert not sensitivity_filter.text_allowed("secret_thing")


def test_free_text_is_always_allowed_with_the_filter_off(monkeypatch):
    monkeypatch.setattr(sensitivity_filter, "_max", None)
    assert sensitivity_filter.text_allowed(f"{HIDDEN} at dusk")


def _grounding():
    g = Mock()
    g.boilerplate.return_value = False
    g.status.side_effect = lambda t: {"tag": t, "status": "known"}
    return g


@pytest.mark.asyncio
async def test_a_weighted_hidden_tag_is_hidden_and_weights_kept(monkeypatch, filter_on):
    reply = {
        "title": "Secret thing at dusk",
        "prompt": f"({HIDDEN}:1.3), smile, (rain:1.2), a {HIDDEN.replace('_', ' ')} in a quiet field",
    }
    monkeypatch.setattr(
        client, "run_tools", AsyncMock(return_value=([], '{"x": 1}', False))
    )
    monkeypatch.setattr(client, "parse_json", Mock(return_value=reply))
    out = await writer._one(Mock(), _grounding(), "", [], 0.7, [])
    assert out["terms"] == [
        {"tag": "smile", "status": "known"},
        {"tag": "rain", "status": "known", "weight": 1.2},
    ]
    assert out["hidden"] == 2
    assert out["title"] == ""
    assert "negative" not in out


@pytest.mark.asyncio
async def test_an_edit_reads_a_weighted_addition(monkeypatch):
    g = _grounding()
    got = writer.validated_changes(
        [{"before": "smile", "after": "(grin:1.1), \\(sparkles\\)"}], ["smile"], g
    )
    assert got == [
        {"before": "smile", "after": "grin"},
        {"before": "", "after": "(sparkles)"},
    ]


@pytest.mark.asyncio
async def test_one_failed_variant_keeps_the_others():
    async def ok():
        return {"title": "a"}

    async def bad():
        raise client.LlmError("boom")

    assert await writer._some([ok(), bad(), ok()]) == [{"title": "a"}, {"title": "a"}]
    with pytest.raises(client.LlmError):
        await writer._some([bad()])


def test_a_served_check_leaves_out_what_the_filter_hides(filter_on):
    result = {
        "summary": f"A {HIDDEN.replace('_', ' ')} by a lake.",
        "missed": [{"tag": "lake", "verdict": "absent", "note": f"no {HIDDEN}"}],
        "unwanted": [{"what": HIDDEN, "note": "x"}, {"what": "clutter", "note": "y"}],
        "fixes": [
            {"op": "add", "tag": HIDDEN, "where": "positive", "why": ""},
            {"op": "add", "tag": "lake", "where": "positive", "why": f"more {HIDDEN}"},
        ],
    }
    got = feedback.shown(result)
    assert got["summary"] == ""
    assert got["missed"][0]["note"] == ""
    assert got["unwanted"] == [{"what": "clutter", "note": "y"}]
    assert got["fixes"] == [
        {"op": "add", "tag": "lake", "where": "positive", "why": ""}
    ]


def test_verdicts_are_read_as_stored_names():
    out = feedback.shaped(
        {
            "missed": [
                {"tag": "blue eyes", "verdict": "absent", "note": ""},
                {"tag": "blue_eyes", "verdict": "partial", "note": ""},
            ]
        },
        ["blue_eyes"],
    )
    assert out["missed"] == [{"tag": "blue_eyes", "verdict": "absent", "note": ""}]
