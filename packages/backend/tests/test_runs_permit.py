"""What a run may queue (services/generate/runs/permit.py): its recipe held
against the baseline's and the step's before it, whoever proposed it."""

from __future__ import annotations

import pytest

from moire.services.generate.inputs import build_batch_inputs, replay_body
from moire.services.generate.runs import model, permit

GEN = {
    "kind": "builtin",
    "name": "Built-in",
    "slots": {
        k: ["1", k]
        for k in ("batch_size", "checkpoint", "cfg", "steps", "sampler", "scheduler")
    },
}
BODY = {
    "positive": [
        {"kind": "text", "role": "prefix", "text": "best quality"},
        {"kind": "character"},
        {"kind": "text", "role": "prompt", "text": "night, (fog:1.2), blue eyes"},
    ],
    "negative": [{"kind": "text", "role": "text", "text": "blurry"}],
    "characters": [{"tag": "hu_tao", "label": "Hu Tao", "tags": ["hu_tao", "hat"]}],
    "composer": {"prompt": "night, (fog:1.2), blue eyes", "characters": [{"id": 1}]},
    "loras": [{"name": "a.safetensors", "strength": 0.8}],
    "checkpoint": "a.safetensors",
    "sampling": {"cfg": 6, "steps": 28, "sampler": "euler", "scheduler": "normal"},
    "width": 832,
    "height": 1216,
    "seed": {"mode": "fixed", "value": 1},
}


def built(**over):
    body = replay_body(build_batch_inputs({**BODY, **over}, GEN, {}).inputs)
    return build_batch_inputs(body, GEN, {}, run={"id": "r", "step": 1}).inputs


def prompt(text):
    """The whole prompt with its own part as ``text``."""
    parts = [*BODY["positive"][:2], {**BODY["positive"][2], "text": text}]
    return built(positive=parts, composer={**BODY["composer"], "prompt": text})


def cfg(value, **over):
    return built(sampling={**BODY["sampling"], "cfg": value, **over})


def run(kind=model.EXPERIMENT, allowed=("prompt", "weights"), locks=(), **over):
    return model.Run(
        **{
            "id": "r",
            "kind": kind,
            "mode": None,
            "thread": None,
            "state": "running",
            "reason": None,
            "detail": "",
            "rev": 0,
            "goal": "",
            "plan": {},
            "allowed": list(allowed),
            "locks": list(locks),
            "baseline": {"inputs": built()},
            "max_images": 5,
            "max_seconds": 60,
            "progress": {},
            "seconds_used": 0,
            "clock_at": None,
            "retry_from": -1,
            "created_at": 0,
            **over,
        }
    )


def sweep(**over):
    return run(
        model.SWEEP,
        plan={"stages": [{"setting": "cfg", "start": 6, "values": [4, 8]}]},
        **over,
    )


NIGHT = "night, (fog:1.2), blue eyes"


@pytest.mark.parametrize(
    "text",
    [
        "night, (fog:1.2)",  # one removed
        "night, (fog:1.2), blue eyes, rain",  # one added
        "night, rain, (fog:1.2)",  # one swapped, wherever it goes
        "night, (fog:1.4), blue eyes",  # one weighed
        "night, fog, blue eyes",  # and back to plain
        "night, (rain:1.2), blue eyes",
    ],
)
def test_one_change_of_a_tag_is_let_through(text):
    permit.check(run(), built(), prompt(text))


@pytest.mark.parametrize(
    "text, over, why",
    [
        (NIGHT, {}, "changes nothing"),
        ("day, rain, blue eyes", {}, "one tag"),
        ("night, (fog:1.2), blue eyes, rain, snow", {}, "one tag"),
        ("(fog:1.2), night, blue eyes", {}, "More of the prompt"),
        (NIGHT + ", <lora:b:1>", {}, "More of the prompt"),
        ("night, (fog:1.2)", {"locks": ["Blue Eyes"]}, "blue eyes is locked"),
        ("night, (fog:1.4), blue eyes", {"locks": ["fog"]}, "fog is locked"),
        ("night, (fog:1.4), blue eyes", {"allowed": ["prompt"]}, "Weights"),
        ("night, (fog:1.2), (rain:1.3)", {"allowed": ["prompt"]}, "Weights"),
        ("night, (fog:1.2)", {"allowed": ["weights"]}, "Only weights"),
        ("night, (fog:1.2), blue eyes, (hat:1.2)", {}, "character"),
    ],
)
def test_anything_else_in_the_prompt_isnt(text, over, why):
    with pytest.raises(permit.Refused, match=why):
        permit.check(run(**over), built(), prompt(text))


