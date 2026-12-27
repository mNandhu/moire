"""A message sent over a suggestion the user hasn't applied yet."""

import json
import random
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import pytest

from moire.api import llm as llm_api
from moire.services.llm import wording, client, clash, edit_loop, editor, vocab
from moire.services.llm.open_suggestion import (
    Change,
    OpenSuggestion,
    merged,
    weights_of,
)
from moire.services.metadata.prompt_parse import prompt_pieces

LIGHT = {"day", "sunset", "night"}


def section(tag: str) -> str:
    return "lighting" if tag in LIGHT else "other"


DRAFT = dict(current="tree, day, hat", tags=["tree", "day", "hat"])


def suggestion(
    *on: tuple[str, str], off: tuple[str, ...] = (), field="Prompt", draft=DRAFT
):
    return OpenSuggestion(
        draft=draft,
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
        suggestion(*OPEN).on,
        [{"before": b, "after": a} for b, a in edits],
        {},
        {},
        section,
    )
    assert [(c["before"], c["after"]) for c in out] == whole


def test_a_written_prompts_words_match_their_tags():
    on = suggestion(("", "grey hair"), ("", "(smile:1.2)"), ("", "a quiet scene")).on
    edits = [
        {"before": "grey_hair", "after": "black_hair"},
        {"before": "smile", "after": ""},
    ]
    assert merged(on, edits, {}, {}, section) == [
        {"before": "", "after": "black_hair"},
        {"before": "", "after": "a quiet scene"},
    ]


def test_a_weight_of_a_tag_there_twice_stays_with_its_own():
    draft = {"fog": 1}
    out = merged(
        suggestion(("(fog:1.3)", "(fog:1.4)")).on,
        [
            {"before": "(fog:1.4)", "after": "(fog:1.5)"},
            {"before": "fog", "after": "(fog:1.1)"},
        ],
        draft,
        draft,
    )
    assert [(c["before"], c["after"]) for c in out] == [
        ("(fog:1.3)", "(fog:1.5)"),
        ("fog", "(fog:1.1)"),
    ]


def test_a_stronger_tag_takes_no_place_of_a_swap_taken_back():
    out = merged(
        suggestion(("day", "sunset")).on,
        [
            {"before": "sunset", "after": ""},
            {"before": "night", "after": "(night:1.1)"},
        ],
        {},
        {},
        section,
    )
    assert out == [{"before": "night", "after": "(night:1.1)"}]


def _applied(draft: dict[str, float], changes) -> dict[str, float]:
    """``draft`` (tag -> weight) with ``changes`` taken, as the browser takes
    them (``promptChanges.applyChanges``, which the shared cases hold to this)."""
    now = dict(draft)

    def read(side):
        ((name, _, weight),) = prompt_pieces(side)
        return name, weight, side.startswith("(")

    for c in changes:
        if c["before"] and c["after"]:
            (old, _, a), (new, weight, b) = read(c["before"]), read(c["after"])
            had = now.pop(old)
            assert new not in now
            now[new] = weight if a or b else had
    for c in changes:
        if c["before"] and not c["after"]:
            now.pop(read(c["before"])[0])
    for c in changes:
        if not c["before"]:
            name, weight, _ = read(c["after"])
            assert name not in now
            now[name] = weight
    return now


def _text(tags: dict[str, float]) -> str:
    return ", ".join(t if w == 1 else f"({t}:{w:g})" for t, w in tags.items())


def _random_changes(rng, draft: dict[str, float], fresh: list[str]) -> list[dict]:
    """Changes of ``draft`` the validation lets through: each tag once, with
    or without weights."""

    def side(name, weighted):
        return f"({name}:{rng.choice([0.8, 1.2, 1.4])})" if weighted else name

    out = []
    for name in rng.sample(list(draft), rng.randint(0, min(3, len(draft)))):
        kind, w = rng.random(), draft[name]
        old = name if w == 1 else f"({name}:{w:g})"
        if kind < 0.3:
            out.append({"before": name, "after": ""})
        elif kind < 0.5 and w != 1.3:
            out.append({"before": old, "after": f"({name}:1.3)"})
        elif kind < 0.7:
            out.append({"before": old, "after": side(fresh.pop(), True)})
        else:
            out.append({"before": name, "after": fresh.pop()})
    for _ in range(rng.randint(0, 2)):
        out.append({"before": "", "after": side(fresh.pop(), rng.random() < 0.4)})
    return out


