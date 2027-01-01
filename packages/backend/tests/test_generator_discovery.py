"""Generator setup discovery against real workflow shapes (prompt texts
replaced): a txt2img with hires, FaceDetailer and Ultimate SD Upscale; an
img2img whose positive is joined at run time; a remote workflow with no
sampler at all."""

import json
from pathlib import Path

import pytest

from moire.services.generate import builtin_generator
from moire.services.generate.generator_discovery import (
    base_sampler,
    check_slots,
    discover,
    seed_groups,
)
from moire.services.generate.generator_graph import GraphError, build_prompt

FIXTURES = Path(__file__).parent / "fixtures"


def _load(name: str):
    return json.loads((FIXTURES / name).read_text())


@pytest.fixture
def hires():
    return _load("graph_hires_detailer.json")


@pytest.fixture
def runtime():
    return _load("graph_runtime_prompt.json")


def test_builtin_graph_finds_the_builtin_slots():
    d = discover(builtin_generator.graph())
    want = builtin_generator.slots()
    want.pop("checkpoint")  # never offered for a custom Generator
    got = dict(d["slots"])
    assert got.pop("per_request") == 1
    assert got == want
    assert check_slots(builtin_generator.graph(), d["slots"]) == []


def test_hires_graph(hires):
    d = discover(hires)
    s = d["slots"]
    # The first KSampler, not the detailer or the upscaler after it.
    assert d["found"]["sampler"]["node"] == "16"
    assert s["positive"] == ["14", "text"] and s["negative"] == ["13", "text"]
    # Ratio-select latent: a batch size but no width / height to write.
    assert s["batch_size"] == ["25", "batch_size"] and s["per_request"] == 4
    assert "width" not in s and "height" not in s
    assert s["steps"] == ["16", "steps"] and s["cfg"] == ["16", "cfg"]
    # After the graph's own four LoRAs.
    assert s["lora_model"] == ["40", 0] and s["lora_clip"] == ["40", 1]
    # Three passes, three different seeds: three groups, all ticked.
    assert [len(g["inputs"]) for g in d["seeds"]] == [1, 1, 1]
    assert sorted(s["seeds"]) == [["16", "seed"], ["26", "seed"], ["34", "seed"]]
    assert [o["saves"] for o in d["outputs"]].count(True) == 1
    assert d["input_images"] == []
    # The picker keeps prompt text, not detailer modes.
    assert [t["path"] for t in d["text_inputs"]] == [["13", "text"], ["14", "text"]]
    assert check_slots(hires, s) == []


def test_runtime_prompt_needs_a_pick(runtime):
    d = discover(runtime)
    pos = d["found"]["positive"]
    # The encoder's text is a join of two text nodes: offered, not chosen.
    assert pos["path"] == ["11", "text"] and pos["replaces_link"]
    assert "50.text" in pos["text"] and "137.string" in pos["text"]
    assert "positive" not in d["slots"]
    assert check_slots(runtime, d["slots"]) == ["Choose the positive prompt's node"]
    reach = {tuple(t["path"]): t["reaches"] for t in d["text_inputs"]}
    assert (
        reach[("50", "text")] == "positive" and reach[("137", "string")] == "positive"
    )
    assert reach[("12", "text")] == "negative"
    assert reach[("90", "text")] is None  # the detailer's own prompt
    # Group-node ids ("111:0") are listed like any other.
    assert ("111:0", "text") in reach
    assert d["input_images"][0]["node"] == "72"
    # No latent size: it encodes the input image.
    assert "width" not in d["slots"] and "batch_size" not in d["slots"]


def test_replacing_a_joined_prompt(runtime):
    slots = {**discover(runtime)["slots"], "positive": ["11", "text"]}
    assert check_slots(runtime, slots) == ["The positive prompt's input is a link"]
    slots["replace_links"] = ["positive"]
    assert check_slots(runtime, slots) == []
    g = build_prompt(
        runtime, slots, {"positive": "1girl", "negative": "bad", "seed": 5}
    )
    assert g["11"]["inputs"]["text"] == "1girl"
    assert runtime["11"]["inputs"]["text"] == ["18", 0]  # snapshot untouched
    with pytest.raises(GraphError):
        build_prompt(
            runtime, {**slots, "replace_links": []}, {"positive": "x", "seed": 1}
        )


