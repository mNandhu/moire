"""The working brief: how a request carries it, and what of the model's
additions to it are kept."""

from unittest.mock import AsyncMock, Mock

import pydantic
import pytest

from moire.api import llm as llm_api
from moire.services.llm import (
    brief_capture,
    brief_text,
    brief,
    client,
    changes,
    clash,
    creative,
    edit_loop,
    edit_prompts,
    editor,
    replies,
    style,
    turns,
    vocab,
    writer,
)


def _brief(**kw) -> brief.Brief:
    return brief.Brief.model_validate(kw)


def test_an_empty_brief_renders_nothing():
    assert brief_text.render(None) == ""
    assert brief_text.render(_brief()) == ""


def test_a_verdict_without_a_reason_says_so():
    text = brief_text.render(
        _brief(
            feel="quiet, rainy, a little lonely",
            keep=[{"text": "film grain", "why": "it feels like an old photo"}],
            avoid=[{"text": "glossy lighting"}],
            verdicts=[
                {"image": "#4", "verdict": "off"},
                {"image": "#2", "verdict": "works", "facet": "light"},
            ],
            baseline="#2",
        )
    )
    assert text.splitlines()[0].startswith("Working brief")
    assert "Feel: quiet, rainy, a little lonely" in text
    assert "Keep: film grain (why: it feels like an old photo)" in text
    assert "Avoid: glossy lighting" in text
    assert "#4 is off (reason not given)" in text
    assert "#2 works for light" in text
    assert "Building from: #2" in text


def test_the_gist_beside_the_request_carries_the_latest_criticism():
    assert brief_text.steer(None) == "" and brief_text.steer(_brief()) == ""
    line = brief_text.steer(
        _brief(
            feel="quiet and rainy",
            avoid=[{"text": "lens flare"}],
            verdicts=[
                {"image": "#1", "verdict": "off", "note": "too dark"},
                {"image": "#2", "verdict": "works"},
                {"image": "#3", "verdict": "off", "said": "the birds look pasted on"},
                {"image": "#4", "verdict": "mixed"},
            ],
        )
    )
    assert "feel quiet and rainy" in line and "avoid lens flare" in line
    # The two latest that aren't "works", as the block words them.
    assert '#3 is off, in their words: "the birds look pasted on"' in line
    assert "#4 is mixed (reason not given)" in line
    assert "#1" not in line and "#2" not in line
    only = brief_text.steer(_brief(verdicts=[{"image": "#5", "verdict": "off"}]))
    assert "#5 is off (reason not given)" in only


def test_a_long_brief_stays_in_bounds_and_keeps_every_line():
    many = [{"text": "x" * 190, "why": "y" * 190} for _ in range(brief.MAX_ITEMS)]
    text = brief_text.render(
        _brief(
            feel="f" * 300,
            keep=many,
            change=many,
            avoid=many,
            concerns=many,
            verdicts=[
                {"image": f"#{i}", "verdict": "off", "note": "n" * 300}
                for i in range(brief.MAX_VERDICTS)
            ],
        )
    )
    assert len(text) <= brief.MAX_CHARS
    for label in (
        "Feel:",
        "Keep:",
        "Change:",
        "Avoid:",
        "Open concerns:",
        "User verdicts:",
    ):
        assert label in text


def test_the_request_limits_the_brief():
    with pytest.raises(pydantic.ValidationError):
        llm_api.EditBody(
            text="x",
            current="",
            tags=[],
            layers="",
            brief={"keep": [{"text": "a"}] * (brief.MAX_ITEMS + 1)},
        )
    with pytest.raises(pydantic.ValidationError):
        llm_api.WriteBody(
            text="x", brief={"verdicts": [{"image": "#1", "verdict": "great"}]}
        )


MESSAGE = (
    "Keep the grain and the empty space, lose the glossy lighting. "
    "Something feels off about #4 because it looks like an advert."
)