def _random_case(rng):
    names = [f"tag{i}" for i in range(20)]
    rng.shuffle(names)
    draft = {names.pop(): rng.choice([1, 1, 1.1, 1.3]) for _ in range(5)}
    on = _random_changes(rng, draft, names)
    taken = _applied(draft, on)
    edits = _random_changes(rng, taken, names)
    return draft, on, taken, edits


def _merge(draft, on, taken, edits, section=None):
    changes = [Change(field="Prompt", **c) for c in on]
    return merged(changes, edits, draft, taken, section)


def test_the_merged_suggestion_makes_the_edited_prompt():
    """Taken into the user's draft it gives the prompt the model edited, with
    its edit, tag for tag and weight for weight."""
    rng = random.Random(7)
    for _ in range(5000):
        draft, on, taken, edits = _random_case(rng)
        out = _merge(draft, on, taken, edits)
        assert _applied(draft, out) == _applied(taken, edits), (draft, on, edits, out)


def test_a_tag_of_the_draft_wanted_again_is_the_drafts_own():
    """The one exception: it comes back as the user had it."""
    rng = random.Random(11)
    seen = 0
    for _ in range(5000):
        draft, on, taken, edits = _random_case(rng)
        gone = [t for t in draft if t not in taken]
        if not gone:
            continue
        seen += 1
        back = rng.choice(gone)
        swap = next((t for t in taken if not any(t in e["before"] for e in edits)), "")
        edits.append({"before": rng.choice(["", swap]), "after": back})
        want = _applied(taken, edits) | {back: draft[back]}
        assert _applied(draft, _merge(draft, on, taken, edits)) == want
    assert seen > 1000


CASES = json.loads(
    (Path(__file__).parent / "fixtures/mirrored/open_suggestion.json").read_text()
)


@pytest.mark.parametrize("case", CASES)
def test_the_browser_takes_the_same_merge(case):
    """The shared cases: the browser's test applies ``changes`` for real."""
    names = [weights_of(case[k]) for k in ("draft", "taken")]
    on = [Change(field="Prompt", **c) for c in case["on"]]
    assert merged(on, case["edits"], *names) == case["changes"]


def _setup(monkeypatch, *answers):
    chat = AsyncMock(side_effect=[dict(a) for a in answers])
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    g = Mock()
    g.danbooru.tags = {}
    g.boilerplate.return_value = False
    g.status.side_effect = lambda t: {"tag": t, "status": "known"}
    g.section.side_effect = section
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(client, "chat_json", chat)
    monkeypatch.setattr(clash, "clashes", AsyncMock(return_value=[]))
    return chat


