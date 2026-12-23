"""The server's edit of a prompt, held to the browser's: ``result`` in the
fixture is checked by both (``promptEdits.test.ts``)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from moire.services.generate import builtin_generator, prompt_edit
from moire.services.generate.inputs import build_batch_inputs, replay_body

FIXTURE = json.loads(
    (Path(__file__).parent / "fixtures" / "mirrored" / "prompt_edits.json").read_text(
        encoding="utf-8"
    )
)


def body(prompt: str, negative: str) -> dict:
    shape = FIXTURE["body"]

    def put(parts, text):
        return [{**p, "text": text} if p.get("role") == "prompt" else p for p in parts]

    return {
        "positive": put(shape["positive"], prompt),
        "negative": put(shape["negative"], negative),
        "composer": {**shape["composer"], "prompt": prompt, "negative": negative},
    }


def sides(case: dict):
    for side, field in (("prompt", "Prompt"), ("negative", "Negative")):
        yield side, [c for c in case["changes"] if c["field"] == field]


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda c: c["why"])
def test_the_queue_body_the_browser_would_send(case):
    before = body(case["prompt"], case.get("negative", ""))
    after = before
    for side, changes in sides(case):
        after = prompt_edit.with_changes(after, side, changes)
    assert after == body(case["result"], case.get("negative_result", ""))
    # What it was made from is left as it was.
    assert before == body(case["prompt"], case.get("negative", ""))


def test_the_same_through_a_batch_and_back():
    """A run changes what a batch kept, not what the browser sent."""
    gen = {
        "kind": "builtin",
        "graph": builtin_generator.graph(),
        "slots": builtin_generator.slots(),
    }
    kept = build_batch_inputs(body("street, (fog:1.1)", "blurry"), gen, {}).inputs
    after = prompt_edit.with_changes(
        replay_body(kept), "prompt", [{"before": "fog", "after": "mist"}]
    )
    again = build_batch_inputs(after, gen, {}).inputs
    assert again["composer"]["prompt"] == "street, (mist:1.1)"
    assert "street, (mist:1.1)" in again["positive_text"]
    # The layers around it, the same word in one of them too.
    assert again["positive_text"].startswith("masterpiece, fog, soft light")
    assert again["negative_text"] == kept["negative_text"]


def test_a_batch_from_before_the_layers():
    old = {"base": "street, fog", "negative_base": "blurry"}
    new = prompt_edit.with_changes(old, "prompt", [{"before": "fog", "after": ""}])
    assert new == {"base": "street", "negative_base": "blurry"}
    assert prompt_edit.text_of(new, "negative") == "blurry"


def test_a_side_with_no_text_of_its_own_is_left_alone():
    """The composer never says what the parts that are sent don't."""
    only = {**body("street", ""), "negative": []}
    added = [{"before": "", "after": "blurry"}]
    assert prompt_edit.with_changes(only, "negative", added) == only
