"""A message sent over a suggestion the user hasn't applied yet."""

from unittest.mock import AsyncMock, Mock

import pytest

from moire.services.llm import client, writer
from moire.services.llm.open_suggestion import OpenSuggestion, merged

LIGHT = {"day", "sunset", "night"}


def section(tag: str) -> str:
    return "lighting" if tag in LIGHT else "other"


def suggestion(*on: tuple[str, str], off: tuple[str, ...] = (), field="Prompt"):
    return OpenSuggestion(
        on=[dict(field=field, before=b, after=a) for b, a in on],
        off=[dict(field=field, after=a) for a in off],
    )


OPEN = [("", "scarf"), ("day", "sunset"), ("hat", "")]


@pytest.mark.parametrize(
    "edits, whole",
    [
        # What an edit doesn't touch stays, in place.
        ([("", "bicycle")], [*OPEN, ("", "bicycle")]),
        ([("tree", "oak")], [*OPEN, ("tree", "oak")]),
        ([("scarf", "beret")], [("", "beret"), *OPEN[1:]]),
        ([("sunset", "night")], [OPEN[0], ("day", "night"), OPEN[2]]),
        ([("scarf", "")], OPEN[1:]),
        # A swap taken back, however it is said.
        ([("sunset", "day")], [OPEN[0], OPEN[2]]),
        ([("sunset", "")], [OPEN[0], OPEN[2]]),
        ([("", "day"), ("sunset", "")], [OPEN[0], OPEN[2]]),
        # Not when something of its kind takes its place.
        ([("sunset", ""), ("", "night")], [OPEN[0], ("day", ""), OPEN[2], ("", "night")]),
        # A removal undone.
        ([("", "hat")], OPEN[:2]),
        ([("scarf", "hat")], [OPEN[1]]),
    ],
)  # fmt: skip
def test_an_edit_and_the_open_changes_make_one_suggestion(edits, whole):
    out = merged(
        suggestion(*OPEN).on, [{"before": b, "after": a} for b, a in edits], section
    )
    assert [(c["before"], c["after"]) for c in out] == whole


def test_a_written_prompts_words_match_their_tags():
    on = suggestion(("", "grey hair"), ("", "(smile:1.2)"), ("", "a quiet scene")).on
    edits = [
        {"before": "grey_hair", "after": "black_hair"},
        {"before": "smile", "after": ""},
    ]
    assert merged(on, edits, section) == [
        {"before": "", "after": "black_hair"},
        {"before": "", "after": "a quiet scene"},
    ]


def test_the_users_own_draft_and_cast_are_read_back():
    open = suggestion(*OPEN)
    assert open.draft_tags(["tree", "scarf", "sunset"]) == ["tree", "day", "hat"]
    cast = suggestion(("ann", "bea"), ("", "cat"), ("dan", ""), field="Characters")
    assert cast.draft_cast(["bea", "cat"]) == ["ann", "dan"]


