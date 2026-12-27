"""Tag weights as edits: what the model's operation comes to, and the way from
an answer to the text ComfyUI gets."""

from unittest.mock import AsyncMock, Mock

import pytest

from moire.services.generate import builtin_generator, compose, prompt_weights
from moire.services.generate.generator_graph import build_prompt
from moire.services.generate import recipe_diff
from moire.services.metadata.prompt_parse import prompt_pieces
from moire.services.llm import (
    brief as brief_mod,
    client,
    weights,
    clash,
    editor,
    turns,
    vocab,
)
from moire.services.llm.open_suggestion import Change, Draft, OpenSuggestion

READS = {"prompt": None, "negative": None}


def strength(text="the fog is barely there", current="tree, fog", **kw):
    """What a message about strength is over: ``current``, and ``negative``."""
    tags = kw.pop("tags", None)
    if tags is None:
        tags = [n for n, _, _ in prompt_pieces(current)]
    negative = kw.pop("negative", "")
    preset = kw.pop("preset", [])
    names = [n for n, _, _ in prompt_pieces(negative)]
    s = weights.about(
        text, current, tags, negative, [*preset, *names],
        kw.pop("layers", ""), kw.pop("locks", ()), kw.pop("open", None),
    )  # fmt: skip
    return s and weights.replace(s, unread=kw.pop("unread", READS))


def op(to, tag="fog", side="prompt", number=0):
    return {"tag": tag, "in": side, "to": to, "number": number}


def sides(changes):
    return [(c["before"], c["after"]) for c in changes]


@pytest.mark.parametrize(
    "now, to, change",
    [
        ("fog", op("up"), ("fog", "(fog:1.1)")),
        ("(fog:1.1)", op("up"), ("(fog:1.1)", "(fog:1.2)")),
        ("fog", op("down"), ("fog", "(fog:0.9)")),
        ("(fog:1.1)", op("down"), ("(fog:1.1)", "fog")),
        ("(fog:1.3)", op("reset"), ("(fog:1.3)", "fog")),
        # Nothing said of which way: the message does.
        ("(fog:1.3)", op(""), ("(fog:1.3)", "fog")),
        # The last step ends at the limit.
        ("(fog:1.45)", op("up"), ("(fog:1.45)", "(fog:1.5)")),
        ("(fog:0.55)", op("down"), ("(fog:0.55)", "(fog:0.5)")),
        # One set outside the range comes back into it.
        ("(fog:1.8)", op("down"), ("(fog:1.8)", "(fog:1.5)")),
        ("(fog:0.2)", op("up"), ("(fog:0.2)", "(fog:0.5)")),
        # A number the user didn't name is a step that way.
        ("fog", op("number", number=1.4), ("fog", "(fog:1.1)")),
        ("fog", op("1.4"), ("fog", "(fog:1.1)")),
    ],
)
def test_a_step_or_a_reset(now, to, change):
    done = strength("the fog, back to normal", f"tree, {now}, hat").resolve([to], [])
    assert (sides(done.prompt), done.said) == ([change], [])


@pytest.mark.parametrize(
    "now, way, says",
    [
        ("(fog:1.5)", "up", "Fog stays at 1.5: that is as far up as a step goes."),
        ("(fog:1.8)", "up", "Fog stays at 1.8: that is as far up as a step goes."),
        ("(fog:0.5)", "down", "Fog stays at 0.5: that is as far down as a step goes."),
        ("fog", "reset", "Fog stays at 1: that is normal already."),
    ],
)
def test_at_a_limit_nothing_changes_and_it_is_said(now, way, says):
    done = strength("the fog's weight", now).resolve([op(way)], [])
    assert (done.prompt, done.said) == ([], [says])


@pytest.mark.parametrize(
    "text, to, after, says",
    [
        ("fog to 1.8", op("number", number=1.8), "(fog:1.8)", []),
        # Whatever way the model gives with it.
        ("fog weight 1.2", op("up", number=1.2), "(fog:1.2)", []),
        ("fog to 5", op("number", number=5), "(fog:2)", ["Fog goes to 2, the most I set."]),
        ("fog to 0.01", op("number", number=0.01), "(fog:0.1)", ["Fog goes to 0.1, the least I set."]),
        ("more fog, by 0.2", op("up", number=0.2), "(fog:1.2)", []),
        ("less fog, by 0.2", op("down", number=0.2), "(fog:0.8)", []),
        ("more fog, by 0.2", op("number", number=1.2), "(fog:1.2)", []),
    ],
)  # fmt: skip
def test_a_number_the_user_names(text, to, after, says):
    done = strength(text).resolve([to], [])
    assert (sides(done.prompt), done.said) == ([("fog", after)], says)