def test_only_additions_quoting_the_user_are_kept():
    got = brief_capture.grounded(
        {
            "keep": [
                {"text": "film grain", "said": "keep the grain"},
                {"text": "warm palette", "said": "the user loves warm colours"},
            ],
            "avoid": [
                {
                    "text": "glossy lighting",
                    "said": "lose the glossy lighting",
                    "why": "too commercial",
                }
            ],
            "verdict": {
                "image": "#4",
                "verdict": "off",
                "said": "something feels off about #4",
                "why": "it looks like an advert",
            },
            "feel": {"text": "dreamy", "said": "dreamy"},
        },
        MESSAGE,
    )
    assert got["keep"] == [{"text": "film grain", "said": "keep the grain"}]
    # A reason it made up stays unknown.
    assert got["avoid"] == [
        {"text": "glossy lighting", "said": "lose the glossy lighting"}
    ]
    assert got["verdict"] == {
        "verdict": "off",
        "said": "something feels off about #4",
        "image": "#4",
        "why": "it looks like an advert",
    }
    assert "feel" not in got


def test_nothing_quoted_adds_nothing():
    assert brief_capture.grounded(None, MESSAGE) == {}
    # Words the message doesn't have.
    assert brief_capture.grounded({"keep": "violin music"}, MESSAGE) == {}
    assert (
        brief_capture.grounded({"keep": [{"text": "a", "said": "an"}]}, MESSAGE) == {}
    )
    assert (
        brief_capture.grounded(
            {"verdict": {"verdict": "bad", "said": "something feels off"}}, MESSAGE
        )
        == {}
    )
    # An image only as the conversation names one.
    v = brief_capture.grounded(
        {
            "verdict": {
                "verdict": "off",
                "said": "something feels off",
                "image": "img_4.png",
            }
        },
        MESSAGE,
    )
    assert "image" not in v["verdict"]


def test_an_addition_over_the_sensitivity_filter_is_dropped(monkeypatch):
    from moire.services.tags import sensitivity_filter

    monkeypatch.setattr(
        sensitivity_filter, "text_allowed", lambda t: "grain" not in (t or "")
    )
    got = brief_capture.grounded(
        {
            "keep": [{"text": "film grain", "said": "keep the grain"}],
            "avoid": [{"text": "glossy", "said": "lose the glossy lighting"}],
        },
        MESSAGE,
    )
    assert "keep" not in got and got["avoid"]


def test_the_brief_goes_between_the_history_and_the_current_state():
    conversation = "User: a rainy street\nAssistant: Here.\nNow:\nLocked: Prompt"
    out = brief_text.with_brief(conversation, "Working brief (x):\nKeep: grain")
    assert (
        out.index("Assistant: Here.") < out.index("Working brief") < out.index("Now:")
    )
    assert out.endswith("Now:\nLocked: Prompt")
    assert brief_text.with_brief("", "B") == "B"
    assert brief_text.with_brief(conversation, "") == conversation


def _edit_setup(monkeypatch, answer, captured=None):
    captured = captured or {}
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    g = Mock()
    g.danbooru.tags = {}
    g.boilerplate.return_value = False
    g.status.side_effect = lambda t: {"tag": t, "status": "known"}
    g.section.return_value = "other"
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(turns, "checkpoint_note", AsyncMock(return_value=("", None)))
    monkeypatch.setattr(editor, "open_facet", lambda _t: None)
    monkeypatch.setattr(editor, "missing_parts", lambda *_: [])
    chat = AsyncMock(
        side_effect=lambda cfg, msgs, **kw: (
            dict(captured) if kw.get("name") == "brief_capture" else answer
        )
    )
    monkeypatch.setattr(client, "chat_json", chat)
    return chat


def _asked(chat, name="edit_prompt"):
    """The messages of the mocked chat's last call named ``name``."""
    return [c for c in chat.call_args_list if c.kwargs.get("name") == name][-1].args[1]


HISTORY = "User: a quiet rainy street\nAssistant: Here is a draft.\n"
#: The check of the selected image found every prompted tag.
NOW = "Now:\nSelected image check (AI Insights):\nThe tagger found 5 of the prompted tags."


async def test_a_chat_edit_reads_the_brief_after_the_history(monkeypatch):
    chat = _edit_setup(
        monkeypatch, {"find_images": {}, "reply": "Sure.", "changes": []}
    )
    rejected = _brief(
        verdicts=[{"image": "#4", "verdict": "off"}], keep=[{"text": "film grain"}]
    )
    await editor.edit(
        "make it calmer",
        "rain, street",
        ["rain", "street"],
        "",
        1,
        [],
        conversation=HISTORY + NOW,
        chat=True,
        brief=rejected,
    )
    system, user = _asked(chat)
    assert brief_text.INSTRUCTIONS in system["content"]
    text = user["content"]
    # History, then the brief, then the current state and the recipe.
    assert (
        text.index("Assistant: Here is a draft.")
        < text.index("Working brief")
        < text.index("\nNow:\n")
    )
    assert text.index("\nNow:\n") < text.index("Prompt: rain, street")
    # The user's rejection stands beside a check that found every tag.
    assert "#4 is off (reason not given)" in text
    assert "The tagger found 5 of the prompted tags." in text
    assert "never call it a success" in system["content"]