def test_no_sampler_graph():
    g = _load("graph_no_sampler.json")
    d = discover(g)
    assert d["found"] == {"sampler": None, "loras": []}
    assert "positive" not in d["slots"] and "lora_model" not in d["slots"]
    # Without a sampler nothing is known to reach a prompt.
    assert all(t["reaches"] is None for t in d["text_inputs"])
    assert check_slots(g, d["slots"])[:2] == [
        "Choose the positive prompt's node",
        "Choose the negative prompt's node",
    ]


def test_base_sampler_skips_a_second_pass_listed_first():
    g = builtin_generator.graph()
    # A hires pass whose latent comes out of the first sampler, keyed first.
    g = {
        "1": {
            "class_type": "KSampler",
            "inputs": {"seed": 1, "positive": ["6", 0], "latent_image": ["2", 0]},
        },
        "2": {"class_type": "LatentUpscale", "inputs": {"samples": ["3", 0]}},
        **g,
    }
    assert base_sampler(g) == "3"


def test_linked_seed_is_written_on_its_seed_node():
    g = {
        "1": {"class_type": "Seed", "inputs": {"seed": 42}},
        "2": {"class_type": "KSampler", "inputs": {"seed": ["1", 0], "positive": None}},
        "3": {"class_type": "FaceDetailer", "inputs": {"seed": ["1", 0]}},
        "4": {"class_type": "KSampler", "inputs": {"seed": 0, "positive": None}},
    }
    groups = seed_groups(g)
    assert groups[0]["value"] == 42
    assert groups[0]["inputs"][0]["path"] == ["1", "seed"]
    assert [u["node"] for u in groups[0]["inputs"][0]["used_by"]] == ["2", "3"]
    assert groups[1]["inputs"][0]["path"] == ["4", "seed"]


def test_unet_graph_gets_a_model_only_chain():
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "flux.safetensors"}},
        "2": {"class_type": "DualCLIPLoader", "inputs": {"clip_name1": "a"}},
        "3": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": "p", "clip": ["2", 0]},
        },
        "4": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": "n", "clip": ["2", 0]},
        },
        "5": {
            "class_type": "EmptySD3LatentImage",
            "inputs": {"width": 1024, "height": 1024, "batch_size": 1},
        },
        "6": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["1", 0],
                "positive": ["3", 0],
                "negative": ["4", 0],
                "latent_image": ["5", 0],
                "seed": 3,
            },
        },
        "7": {"class_type": "SaveImage", "inputs": {"images": ["6", 0]}},
    }
    s = discover(g)["slots"]
    assert s["lora_model"] == ["1", 0] and s["lora_clip"] is None
    assert s["width"] == ["5", "width"]
    assert check_slots(g, s) == []


def test_check_slots_problems(hires):
    s = discover(hires)["slots"]
    assert "Positive and negative can't be the same input" in check_slots(
        hires, {**s, "negative": s["positive"]}
    )
    assert check_slots(hires, {**s, "positive": ["99", "text"]}) == [
        "The positive prompt's node isn't in this workflow"
    ]
    assert check_slots(hires, {**s, "steps": ["16", "model"]}) == [
        "Steps isn't a value in this workflow"
    ]
    no_save = {k: v for k, v in hires.items() if v["class_type"] != "SaveImage"}
    assert check_slots(no_save, s)[-1].startswith("Add a Save Image node")


def test_controlnet_advanced_keeps_the_sides_apart():
    g = builtin_generator.graph()
    g["20"] = {
        "class_type": "ControlNetApplyAdvanced",
        "inputs": {
            "positive": ["6", 0],
            "negative": ["7", 0],
            "control_net": ["21", 0],
        },
    }
    g["21"] = {"class_type": "ControlNetLoader", "inputs": {"control_net_name": "a"}}
    g["3"]["inputs"]["positive"] = ["20", 0]
    g["3"]["inputs"]["negative"] = ["20", 1]
    d = discover(g)
    assert d["slots"]["positive"] == ["6", "text"]
    assert d["slots"]["negative"] == ["7", "text"]
    reach = {tuple(t["path"]): t["reaches"] for t in d["text_inputs"]}
    assert reach[("6", "text")] == "positive" and reach[("7", "text")] == "negative"