@pytest.mark.parametrize(
    "text, now, to, after",
    [
        # The message's own word says which way, not what the model made of it.
        ("reduce the fog by 0.2", "fog", op("number", number=0.2), "(fog:0.8)"),
        ("Could you reduce the fog by 0.2?", "fog", op("number", number=0.2), "(fog:0.8)"),
        ("Lower the fog's weight by 0.2", "(fog:1.4)", op("number", number=0.2), "(fog:1.2)"),
        ("Lower the fog's weight by 0.2", "(fog:1.4)", op("number", number=-0.2), "(fog:1.2)"),
        ("lower the fog by 0.2", "(fog:1.4)", op("up", number=0), "(fog:1.2)"),
        ("raise the fog by 0.2", "fog", op("number", number=0.2), "(fog:1.2)"),
        ("turn the fog by 0.2 down", "fog", op("number", number=0.2), "(fog:0.8)"),
        # No word for it: the model's way, or its number's sign.
        ("the fog's weight, by 0.2", "fog", op("down", number=0.2), "(fog:0.8)"),
        ("the fog's weight, by 0.2", "fog", op("number", number=-0.2), "(fog:0.8)"),
        # A share is of the weight it has.
        ("reduce the fog weight by 20%", "fog", op("down", number=20), "(fog:0.8)"),
        ("reduce the fog weight by 20 percent", "fog", op("number", number=0.8), "(fog:0.8)"),
        ("boost the fog by 10%", "(fog:1.2)", op("up", number=10), "(fog:1.32)"),
        ("make the fog 20% stronger", "fog", op("up", number=0), "(fog:1.2)"),
        ("the fog weight to 80%", "fog", op("number", number=80), "(fog:0.8)"),
        # The weight it has, named to say which: a step.
        ("the fog at 1.3 is too strong", "(fog:1.3)", op("down", number=1.3), "(fog:1.2)"),
    ],
)  # fmt: skip
def test_a_difference_or_a_share_the_user_names(text, now, to, after):
    done = strength(text, f"tree, {now}").resolve([to], [])
    assert (sides(done.prompt), done.said) == ([(now, after)], [])


def test_a_difference_goes_to_its_own_tag():
    s = strength("raise the fog by 0.2 and reduce the rain by 0.3", "fog, rain")
    ops = [op("number", number=0.2), op("number", "rain", number=0.3)]
    assert sides(s.resolve(ops, []).prompt) == [
        ("fog", "(fog:1.2)"),
        ("rain", "(rain:0.7)"),
    ]


def test_a_difference_that_says_no_way_changes_nothing():
    done = strength("the fog's weight, by 0.2").resolve([op("number", number=0.2)], [])
    assert (done.prompt, done.said) == (
        [],
        ["Fog stays at 1: I couldn't tell which way to change it."],
    )


def test_the_tag_is_the_one_meant():
    # In a group, at the group's weight.
    done = strength(current="(rain, fog:1.2), hat").resolve([op("up")], [])
    assert sides(done.prompt) == [("(fog:1.2)", "(fog:1.3)")]
    # Its qualifier escaped, however the model spells it.
    rose = strength("more rose please", r"tree, rose \(flower\)")
    for tag in ("rose_(flower)", r"rose \(flower\)", "rose (flower)"):
        assert sides(rose.resolve([op("up", tag)], []).prompt) == [
            ("rose_(flower)", r"(rose_\(flower\):1.1)")
        ]
    # There more than once: the one at the weight named, or not normal.
    twice = strength(current="fog, (fog:1.3)")
    assert sides(twice.resolve([op("up")], []).prompt) == [("fog", "(fog:1.1)")]
    assert sides(twice.resolve([op("up", "(fog:1.3)")], []).prompt) == [
        ("(fog:1.3)", "(fog:1.4)")
    ]
    assert sides(twice.resolve([op("reset")], []).prompt) == [("(fog:1.3)", "fog")]


def test_one_that_reads_as_no_single_tag_is_said():
    done = strength().resolve([op("up", "fog, tree"), op("up", "")], [])
    assert (done.prompt, done.said) == (
        [],
        ["I couldn't tell which tag's weight to change."],
    )