async def test_a_changed_brief_keeps_the_start_of_the_request(monkeypatch):
    chat = _edit_setup(
        monkeypatch, {"find_images": {}, "reply": "Sure.", "changes": []}
    )
    sent = []
    for b in (
        _brief(keep=[{"text": "grain"}]),
        _brief(keep=[{"text": "grain"}], avoid=[{"text": "gloss"}]),
    ):
        await editor.edit(
            "calmer",
            "rain",
            ["rain"],
            "",
            1,
            [],
            conversation=HISTORY + NOW,
            chat=True,
            brief=b,
        )
        sent.append(_asked(chat))
    assert sent[0][0] == sent[1][0]
    first, second = sent[0][1]["content"], sent[1][1]["content"]
    start = first.index("Working brief")
    assert first[:start] == second[:start]


async def test_a_background_edit_gets_no_brief(monkeypatch):
    chat = _edit_setup(monkeypatch, {"changes": []})
    await editor.edit(
        "calmer", "rain", ["rain"], "", 1, [], brief=_brief(keep=[{"text": "grain"}])
    )
    system, user = _asked(chat)
    assert "Working brief" not in user["content"]
    assert brief_text.INSTRUCTIONS not in system["content"]


async def test_a_chat_edit_returns_what_the_user_said_for_the_brief(monkeypatch):
    chat = _edit_setup(
        monkeypatch,
        {
            "find_images": {},
            "reply": "Grain stays.",
            "changes": [{"before": "", "after": "film_grain"}],
        },
        captured={
            "keep": [
                {"text": "film grain", "said": "keep the grain"},
                {"text": "people", "said": "the user wants a crowd"},
            ],
            "verdict": {
                "verdict": "off",
                "said": "something feels off about #4",
                "image": "#4",
            },
        },
    )
    out = await editor.edit(MESSAGE, "rain", ["rain"], "", 1, [], chat=True)
    (v,) = out["variants"]
    assert v["brief"] == {
        "keep": [{"text": "film grain", "said": "keep the grain"}],
        "verdict": {
            "verdict": "off",
            "said": "something feels off about #4",
            "image": "#4",
        },
    }
    assert any(d.startswith("History sent") for d in v["diagnostics"])
    # Read by a call of its own: the edit's answer has no field for it.
    (capture,) = [c for c in chat.call_args_list if c.kwargs["name"] == "brief_capture"]
    assert MESSAGE in capture.args[1][1]["content"]
    assert "brief_update" not in str(edit_prompts.CHAT_EDIT_SCHEMA)