def test_checkpoint_is_offered_not_chosen_and_fixed_values(hires):
    from moire.services.generate.generator_discovery import fixed_values

    d = discover(hires)
    assert d["found"]["checkpoint"] == {
        "path": ["20", "ckpt_name"],
        "value": "noobaiXLNAIXL_vPred10Version.safetensors",
    }
    assert "checkpoint" not in d["slots"]
    assert fixed_values(hires, d["slots"]) == {
        "checkpoint": "noobaiXLNAIXL_vPred10Version.safetensors",
        "size": "2:3 [832x1216 portrait]",
    }
    slots = {**d["slots"], "checkpoint": ["20", "ckpt_name"]}
    assert check_slots(hires, slots) == []
    assert fixed_values(hires, slots)["checkpoint"] is None
    built = builtin_generator.graph()
    assert fixed_values(built, builtin_generator.slots()) == {
        "checkpoint": None,
        "size": None,
    }


def test_custom_savers_count_previews_do_not():
    from moire.services.generate.generator_graph import is_save_image

    assert is_save_image("SaveImage") and is_save_image("Save Image w/o Metadata")
    assert is_save_image("Image Save")
    assert not is_save_image("PreviewImage") and not is_save_image(
        "Preview Image (Image Save)"
    )
    g = builtin_generator.graph()
    g["9"]["class_type"] = "Save Image w/o Metadata"
    assert check_slots(g, discover(g)["slots"]) == []
    assert discover(g)["outputs"][0]["saves"] is True


def test_a_unet_is_not_offered_as_a_checkpoint():
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "flux.safetensors"}},
        "3": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": "p", "clip": ["2", 0]},
        },
        "6": {
            "class_type": "KSampler",
            "inputs": {"model": ["1", 0], "positive": ["3", 0], "seed": 3},
        },
    }
    from moire.services.generate.generator_discovery import fixed_values

    assert "checkpoint" not in discover(g)["found"]
    assert fixed_values(g, {})["checkpoint"] == "flux.safetensors"


def test_drop_missing_takes_out_dead_branches_only(runtime):
    import copy

    from moire.services.generate.generator_graph import drop_missing

    g = build_prompt(
        runtime,
        {
            "positive": ["11", "text"],
            "replace_links": ["positive"],
            "negative": ["12", "text"],
        },
        {"positive": "1girl", "negative": "bad", "seed": 1},
    )
    before = copy.deepcopy(g)
    # The join (#18) and the display reading it (#22) feed no image now.
    left = drop_missing(g, {"TextConcat", "ShowText|pysssss", "WD14Tagger|pysssss"})
    assert "18" not in g and "22" not in g
    # The tagger feeds nothing Save Image needs either.
    assert "4" not in g
    # Save Image's folder is itself a join (#111:1): needed, so it stays.
    assert left == ["TextConcat"] and "111:1" in g
    # Missing but needed: left for ComfyUI to name.
    g2 = copy.deepcopy(before)
    assert drop_missing(g2, {"KSampler"}) == ["KSampler"]
    assert g2 == before


def test_left_out_loras_are_bypassed_and_the_insertion_point_follows(hires):
    from moire.services.generate.generator_graph import LoraPick

    d = discover(hires)
    assert [lo["node"] for lo in d["found"]["loras"]] == ["40", "41", "42", "43"]
    # Leave out the top of the chain (40, the insertion point) and one below.
    slots = {**d["slots"], "drop_loras": ["40", "42"]}
    assert check_slots(hires, slots) == []
    g = build_prompt(
        hires,
        slots,
        {
            "positive": "p",
            "negative": "n",
            "seed": 1,
            "loras": [LoraPick("styles/a.safetensors", 0.5)],
        },
    )
    assert "40" not in g and "42" not in g
    assert g["41"]["inputs"]["model"] == ["43", 0]
    # Moiré's LoRA now goes after 41, where 40 was.
    added = next(
        k
        for k, n in g.items()
        if n["inputs"].get("lora_name") == "styles/a.safetensors"
    )
    assert g[added]["inputs"]["model"] == ["41", 0]
    assert g["22"]["inputs"]["model"] == [added, 0]
    assert check_slots(hires, {**slots, "drop_loras": ["16"]}) == [
        "Node 16 isn't a LoRA loader"
    ]