def test_the_negative_prompt_is_its_own():
    s = strength(current="fog", negative="fog, (blurry:1.2)", preset=["lowres"])
    done = s.resolve([op("up", side="negative")], [])
    assert (done.prompt, sides(done.negative)) == ([], [("fog", "(fog:1.1)")])
    assert s.resolve([op("up", "lowres", "negative")], []).said == [
        "I left the weight of lowres: it comes from the negative preset."
    ]


@pytest.mark.parametrize(
    "more, why",
    [
        (dict(current="fog, tree, fog"), "it is in the prompt more than once, so I can't tell which"),
        (dict(locks=("tag:fog",)), "it is locked"),
        (dict(locks=("Prompt",)), "it is locked"),
        (dict(current="tree", layers="Style: masterpiece\nOutfit: hat, (fog:1.2)"), "it comes from the Outfit layer"),
        (dict(current="tree"), "it is not in the prompt"),
        (dict(unread={"prompt": prompt_weights.UNREAD}), prompt_weights.UNREAD),
    ],
)  # fmt: skip
def test_one_left_as_it_is_says_why(more, why):
    done = strength("the fog is too weak", **more).resolve([op("up")], [])
    assert (done.prompt, done.said) == ([], [f"I left the weight of fog: {why}."])
    assert done.left == [(op("up"), why)]


def test_one_tag_unless_the_user_names_more():
    ops = [op("up"), op("up", "tree")]
    assert len(strength().resolve(ops, []).prompt) == 1
    both = strength("the fog and the tree are too weak").resolve(ops, [])
    assert [c["before"] for c in both.prompt] == ["fog", "tree"]
    # One taken out by the same answer has none to set.
    gone = both and strength().resolve([op("up")], [{"before": "fog", "after": "mist"}])
    assert not gone.prompt


def test_a_tag_the_user_did_not_name_is_held_to_the_brief():
    I = brief_mod.Item  # noqa: E741
    text = "that is too weak"
    rules = brief_mod.Rules(
        brief_mod.Brief(keep=[I(text="rain")], avoid=[I(text="fog")]), None, text
    )
    s = strength(text, "fog, rain")
    assert s.resolve([op("up")], [], rules).said == [
        "I left the weight of fog: the brief avoids fog."
    ]
    assert s.resolve([op("down", "rain")], [], rules).said == [
        "I left the weight of rain: the brief keeps rain."
    ]
    assert s.resolve([op("down")], [], rules).prompt
    assert strength("the fog is too weak").resolve([op("up")], [], rules).prompt


@pytest.mark.parametrize(
    "text, named",
    [
        ("The fog is barely there", ["fog"]),
        ("The fog doesn't really show up", ["fog"]),
        ("The fog isn’t coming through", ["fog"]),
        ("Ease off the fog", ["fog"]),
        ("less fog this time", ["fog"]),
        ("more fog is needed", ["fog"]),
        ("I want to show the fog", None),
        ("Don't show the fog", None),
        ("She's standing out in the fog", None),
        ("Bring her arm down", None),
        ("more fog", ["fog"]),
        ("put the fog back to normal", ["fog"]),
        ("fog weight 1.2", ["fog"]),
        ("Tone the neon down a bit", ["neon_lights"]),
        ("that came out too weak", []),
        ("Make it night", None),
        ("Remove the fog", None),
        ("Add more people", None),
        ("Raise her arm", None),
        ("A different pose, more relaxed", None),
        ("Why is there fog?", None),
    ],
)
def test_only_a_message_about_strength_asks_for_a_weight(text, named):
    s = strength(text, "1girl, fog, neon_lights, arm_up")
    assert (None if s is None else s.named.get("prompt", [])) == named


@pytest.mark.parametrize(
    "text, said, weight",
    [
        ("The fog dominates the scene", "up", 0.9),
        ("Way too much fog", "up", 0.9),
        ("The fog is barely there", "down", 1.1),
        ("The fog isn't showing up", "down", 1.1),
        # Either way: the model's own reading stands.
        ("The fog is not too strong, a bit up", "up", 1.1),
        ("I want the fog to dominate", "up", 1.1),
        ("The fog is not strong enough", "up", 1.1),
        ("The fog shouldn't be this strong", "down", 0.9),
        ("less fog, it is not more that I want", "up", 1.1),
    ],
)
def test_a_plain_complaint_settles_the_way(text, said, weight):
    (change,) = strength(text).resolve([op(said)], []).prompt
    assert change["after"] == f"(fog:{weight})"