async def test_a_chat_write_carries_the_brief_and_returns_its_update(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(
        client, "probe", AsyncMock(return_value={"vision": False, "model": "m"})
    )
    g = Mock()
    g.boilerplate.return_value = False
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(turns, "checkpoint_note", AsyncMock(return_value=("", None)))
    monkeypatch.setattr(style, "sparks", lambda _g: [])
    monkeypatch.setattr(style, "look_sparks", lambda _g: [])
    # A thread's first message goes this way: its answer comes as free text
    # after the tool rounds, so the brief is read by its own call.
    answer = '{"reply": "Noted.", "title": "", "prompt": ""}'
    run = AsyncMock(side_effect=lambda cfg, msgs, **kw: (msgs, answer, True))
    monkeypatch.setattr(client, "run_tools", run)
    chat = AsyncMock(
        return_value={
            # Strings where entries go, as a small model writes them.
            "avoid": "glossy lighting",
            "keep": [{"text": "crowds", "said": "lots of people"}],
        }
    )
    monkeypatch.setattr(client, "chat_json", chat)
    out = await writer.write(
        MESSAGE,
        chat=True,
        use_taste=False,
        conversation=HISTORY + NOW,
        brief=_brief(feel="quiet and lonely"),
    )
    msgs = run.call_args.args[1]
    assert brief_text.INSTRUCTIONS in msgs[0]["content"]
    text = msgs[1]["content"][0]["text"]
    assert (
        text.index("Here is a draft.")
        < text.index("Feel: quiet and lonely")
        < text.index("\nNow:\n")
    )
    assert "brief_update" not in msgs[0]["content"]
    (v,) = out["variants"]
    assert v["brief"] == {
        "avoid": [{"text": "glossy lighting", "said": "lose the glossy lighting"}]
    }


# What the message adds, however the model writes it down (M1.1).

ASKED = "I want it dreamy. Keep the haze and the soft focus, drop the lens flare, it looks cheap."


def test_entries_come_from_the_users_words():
    got = brief_capture.grounded(
        {
            # One string for two entries, as a small model writes them.
            "keep": "haze, soft focus",
            # A reason quoted where the entry's own words go.
            "avoid": [
                {"text": "lens flare", "said": "it looks cheap"},
                {"text": "sparkles", "said": "drop the lens flare"},
            ],
            "feel": "dreamy",
            "said": "I want it dreamy",
        },
        ASKED,
    )
    assert [n["text"] for n in got["keep"]] == ["haze", "soft focus"]
    assert all(n["said"] == "Keep the haze and the soft focus" for n in got["keep"])
    # Anchored to the words that name it; the made-up one is dropped.
    assert got["avoid"] == [{"text": "lens flare", "said": "drop the lens flare"}]
    assert got["feel"] == {"text": "dreamy", "said": "I want it dreamy"}


def test_a_take_back_names_an_entry_of_the_brief():
    b = _brief(avoid=[{"text": "lanterns"}])
    got = brief_capture.grounded(
        {
            "drop": [
                {"text": "lanterns", "said": "bring the lanterns back"},
                {"text": "birds", "said": "bring the lanterns back"},
            ]
        },
        "Actually, bring the lanterns back.",
        b,
    )
    assert got == {"drop": ["lanterns"]}


async def test_a_failed_capture_adds_nothing(monkeypatch):
    monkeypatch.setattr(
        client, "chat_json", AsyncMock(side_effect=client.LlmError("x"))
    )
    assert await brief_capture.capture(Mock(), ASKED, None) == {}


def test_edits_are_held_to_the_keep_and_avoid_lists():
    b = _brief(
        avoid=[{"text": "birds"}, {"text": "lens flare"}], keep=[{"text": "haze"}]
    )
    rules = brief.Rules(b, None, "make it livelier")
    kept, held = brief.check(
        [
            {"before": "", "after": "flock_of_birds"},  # a variant counts
            {"before": "", "after": "lens_flare"},
            {"before": "haze", "after": "fog"},
            {"before": "", "after": "lantern"},
        ],
        rules,
    )
    assert kept == [{"before": "", "after": "lantern"}]
    assert [why for _, why in held] == [
        "the brief avoids birds",
        "the brief avoids lens flare",
        "the brief keeps haze",
    ]
    # The latest message wins: a one-off or a correction names the thing.
    once = brief.Rules(b, None, "Just this once, add a few birds. Remove the haze too.")
    assert once.avoided("flock_of_birds") is None
    assert once.kept("haze") is None
    # Named only to keep it out, it stays out.
    assert brief.Rules(b, None, "no birds, add a lantern").avoided("bird") == "birds"
    # What the message itself adds counts, and what it takes back goes.
    now = brief.Rules(
        b,
        {"avoid": [{"text": "neon glow", "said": "x"}], "drop": ["lens flare"]},
        "x",
    )
    assert now.avoided("neon_glow") == "neon glow"
    assert now.avoided("lens_flare") is None


async def test_an_edit_against_the_brief_is_left_out_and_the_reply_agrees(monkeypatch):
    _edit_setup(
        monkeypatch,
        {
            "find_images": {},
            "reply": "I've added a lens flare for sparkle. A lantern gives it warmth.",
            "changes": [
                {"before": "", "after": "lens_flare"},
                {"before": "", "after": "lantern"},
            ],
        },
        # Said in this very message: it holds this answer too.
        captured={"avoid": [{"text": "lens flare", "said": "lose the lens flare"}]},
    )
    out = await editor.edit(
        "lose the lens flare and make it warmer",
        "rain",
        ["rain"],
        "",
        1,
        [],
        chat=True,
    )
    (v,) = out["variants"]
    assert v["changes"] == [{"before": "", "after": "lantern"}]
    assert v["reply"] == (
        "A lantern gives it warmth. Left out: lens flare (the brief avoids lens flare)."
    )
    assert any("Rejected (the brief avoids lens flare)" in d for d in v["diagnostics"])


def test_the_reply_agrees_with_the_edits_that_survived():
    held = {"dark_alley": "not a tag the app knows"}
    assert (
        replies.reconciled(
            "I swapped in a dark alley. The rain stays heavy.",
            ["dark_alley"],
            [],
            [],
            held,
        )
        == "The rain stays heavy. Left out: dark alley (not a tag the app knows)."
    )
    # A claim with nothing behind it.
    assert replies.reconciled(
        "I've added a few people walking by.", [], [], [], {}
    ) == ("Nothing was changed.")
    # A claim about something other than what the edit does.
    lantern = [{"before": "", "after": "lantern"}]
    assert (
        replies.reconciled(
            "I've added people walking by. A light source helps.", [], lantern, [], {}
        )
        == "A light source helps."
    )
    assert replies.reconciled("I've added a lantern.", [], lantern, [], {}) == (
        "I've added a lantern."
    )
    # Nothing left to say: what survived speaks for itself.
    assert replies.reconciled("I've added people.", [], lantern, [], {}) == (
        "Here is what I'd change."
    )


def test_a_later_round_edits_what_an_earlier_one_only_proposed():
    tags = ["rain", "street"]
    earlier = changes.pending_tags(
        [
            {"before": "", "after": "glowing_paper_lanterns"},
            {"before": "rain", "after": ""},
        ],
        tags,
    )
    assert earlier == {"glowing_paper_lanterns"}
    out = {"changes": [{"before": "glowing_paper_lanterns", "after": "paper_lantern"}]}
    assert changes.rebase(out, earlier, tags) == {"glowing_paper_lanterns"}
    assert out["changes"] == [{"before": "", "after": "paper_lantern"}]
    # A tag the prompt has is edited as before.
    out = {"changes": [{"before": "rain", "after": "heavy_rain"}]}
    assert changes.rebase(out, earlier, tags) == set()
    assert out["changes"][0]["before"] == "rain"


async def test_the_facet_shortcut_leaves_out_what_the_brief_avoids(monkeypatch):

    g = Mock()
    g.boilerplate.return_value = False
    g.status.side_effect = lambda t: {"tag": t, "status": "known"}
    chat = AsyncMock(return_value={"picks": []})
    monkeypatch.setattr(client, "chat_json", chat)
    rules = brief.Rules(
        _brief(avoid=[{"text": "candlelight"}], keep=[{"text": "rim lighting"}]),
        None,
        "change the lighting",
    )
    options = await creative.alternatives(
        Mock(),
        g,
        "lighting",
        ["rim_lighting", "dramatic_lighting"],
        [],
        [],
        3,
        "ctx",
        rules=rules,
    )
    asked = chat.call_args.args[1][1]["content"]
    assert "candlelight" not in asked
    assert "to replace: ['dramatic_lighting']" in asked
    assert all(c["before"] != "rim_lighting" for o in options for c in o["changes"])
    assert "working brief" in chat.call_args.args[1][0]["content"]


async def test_a_shortcut_with_every_option_held_falls_through(monkeypatch):
    chat = _edit_setup(
        monkeypatch,
        {
            "find_images": {},
            "reply": "A lantern, then.",
            "changes": [{"before": "", "after": "lantern"}],
        },
    )
    monkeypatch.setattr(editor, "open_facet", lambda _t: "lighting")
    monkeypatch.setattr(
        editor,
        "alternatives",
        AsyncMock(
            return_value=[
                {
                    "changes": [{"before": "", "after": "lens_flare"}],
                    "negative": [],
                    "characters": [],
                    "reason": "",
                }
            ]
        ),
    )
    out = await editor.edit(
        "change the lighting",
        "rain",
        ["rain"],
        "",
        1,
        [],
        chat=True,
        brief=_brief(avoid=[{"text": "lens flare"}]),
    )
    (v,) = out["variants"]
    assert v["changes"] == [{"before": "", "after": "lantern"}]
    assert editor.alternatives.call_args.args[-1].avoid == ["lens flare"]
    # The brief's gist sits beside the request.
    (_, user) = _asked(chat)
    assert "The working brief in short" in user["content"]
    assert user["content"].index("Request:") < user["content"].index("in short")


def test_a_written_draft_is_held_to_the_brief():
    g = Mock()
    g.boilerplate.return_value = False
    g.status.side_effect = lambda t: {
        "tag": t,
        "status": "known" if t in ("haze", "soft_focus") else "unknown",
    }
    v = {
        "terms": [{"tag": "lens_flare"}, {"tag": "haze"}],
        "reply": "I've added a lens flare. Haze softens it.",
    }
    rules = brief.Rules(
        _brief(
            avoid=[{"text": "lens flare"}],
            keep=[{"text": "haze"}, {"text": "soft focus"}, {"text": "quiet mood"}],
        ),
        None,
        "x",
    )
    writer._held_to(v, rules, g, ["haze", "soft focus", "quiet mood"])
    # What the message says to keep and names a known tag comes back; the
    # rest is the model's.
    assert v["terms"] == [{"tag": "haze"}, {"tag": "soft_focus", "status": "known"}]
    assert v["calls"] == [{"did": "Kept from the brief", "got": "soft focus"}]
    assert v["reply"] == (
        "Haze softens it. Left out: lens flare (the brief avoids lens flare)."
    )


def test_the_users_words_outlast_a_cut_history():
    text = brief_text.render(
        _brief(
            verdicts=[
                {
                    "image": "#2",
                    "verdict": "off",
                    "said": "#2 is off, the pose is stiff",
                },
                {"image": "#5", "verdict": "off"},
            ],
            concerns=[{"text": "hands", "said": "the hands look strange to me"}],
            keep=[{"text": "haze", "said": "keep the haze"}],
        )
    )
    assert '#2 is off, in their words: "#2 is off, the pose is stiff"' in text
    assert "#5 is off (reason not given)" in text
    assert 'hands (they said: "the hands look strange to me")' in text
    # Words that only repeat the entry add nothing.
    assert "Keep: haze\n" in text + "\n"


def test_what_the_brief_had_and_words_leaning_the_other_way_add_nothing():
    b = _brief(avoid=[{"text": "paper lanterns"}], keep=[{"text": "haze"}])
    message = "Actually, bring back a few paper lanterns. Keep the soft focus."
    got = brief_capture.grounded(
        {
            # Copied back from the brief it was shown.
            "keep": [
                {"text": "haze", "said": "haze"},
                {"text": "soft focus", "said": "soft focus"},
            ],
            # Tied to words that ask for it, not against it.
            "avoid": [
                {"text": "paper lanterns", "said": "bring back a few paper lanterns"}
            ],
            "change": [
                {"text": "paper lanterns", "said": "bring back a few paper lanterns"}
            ],
        },
        message,
        b,
    )
    assert got == {
        "keep": [{"text": "soft focus", "said": "Keep the soft focus"}],
        "change": [
            {"text": "paper lanterns", "said": "bring back a few paper lanterns"}
        ],
    }


def test_a_question_is_no_verdict_and_a_stated_reason_is_kept():
    asked = "Does #2 match what I'm after? #5 is off because the hands look stiff."
    assert "verdict" not in brief_capture.grounded(
        {
            "verdict": {
                "verdict": "mixed",
                "image": "#2",
                "said": "Does #2 match what I'm after?",
            }
        },
        asked,
    )
    got = brief_capture.grounded(
        {
            "verdict": {
                "verdict": "off",
                "image": "#5",
                "said": "#5 is off because the hands look stiff",
            }
        },
        asked,
    )
    assert got["verdict"]["why"] == "the hands look stiff"
    # No "because", no reason.
    got = brief_capture.grounded(
        {
            "verdict": {
                "verdict": "off",
                "image": "#5",
                "said": "#5 is off, not sure why",
            }
        },
        "#5 is off, not sure why.",
    )
    assert "why" not in got["verdict"]


def test_a_reply_keeps_what_it_said_of_surviving_edits_only():
    lantern = [{"before": "", "after": "paper_lantern"}]
    # A claim naming a dropped tag goes even beside a surviving one.
    assert (
        replies.reconciled(
            "I've added distant figures and a paper lantern. It stays quiet.",
            ["distant_figures"],
            lantern,
            [],
            {"distant_figures": "not a tag the app knows"},
        )
        == "It stays quiet. Left out: distant figures (not a tag the app knows)."
    )
    # A dropped compound whose gist survived needs no note.
    assert (
        replies.reconciled(
            "I've added glowing paper lanterns.",
            ["glowing_paper_lanterns"],
            lantern,
            [],
            {"glowing_paper_lanterns": "not a tag the app knows"},
        )
        == "I've added glowing paper lanterns."
    )
    # No reply stays no reply.
    assert replies.reconciled("", [], lantern, [], {}) == ""


async def test_a_claim_about_an_alias_that_landed_stays(monkeypatch):
    g = Mock()
    g.boilerplate.return_value = False
    g.danbooru.tags = {}
    alias = {"street_light": "lamppost"}
    g.status.side_effect = lambda t: (
        {"tag": alias[t], "status": "fixed", "from": t}
        if t in alias
        else {"tag": t, "status": "known"}
    )
    monkeypatch.setattr(clash, "clashes", AsyncMock(return_value=[]))
    run = edit_loop.Edit(
        cfg=None,
        g=g,
        text="more atmosphere",
        tags=["rain"],
        characters=[],
        negative_tags=[],
        reference_id=None,
        chat=True,
        messages=[],
        temperature=0,
    )
    changes = [{"before": "", "after": "street_light"}]
    out = await run.finish(
        {"reply": "I've added a street light for a soft glow.", "changes": changes},
        changes,
        [],
        [],
        False,
        [],
    )
    assert out["changes"] == [{"before": "", "after": "lamppost"}]
    assert out["reply"] == "I've added a street light for a soft glow."


def test_a_reply_whose_edits_all_failed_says_so_first():
    none = "None of the suggested edits could be applied to this recipe."
    # However it words its claim, only its question stays.
    assert replies.reconciled(
        "This should bring in the lanterns you wanted. Want them brighter?",
        ["dim_paper_lantern_row"],
        [],
        [],
        {"dim_paper_lantern_row": "not a tag the app knows"},
        nothing=none,
        failed=True,
    ) == (
        f"{none} Want them brighter? "
        "Left out: dim paper lantern row (not a tag the app knows)."
    )
    # What it saw in the image stays; what the edit would have done goes.
    assert replies.reconciled(
        "The image reads like a flat graphic. It lacks the birds you asked for. "
        "This would make it painterly.",
        ["poster_style"],
        [],
        [],
        {"poster_style": "not a tag the app knows"},
        nothing=none,
        failed=True,
    ) == (
        f"{none} The image reads like a flat graphic. It lacks the birds you "
        "asked for. Left out: poster style (not a tag the app knows)."
    )


async def test_the_apps_own_message_is_not_read_for_the_brief(monkeypatch):
    chat = _edit_setup(
        monkeypatch, {"find_images": {}, "reply": "Looks close.", "changes": []}
    )
    out = await editor.edit(
        "A new batch just came in; how did it turn out?",
        "rain",
        ["rain"],
        "",
        1,
        [],
        chat=True,
        capture=False,
    )
    assert "brief" not in out["variants"][0]
    assert all(c.kwargs["name"] != "brief_capture" for c in chat.call_args_list)


@pytest.mark.parametrize("private,capture", [(True, True), (False, False)])
@pytest.mark.parametrize("facet", [None, "lighting"])
async def test_chat_edits_without_capture_still_keep_the_brief(
    monkeypatch, private, capture, facet
):
    changes = [{"before": "rim_lighting", "after": ""}, {"before": "", "after": "fog"}]
    chat = _edit_setup(monkeypatch, {"reply": "Try fog.", "changes": changes})
    monkeypatch.setattr(
        turns, "turn_memory", AsyncMock(return_value=(None, None, [], "", None))
    )
    monkeypatch.setattr(clash, "clashes", AsyncMock(return_value=[]))
    monkeypatch.setattr(editor, "open_facet", lambda _t: facet)
    monkeypatch.setattr(
        editor, "alternatives", AsyncMock(return_value=[{"changes": changes}])
    )
    answer = await editor.edit(
        "Another version",
        "rim_lighting",
        ["rim_lighting"],
        "",
        1,
        [],
        chat=True,
        private=private,
        capture=capture,
        brief=_brief(keep=[{"text": "rim lighting"}]),
    )
    assert answer["variants"][0]["changes"] == [{"before": "", "after": "fog"}]
    assert "brief" not in answer["variants"][0]
    assert [c.kwargs["name"] for c in chat.call_args_list] == (
        [] if facet else ["edit_prompt"]
    )