def test_fill_defaults_like_the_editor_does():
    from moire.services.generate.generator_graph import fill_defaults

    g = {
        "1": {
            "class_type": "UltimateSDUpscale",
            "inputs": {"steps": 20, "image": ["2", 0]},
        },
        "2": {"class_type": "Unknown", "inputs": {}},
    }
    info = {
        "UltimateSDUpscale": {
            "input": {
                "required": {
                    "steps": ["INT", {"default": 20}],
                    "batch_size": ["INT", {"default": 1, "min": 1}],
                    "mode_type": [["Linear", "Chess"]],
                    "seam": ["COMBO", {"options": ["None", "Band"]}],
                    "tiled": ["BOOLEAN", {}],
                    "image": ["IMAGE"],
                    "upscale_model": ["UPSCALE_MODEL"],
                }
            }
        }
    }
    assert fill_defaults(g, info) == [
        ["1", "batch_size"],
        ["1", "mode_type"],
        ["1", "seam"],
        ["1", "tiled"],
    ]
    assert g["1"]["inputs"] == {
        "steps": 20,
        "image": ["2", 0],
        "batch_size": 1,
        "mode_type": "Linear",
        "seam": "None",
        "tiled": False,
    }


def test_carry_slots_needs_the_same_kind_of_node(hires):
    from moire.services.generate.generator_setup import carry_slots

    old = {
        **discover(hires)["slots"],
        "seeds": [["16", "seed"]],
        "width": ["25", "batch_size"],
    }
    new = {k: dict(v) for k, v in hires.items()}
    # Node 16 is now a different sampler class with a seed; 14 stays.
    new["16"] = {**new["16"], "class_type": "KSamplerAdvanced"}
    proposed = discover(new)["slots"]
    out = carry_slots(old, hires, new, proposed)
    assert out["positive"] == ["14", "text"]
    assert out["seeds"] == proposed["seeds"]  # the old seed node changed kind


def test_carry_slots_keeps_the_other_prompts_join(runtime):
    from moire.services.generate.generator_setup import carry_slots

    proposed = {
        **discover(runtime)["slots"],
        "positive": ["11", "text"],
        "replace_links": ["positive"],
    }
    old = {"negative": ["12", "text"], "replace_links": []}
    out = carry_slots(old, runtime, runtime, proposed)
    assert out["negative"] == ["12", "text"] and out["replace_links"] == ["positive"]


def test_fill_defaults_skips_link_only_inputs_and_respects_min():
    from moire.services.generate.generator_graph import fill_defaults

    g = {"1": {"class_type": "X", "inputs": {}}}
    info = {
        "X": {
            "input": {
                "required": {
                    "text": ["STRING", {"forceInput": True}],
                    "n": ["INT", {"min": 1}],
                }
            }
        }
    }
    assert fill_defaults(g, info) == [["1", "n"]] and g["1"]["inputs"] == {"n": 1}


def test_only_text_displays_are_cleared():
    from moire.services.generate.generator_graph import clear_display_text

    g = {
        "1": {
            "class_type": "ShowText|pysssss",
            "inputs": {"text": ["2", 0], "text2": "old"},
        },
        "2": {"class_type": "PreviewBridge", "inputs": {"image": "clipspace/mask.png"}},
    }
    clear_display_text(g)
    assert (
        g["1"]["inputs"]["text2"] == ""
        and g["2"]["inputs"]["image"] == "clipspace/mask.png"
    )


def test_family_pnginfo():
    from moire.services.generate.generator_graph import family_pnginfo

    assert family_pnginfo({"family": "f"}) == {"moire": {"family": "f"}}
    assert family_pnginfo({"kind": "upload"}) is None


def test_carry_slots_moves_a_starting_image_with_its_strength(runtime):
    from moire.services.generate.generator_setup import carry_slots

    graph = {
        **runtime,
        "90": {"class_type": "LoadImage", "inputs": {"image": "a.png"}},
        "91": {"class_type": "FloatValue", "inputs": {"value": 0.5}},
    }
    proposed = {**discover(runtime)["slots"]}
    old = {"image": ["90", "image"], "denoise": ["91", "value"]}
    out = carry_slots(old, graph, graph, proposed)
    assert out["image"] == old["image"] and out["denoise"] == old["denoise"]
    # Without where its strength went, the new version's own pair.
    out = carry_slots(
        old, graph, {k: v for k, v in graph.items() if k != "91"}, proposed
    )
    assert (out["image"], out["denoise"]) == (proposed["image"], proposed["denoise"])