def test_more_of_a_counted_thing_is_a_number_of_them():
    assert strength("more trees in the background", "1girl, tree") is None
    assert strength("more grass", "1girl, grass").named


def test_what_a_suggestion_just_added_and_is_too_much_is_no_weight():
    open = OpenSuggestion(
        on=[Change(field="Prompt", after="fog")], draft=Draft(current="tree")
    )
    assert strength("the fog is too much", open=open) is None
    assert strength("the fog is too weak", open=open).named


def _setup(monkeypatch, *answers, why=None):
    g = Mock(library={}, characters=set(), danbooru=Mock(tags={}))
    g.status.side_effect = lambda tag: {"tag": tag, "status": "known"}
    g.section.return_value = "other"
    g.boilerplate.return_value = False
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(turns, "checkpoint_note", AsyncMock(return_value=("", None)))
    monkeypatch.setattr(clash, "clashes", AsyncMock(return_value=[]))
    monkeypatch.setattr(client, "config", lambda: Mock(provider="custom"))
    monkeypatch.setattr(client, "hosted", lambda provider: False)
    monkeypatch.setattr(
        weights, "support", AsyncMock(return_value={"prompt": why, "negative": why})
    )
    ask = AsyncMock(side_effect=answers)
    monkeypatch.setattr(client, "chat_json", ask)
    return ask


async def _send(text, current="tree, fog", **kw):
    args = dict(
        text=text, current=current, layers="", variants=1, characters=[], chat=True,
        tags=[n for n, _, _ in prompt_pieces(current)], capture=False,
        private=True,
    )  # fmt: skip
    return (await editor.edit(**args | kw))["variants"]


async def test_an_answer_with_only_a_weight_is_an_edit(monkeypatch):
    ask = _setup(
        monkeypatch, {"reply": "I've turned up the fog.", "weights": [op("up")]}
    )
    (v,) = await _send("The fog is barely there")
    assert v["changes"] == [{"before": "fog", "after": "(fog:1.1)"}]
    assert v["reply"] == "I've turned up the fog."
    assert ask.await_count == 1
    assert "weights" in ask.await_args.kwargs["schema"]["required"]


async def test_an_ordinary_edit_is_not_told_of_weights(monkeypatch):
    ask = _setup(
        monkeypatch,
        {"reply": "Night it is.", "changes": [{"before": "", "after": "night"}], "weights": [op("up")]},
    )  # fmt: skip
    (v,) = await _send("Make it night", negative="blurry", locks=("tag:fog",))
    assert v["changes"] == [{"before": "", "after": "night"}]
    messages, schema = ask.await_args.args[1], ask.await_args.kwargs["schema"]
    assert "weights" not in schema["properties"]
    assert "weights" not in str(messages) and "blurry" not in str(messages)
    weights.support.assert_not_awaited()


async def test_a_weight_beside_an_edit_and_a_claim_that_is_asked_again(monkeypatch):
    ask = _setup(
        monkeypatch,
        {"reply": "I've turned up the fog and made it night."},
        {
            "reply": "I'll turn up the fog and make it night.",
            "weights": [op("up")],
            "changes": [{"before": "", "after": "night"}],
        },
    )
    (v,) = await _send("The fog is barely there. Make it night too")
    assert ask.await_count == 2
    assert sides(v["changes"]) == [("", "night"), ("fog", "(fog:1.1)")]
    assert v["reply"] == "I'll turn up the fog and make it night."


async def test_a_weight_that_cannot_be_set_is_said(monkeypatch):
    answer = {"reply": "I've turned up the fog.", "weights": [op("up")]}
    _setup(monkeypatch, answer, answer, why=prompt_weights.UNREAD)
    (v,) = await _send("The fog is barely there")
    assert (v["changes"], v["reply"]) == (
        [],
        f"I left the weight of fog: {prompt_weights.UNREAD}.",
    )
    (v,) = await _send("The fog is barely there", chat=False)
    assert v["reason"] == f"I left the weight of fog: {prompt_weights.UNREAD}."


async def test_a_reply_does_not_keep_a_value_that_was_not_set(monkeypatch):
    answer = {"reply": "I've set fog to 5.", "weights": [op("number", number=5)]}
    _setup(monkeypatch, answer)
    (v,) = await _send("set the fog weight to 5")
    assert v["changes"] == [{"before": "fog", "after": "(fog:2)"}]
    assert v["reply"].endswith("Fog goes to 2, the most I set.")
    assert "5" not in v["reply"]