@pytest.mark.parametrize(
    "other",
    [
        {"checkpoint": "b.safetensors"},
        {"sampling": {**BODY["sampling"], "cfg": 7}},
        {"width": 1024},
        {"loras": []},
        {"characters": []},
        {"seed": {"mode": "fixed", "value": 2}},
        {"composer": {**BODY["composer"], "characters": []}},
        {"count": 4},
    ],
)
def test_an_experiment_changes_nothing_but_the_prompt(other):
    with pytest.raises(permit.Refused):
        permit.check(run(), built(), built(**other))


def test_a_lock_holds_against_the_baseline_not_only_the_last_step():
    """Step after step can't get where one step couldn't."""
    parent = prompt("night, (fog:1.4), blue eyes")
    with pytest.raises(permit.Refused, match="fog is locked"):
        permit.check(run(locks=["fog"]), parent, prompt("(fog:1.4), blue eyes"))


def test_an_input_this_doesnt_know_is_locked():
    with pytest.raises(permit.Refused, match="new thing"):
        permit.check(run(), built(), {**prompt("night, (fog:1.2)"), "new_thing": 1})


def test_a_sweep_takes_only_approved_values_of_its_settings():
    permit.check(sweep(), built(), cfg(8))
    for bad in (
        cfg(9),
        cfg(8, steps=30),
        cfg(6),
        built(checkpoint="b.safetensors"),
        prompt("day"),
        built(width=1024),
    ):
        with pytest.raises(permit.Refused):
            permit.check(sweep(), built(), bad)


def test_closer_values_stay_inside_the_approved_range():
    stages = [{"setting": "cfg", "values": [5, 7, 20], "closer": True}]
    r = sweep(progress={"stages": stages})
    permit.check(r, cfg(8), cfg(7))
    with pytest.raises(permit.Refused):
        permit.check(r, cfg(8), cfg(20))
    # Not asked for as closer ones, they aren't approved.
    with pytest.raises(permit.Refused):
        permit.check(sweep(), cfg(8), cfg(7))


def test_the_baseline_is_queued_as_it_is():
    permit.check(run(), None, built())
    with pytest.raises(permit.Refused):
        permit.check(run(), None, cfg(7))


@pytest.mark.parametrize(
    "lock, text, why",
    [
        ("tag:fog", "night, (fog:1.4), blue eyes", "fog is locked"),
        ("tag:blue eyes", "night, (fog:1.2)", "blue eyes is locked"),
        ("blue_eyes", "night, (fog:1.2)", "blue eyes is locked"),
        # A locked tag isn't brought in either.
        ("tag:rain", "night, (fog:1.2), blue eyes, rain", "rain is locked"),
        ("Prompt", "night, (fog:1.2), blue eyes, rain", "prompt is locked"),
    ],
)
def test_locks_as_the_composer_names_them(lock, text, why):
    with pytest.raises(permit.Refused, match=why):
        permit.check(run(locks=[lock]), built(), prompt(text))
    # Others hold nothing here.
    others = ["tag:street", "Negative", "Settings"]
    permit.check(run(locks=others), built(), prompt(text))


def test_the_composer_says_what_the_prompt_does():
    """It is what Generate opens again: a step can't leave it behind."""
    parts = [*BODY["positive"][:2], {**BODY["positive"][2], "text": NIGHT + ", rain"}]
    for composer in ({}, {"prompt": NIGHT + ", snow"}):
        with pytest.raises(permit.Refused, match="composer"):
            permit.check(
                run(),
                built(),
                built(positive=parts, composer={**BODY["composer"], **composer}),
            )


def test_so_does_its_negative():
    negative = [{"kind": "text", "role": "prompt", "text": "blurry"}]
    composer = {**BODY["composer"], "negative": "blurry"}
    r = run(baseline={"inputs": built(negative=negative, composer=composer)})
    base = r.baseline["inputs"]
    more = [{**negative[0], "text": "blurry, grain"}]
    permit.check(
        r,
        base,
        built(negative=more, composer={**composer, "negative": "blurry,  grain"}),
    )
    with pytest.raises(permit.Refused, match="composer"):
        permit.check(r, base, built(negative=more, composer=composer))
