"""Where a clip skip goes in a workflow, and what a request then sends."""

import json
from pathlib import Path

from moire.services.generate import builtin_generator, clip_skip, recipe_diff, remix
from moire.services.generate.clip_skip import with_clip_skip
from moire.services.generate.generator_graph import (
    LoraPick,
    build_prompt,
    sampling_defaults,
)

VALUES = {"positive": "a", "negative": "b", "seed": 1}


def built(graph, slots, **values):
    return build_prompt(graph, with_clip_skip(graph, slots), {**VALUES, **values})


def test_a_workflow_with_its_own_is_written_there():
    g = json.loads(
        (Path(__file__).parent / "fixtures/graph_hires_detailer.json").read_text()
    )
    path = clip_skip.find(g)["clip_skip"]
    assert path[1] == "stop_at_clip_layer"
    slots = {"positive": ["14", "text"], "negative": ["13", "text"]}
    assert sampling_defaults(g, with_clip_skip(g, slots)) == {"clip_skip": -2}
    out = built(g, slots, clip_skip=-3)
    assert out[path[0]]["inputs"][path[1]] == -3
    assert len(out) == len(g)


def test_loras_go_before_the_one_put_in():
    g, slots = builtin_generator.graph(), builtin_generator.slots()
    out = built(g, slots, clip_skip=-2, loras=[LoraPick("rain.safetensors", 0.8)])
    skip = out["6"]["inputs"]["clip"][0]
    assert out["7"]["inputs"]["clip"] == [skip, 0]
    lora = out[skip]["inputs"]["clip"][0]
    assert out[lora]["class_type"] == "LoraLoader"
    assert out[lora]["inputs"]["clip"] == ["4", 1]
    # And the image says so when it is remixed.
    assert remix.graph_settings(out)["sampling"]["clip_skip"] == -2


def test_a_linked_one_or_no_sampler_is_left_alone():
    g = builtin_generator.graph()
    g["20"] = {"class_type": "PrimitiveInt", "inputs": {"value": -2}}
    g["21"] = {
        "class_type": "CLIPSetLastLayer",
        "inputs": {"clip": ["4", 1], "stop_at_clip_layer": ["20", 0]},
    }
    g["6"]["inputs"]["clip"] = ["21", 0]
    assert clip_skip.find(g) == {}
    del g["3"]
    assert clip_skip.find(g) == {}


def test_a_remote_workflow_names_its_input():
    g = {"94": {"class_type": "Int to String", "inputs": {"int_": -2}}}
    slots = {"clip_skip": ["94", "int_"]}
    assert sampling_defaults(g, with_clip_skip(g, slots)) == {"clip_skip": -2}


def test_a_changed_clip_skip_is_a_change():
    gen = {
        "kind": "builtin",
        "graph": builtin_generator.graph(),
        "slots": builtin_generator.slots(),
    }

    def recipe(sampling):
        return recipe_diff.from_batch(
            {"sampling": sampling},
            gen,
            seed=1,
            index=0,
            images=1,
            generator_id="builtin",
        )

    assert recipe_diff.diff(recipe({}), recipe({"clip_skip": -2})) == [
        {"field": "clip_skip", "before": 0, "after": -2}
    ]