async def _send(text: str, open: OpenSuggestion, **kw):
    tags = ["tree", "scarf", "sunset"]
    kw = {"characters": [], "chat": True, "capture": False} | kw
    out = await editor.edit(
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
    await editor.edit(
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
    assert v["outcome"] == "reply"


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


REAL_CLASHES = clash.clashes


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
    monkeypatch.setattr(clash, "clashes", REAL_CLASHES)
    v = await _send(f"add {add}", suggestion(*OPEN))
    assert [(c["before"], c["after"]) for c in v["changes"]] == left


async def test_starting_over_keeps_none_of_it(monkeypatch):
    _setup(
        monkeypatch,
        {"start_over": True, "changes": [{"before": "day", "after": "night"}]},
    )
    v = await _send("Forget that, make it night", suggestion(*OPEN))
    assert v["changes"] == [{"before": "day", "after": "night"}]
    assert v["outcome"] == "restarted"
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
    edit = AsyncMock(return_value={"variants": []})
    monkeypatch.setattr(llm_api.editor, "edit", edit)
    monkeypatch.setattr(llm_api, "_target", AsyncMock(return_value=None))

    body = llm_api.EditBody(
        text="x",
        current="scarf",
        tags=["scarf"],
        layers="",
        open_suggestion={
            "on": [{"field": "Prompt", "after": "scarf"}],
            "draft": {"current": "x" * 4000},
        },
    )
    await llm_api._edit(body, {})
    assert edit.await_args.kwargs["open_suggestion"].on[0].said() == "+scarf"


async def test_taking_out_the_last_change_is_no_plain_reply(monkeypatch):
    _setup(
        monkeypatch,
        {"start_over": False, "changes": [{"before": "scarf", "after": ""}]},
    )
    v = await _send("no scarf", suggestion(("", "scarf")))
    assert (v["changes"], v["outcome"]) == ([], "refined")


@pytest.mark.parametrize(
    "changes, outcome",
    [([], "restarted"), ([{"before": "tree", "after": ""}], "restarted"),
     # Nothing it wanted instead can be had: the suggestion stays.
     ([{"before": "", "after": "tree"}], "reply")],
)  # fmt: skip
async def test_a_start_over_says_whether_the_suggestion_goes(
    monkeypatch, changes, outcome
):
    answer = {"start_over": True, "changes": changes}
    _setup(monkeypatch, *[answer] * 4)
    v = await _send("forget all that", suggestion(*OPEN))
    assert v["outcome"] == outcome


async def test_starting_over_is_from_the_users_own_recipe(monkeypatch):
    """Not the suggestion's: its negative and cast are gone with it."""
    ask = _setup(
        monkeypatch,
        {
            "start_over": True,
            "changes": [{"before": "", "after": "dragon"}],
            "negative_add": ["fog"],
            "cast_changes": [{"slot": 1, "name": "cat"}, {"slot": 2, "name": ""}],
        },
    )
    rows = [{"tag": "cat", "aliases": [], "name": "cat"}]
    monkeypatch.setattr(edit_loop.pages, "listing", AsyncMock(return_value=rows))
    open = suggestion(*OPEN, draft=DRAFT | dict(characters=["ann"]))
    open.on += suggestion(("", "fog"), field="Negative").on
    open.on += suggestion(("ann", "bea"), ("", "dan"), field="Characters").on
    v = await _send(
        "Forget that. Make it a dragon with cat, and no fog",
        open,
        characters=["bea", "dan"],
        negative_tags=["fog"],
    )
    assert v["changes"] == [{"before": "", "after": "dragon"}]
    assert v["negative"] == [{"before": "", "after": "fog"}]
    assert (v["characters"], v["outcome"]) == (["cat"], "restarted")
    said = ask.await_args_list[0].args[1][1]["content"]
    assert "{1: 'ann'}" in said and "user's own too: none" in said


def test_only_a_request_with_a_suggestion_may_be_longer_than_a_prompt():
    body = dict(text="x", current="x" * 4500, tags=[], layers="")
    with pytest.raises(ValueError):
        llm_api.EditBody(**body)
    open = {"on": [], "draft": {"current": "x" * 4000}}
    assert llm_api.EditBody(**body, open_suggestion=open)


@pytest.mark.parametrize(
    "said, tag, named",
    [
        ("it cannot be day and nighttime at once", "night", True),
        ("it is both midnight and noon", "night", True),
        ("she stands and sits", "sitting", True),
        ("a black and a white dress", "black_dress", True),
        ("raining under a clear sky", "rain", True),
        ("red_hair, green_eyes", "short_hair", False),
        ("day, rain", "night", False),
        ("the holiday scene", "day", False),
    ],
)
def test_a_contradiction_names_a_tag_in_any_form(said, tag, named):
    assert wording.named_in(said, tag) is named