async def test_three_drafts_of_one_weight_are_alike(monkeypatch):
    _setup(monkeypatch, *[{"reply": "Up.", "weights": [op("up")]}] * 3)
    got = await _send("more fog", variants=3)
    assert len({str(v["changes"]) for v in got}) == 1


OPEN = dict(on=[Change(field="Prompt", before="fog", after="(fog:1.1)")])


@pytest.mark.parametrize(
    "text, to, changes",
    [
        ("more fog", "up", [("fog", "(fog:1.2)")]),
        # Back where the draft has it: taken back, not unanswered.
        ("the fog back to normal", "reset", []),
    ],
)
async def test_an_open_weight_refined(monkeypatch, text, to, changes):
    ask = _setup(monkeypatch, {"reply": "Done.", "weights": [op(to)]})
    open = OpenSuggestion(
        **OPEN, draft=Draft(current="tree, fog", tags=["tree", "fog"])
    )
    (v,) = await _send(text, "tree, (fog:1.1)", open_suggestion=open)
    assert (sides(v["changes"]), v["outcome"]) == (changes, "refined")
    assert ask.await_count == 1
    assert "fog weight 1 → 1.1" in str(ask.await_args.args[1])


async def test_an_open_suggestion_keeps_its_rest_beside_a_weight(monkeypatch):
    on = [
        Change(field="Prompt", after="rain"),
        Change(field="Negative", after="blurry"),
    ]
    _setup(monkeypatch, {"reply": "Up.", "weights": [op("up", "rain")]}, {
        "reply": "Up.", "weights": [op("up", "blurry", "negative")]})  # fmt: skip
    open = OpenSuggestion(on=on, draft=Draft(current="fog", tags=["fog"]))
    kw = dict(negative="blurry", negative_tags=["blurry"], open_suggestion=open)
    (v,) = await _send("the rain is too weak", "fog, rain", **kw)
    assert sides(v["changes"]) == [("", "(rain:1.1)")]
    assert sides(v["negative"]) == [("", "blurry")]
    (v,) = await _send("the blurry in the negative is too weak", "fog, rain", **kw)
    assert sides(v["changes"]) == [("", "rain")]
    assert sides(v["negative"]) == [("", "(blurry:1.1)")]


async def test_from_the_answer_to_the_graph_and_one_entry_in_the_trial(monkeypatch):
    """What the browser makes of the change (promptChanges.test.ts has the
    same texts) is what ComfyUI gets, and the only thing the trial changed."""
    _setup(monkeypatch, {"reply": "Up.", "weights": [op("up", "fog")]})
    before = r"rose \(flower\), (rain, fog:1.2), hat"
    after = r"rose \(flower\), (rain, (fog:1.3):1.2), hat"
    (v,) = await _send("more fog", before)
    assert v["changes"] == [{"before": "(fog:1.2)", "after": "(fog:1.3)"}]

    def snapshot(prompt):
        text = compose.compose_parts([prompt])
        graph = build_prompt(
            builtin_generator.graph(),
            builtin_generator.slots(),
            {"positive": text, "seed": 7},
        )
        assert graph["6"]["inputs"]["text"] == text
        assert prompt in text
        gen = {
            "kind": "builtin",
            "graph": builtin_generator.graph(),
            "slots": builtin_generator.slots(),
        }
        return recipe_diff.from_batch(
            {"positive_text": text, "negative_text": ""}, gen,
            seed=7, index=0, images=1, generator_id="builtin",
        )  # fmt: skip

    proposed = [{"field": "Prompt", **c} for c in v["changes"]]
    (entry,) = recipe_diff.diff(snapshot(before), snapshot(after), proposed)
    assert (entry["before"], entry["after"]) == ("fog:1.2", "fog:1.3")


@pytest.mark.parametrize(
    "name, found",
    [
        ("heavy_fog", ("fog", "up")),
        ("Very dense fog", ("fog", "up")),
        ("less heavy fog", ("fog", "down")),
        ("faint_fog", ("fog", "down")),
        ("light_blue_eyes", ("blue_eyes", "down")),
        ("fog", None),
        ("morning_fog", None),
        ("heavy_rain", None),
        ("fog_heavy", None),
    ],
)
def test_a_tag_with_an_intensifier(name, found):
    assert weights.intensified(name, ["fog", "blue_eyes", "street"]) == found