def _setup(monkeypatch, *answers):
    chat = AsyncMock(side_effect=[dict(a) for a in answers])
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    g = Mock()
    g.danbooru.tags = {}
    g.boilerplate.return_value = False
    g.status.side_effect = lambda t: {"tag": t, "status": "known"}
    g.section.side_effect = section
    monkeypatch.setattr(writer, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(client, "chat_json", chat)
    monkeypatch.setattr(writer, "clashes", AsyncMock(return_value=[]))
    return chat


async def _send(text: str, open: OpenSuggestion, **kw):
    tags = ["tree", "scarf", "sunset"]
    kw = {"characters": [], "chat": True, "capture": False} | kw
    out = await writer.edit(
        text, ", ".join(tags), tags, "", 1, open_suggestion=open, **kw
    )
    return out["variants"][0]


@pytest.mark.parametrize("chat", [True, False])
async def test_the_suggestion_is_sent_as_data_and_comes_back_whole(monkeypatch, chat):
    ask = _setup(
        monkeypatch,
        {"start_over": False, "changes": [{"before": "", "after": "lantern"}]},
    )
    v = await _send("a lantern", suggestion(*OPEN, off=("glove",)), chat=chat)
    assert [(c["before"], c["after"]) for c in v["changes"]] == [*OPEN, ("", "lantern")]
    user = ask.await_args.args[1][1]["content"]
    assert "+scarf, day → sunset, −hat" in user
    assert "turned these down" in user and "+glove" in user
    assert user.index("still open") < user.index("Request: a lantern")
    assert "start_over" in ask.await_args.kwargs["schema"]["required"]


async def test_without_an_open_suggestion_nothing_is_said_of_one(monkeypatch):
    ask = _setup(monkeypatch, {"changes": [{"before": "", "after": "lantern"}]})
    await writer.edit(
        "a lantern", "tree", ["tree"], "", 1, [], chat=True, capture=False
    )
    system, user = (m["content"] for m in ask.await_args_list[0].args[1][:2])
    assert "suggestion is still open" not in system + user
    assert "start_over" not in ask.await_args_list[0].kwargs["schema"]["properties"]


async def test_a_question_leaves_the_suggestion_alone(monkeypatch):
    _setup(monkeypatch, {"start_over": False, "changes": [], "reply": "For warmth."})
    open = suggestion(*OPEN)
    open.on += suggestion(("", "ann"), field="Characters").on
    v = await _send("Why a scarf?", open, characters=["ann"])
    assert (v["changes"], v["negative"], v["reply"]) == ([], [], "For warmth.")
    # The cast is the user's own again: no change to it either.
    assert v["characters"] == []


async def test_dropping_a_part_is_an_edit(monkeypatch):
    ask = _setup(
        monkeypatch,
        {"start_over": False, "changes": [{"before": "scarf", "after": ""}]},
    )
    v = await _send("No scarf.", suggestion(*OPEN))
    assert [(c["before"], c["after"]) for c in v["changes"]] == OPEN[1:]
    ask.assert_awaited_once()


async def test_a_removed_tag_returned_as_itself_comes_back(monkeypatch):
    _setup(
        monkeypatch,
        {"start_over": False, "changes": [{"before": "hat", "after": "hat"}]},
    )
    v = await _send("Leave the hat on.", suggestion(*OPEN))
    assert [(c["before"], c["after"]) for c in v["changes"]] == OPEN[:2]


REAL_CLASHES = writer.clashes


@pytest.mark.parametrize(
    "add, conflicts, remove, left",
    [
        # What the check calls a contradiction isn't one: another kind of tag,
        # or a pair this edit has no part in.
        ("lantern", ["scarf, lantern"], ["scarf"], [*OPEN, ("", "lantern")]),
        ("lantern", ["sunset, tree"], ["sunset"], [*OPEN, ("", "lantern")]),
        ("night", ["sunset, scarf"], ["sunset"], [*OPEN, ("", "night")]),
        # Nor is the change asked for taken back.
        ("night", ["night, sunset"], ["night"], [*OPEN, ("", "night")]),
        # One of the same kind it replaces goes.
        ("night", ["night, sunset"], ["sunset"],
         [OPEN[0], ("day", ""), OPEN[2], ("", "night")]),
    ],
)  # fmt: skip
async def test_the_clash_check_only_drops_what_the_edit_replaces(
    monkeypatch, add, conflicts, remove, left
):
    _setup(
        monkeypatch,
        {"start_over": False, "changes": [{"before": "", "after": add}]},
        {"picture": "", "conflicts": conflicts, "remove": remove},
    )
    monkeypatch.setattr(writer, "clashes", REAL_CLASHES)
    v = await _send(f"add {add}", suggestion(*OPEN))
    assert [(c["before"], c["after"]) for c in v["changes"]] == left


async def test_starting_over_keeps_none_of_it(monkeypatch):
    _setup(
        monkeypatch,
        {"start_over": True, "changes": [{"before": "day", "after": "night"}]},
    )
    v = await _send("Forget that, make it night", suggestion(*OPEN))
    assert v["changes"] == [{"before": "day", "after": "night"}]
    assert "start_over" not in v


async def test_an_edit_of_the_suggestion_is_no_new_start(monkeypatch):
    _setup(
        monkeypatch,
        {"start_over": True, "changes": [{"before": "scarf", "after": "beret"}]},
    )
    v = await _send("a beret instead", suggestion(*OPEN))
    assert [(c["before"], c["after"]) for c in v["changes"]] == [
        ("", "beret"),
        *OPEN[1:],
    ]


async def test_starting_over_with_nothing_is_asked_what_comes_instead(monkeypatch):
    ask = _setup(
        monkeypatch,
        {"start_over": True, "changes": [], "reply": "A dragon it is."},
        {"start_over": True, "changes": [{"before": "", "after": "dragon"}]},
    )
    v = await _send("Something else: a dragon", suggestion(*OPEN))
    assert v["changes"] == [{"before": "", "after": "dragon"}]
    assert ask.await_count == 2


async def test_negatives_of_it_stay_until_the_tag_is_asked_for(monkeypatch):
    open = suggestion(("", "rain"), ("", "fog"), field="Negative")
    _setup(
        monkeypatch,
        {"start_over": False, "changes": [{"before": "", "after": "rain"}]},
    )
    v = await _send("rain after all", open)
    assert v["negative"] == [{"before": "", "after": "fog"}]


async def test_the_route_hands_the_suggestion_over(monkeypatch):
    from moire.api import llm as api

    edit = AsyncMock(return_value={"variants": []})
    monkeypatch.setattr(api.writer, "edit", edit)
    monkeypatch.setattr(api, "_target", AsyncMock(return_value=None))

    body = api.EditBody(
        text="x",
        current="scarf",
        tags=["scarf"],
        layers="",
        open_suggestion={"on": [{"field": "Prompt", "after": "scarf"}]},
    )
    await api._edit(body, None)
    assert edit.await_args.kwargs["open_suggestion"].on[0].said() == "+scarf"
