"""Whether a workflow reads ``(tag:1.2)``: by its encoder nodes and the CLIP
they use, as ComfyUI's tokenizers do (docs/dev/llm-memory.md, Weight edits)."""

import json
from pathlib import Path

import pytest

from moire.services.generate import builtin_generator
from moire.services.generate.prompt_weights import (
    MISSING,
    UNKNOWN,
    UNREAD,
    UNUSED,
    told,
    unread,
)

FIXTURES = Path(__file__).parent / "fixtures"
SLOTS = builtin_generator.slots()


def loaded(kind: str, **inputs):
    """The built-in graph with its CLIP from a loader of its own."""
    graph = builtin_generator.graph()
    graph["20"] = {"class_type": kind, "inputs": inputs}
    graph["21"] = {
        "class_type": "LoraLoader",
        "inputs": {"model": ["4", 0], "clip": ["20", 0], "lora_name": "a"},
    }
    for node in ("6", "7"):
        graph[node]["inputs"]["clip"] = ["21", 1]
    return graph


@pytest.mark.parametrize("side", ["positive", "negative"])
def test_the_built_in_workflow_reads_weights_unless_its_checkpoint_does_not(side):
    graph = builtin_generator.graph()
    assert told(graph, SLOTS, side) is None
    assert told(graph, SLOTS, side, "folder/noobaiXL.safetensors") is None
    assert told(graph, SLOTS, side, "z_image_turbo.safetensors") == UNREAD


@pytest.mark.parametrize(
    "kind, inputs, why",
    [
        ("CLIPLoader", ("clip_l.safetensors", "stable_diffusion"), None),
        ("CLIPLoader", ("t5xxl_fp8_e4m3fn_scaled.safetensors", "chroma"), None),
        ("CLIPLoader", ("t5xxl_fp16.safetensors", "wan"), UNKNOWN),
        ("CLIPLoader", ("umt5_xxl_fp8_e4m3fn_scaled.safetensors", "wan"), UNKNOWN),
        ("CLIPLoader", ("byt5_small_glyphxl_fp16.safetensors", "sd3"), UNKNOWN),
        # Anima, whatever type its loader is set to.
        ("CLIPLoader", ("qwen_3_06b_base.safetensors", "stable_diffusion"), None),
        ("CLIPLoaderGGUF", ("Qwen3-0.6B-Q8_0.gguf", "qwen_image"), None),
        ("CLIPLoader", ("qwen306BBaseStyle_1.safetensors", "cosmos"), None),
        ("CLIPLoader", ("gemma_2_2b_fp16.safetensors", "lumina2"), None),
        ("CLIPLoader", ("gemma_2_2b_it_elm.safetensors", "pixeldit"), UNKNOWN),
        ("CLIPLoader", ("gemma_3_4b_it.safetensors", "lumina2"), UNREAD),
        ("CLIPLoader", ("qwen_3_4b.safetensors", "lumina2"), UNREAD),
        ("CLIPLoader", ("qwen_2.5_vl_7b_fp8_scaled.safetensors", "qwen_image"), UNREAD),
        ("CLIPLoader", ("mistral_3_small_flux2_fp8.safetensors", "flux2"), UNREAD),
        ("CLIPLoader", ("something_new.safetensors", "stable_diffusion"), UNKNOWN),
    ],
)  # fmt: skip
def test_a_text_encoder_file_tells(kind, inputs, why):
    name, type_ = inputs
    assert told(loaded(kind, clip_name=name, type=type_), SLOTS) == why


@pytest.mark.parametrize(
    "kind, type_, why",
    [
        ("DualCLIPLoader", "sdxl", None),
        ("DualCLIPLoader", "flux", None),
        ("DualCLIPLoaderGGUF", "sd3", None),
        ("DualCLIPLoader", "hunyuan_video_15", UNKNOWN),
        ("TripleCLIPLoader", None, None),
        ("QuadrupleCLIPLoader", None, UNKNOWN),
        ("SomeOtherLoader", "sdxl", UNKNOWN),
    ],
)
def test_loaders_of_several_encoders(kind, type_, why):
    graph = loaded(kind, clip_name1="a", clip_name2="b", type=type_)
    assert told(graph, SLOTS) == why
    # The picked checkpoint's own CLIP isn't the one in use.
    assert told(graph, SLOTS, checkpoint="z_image.safetensors") == why


def test_an_unknown_encoder_or_none_is_not_known_to_read():
    graph = builtin_generator.graph()
    graph["6"]["class_type"] = "SomeTextEncode"
    assert told(graph, SLOTS) == UNKNOWN
    assert told(graph, SLOTS, "negative") is None
    assert told({}, SLOTS) == UNKNOWN
    remote = json.loads((FIXTURES / "graph_no_sampler.json").read_text())
    assert told(remote, {"positive": ["13", "prompt"]}) == UNKNOWN


def test_a_negative_that_never_reaches_the_sampler():
    graph = builtin_generator.graph()
    assert told(graph, {**SLOTS, "negative": None}, "negative") == MISSING.format(
        side="negative"
    )
    graph["30"] = {
        "class_type": "ConditioningZeroOut",
        "inputs": {"conditioning": ["7", 0]},
    }
    graph["3"]["inputs"]["negative"] = ["30", 0]
    assert unread(graph, SLOTS, "negative") == UNUSED.format(side="negative")
    assert told(graph, SLOTS) is None


def test_text_is_followed_through_the_nodes_that_join_it():
    graph = json.loads((FIXTURES / "graph_runtime_prompt.json").read_text())
    # Beside a tagger's text, which can't be known, and past a display node.
    assert told(graph, {"positive": ["50", "text"]}) is None
    assert told(graph, {"positive": ["11", "text"]}) is None
    own = builtin_generator.graph()
    own["40"] = {"class_type": "Text Multiline", "inputs": {"text": ""}}
    own["41"] = {
        "class_type": "Text Find and Replace",
        "inputs": {"text": ["40", 0], "find": "(", "replace": ""},
    }
    own["6"]["inputs"]["text"] = ["41", 0]
    slots = {**SLOTS, "positive": ["40", "text"]}
    assert told(own, slots) == UNKNOWN
    own["41"]["inputs"]["find"] = "BG"
    assert told(own, slots) is None
    own["41"]["class_type"] = "Prompt Rewriter"
    assert told(own, slots) == UNKNOWN


def test_what_cannot_be_told_counts_as_read_until_the_user_says_otherwise():
    """One that runs elsewhere can't be followed."""
    remote = {"13": {"class_type": "RemoteRun", "inputs": {"prompt": "x"}}}
    slots = {"positive": ["13", "prompt"]}
    assert told(remote, slots) == UNKNOWN and unread(remote, slots) is None
    assert unread(remote, {**slots, "reads_weights": False}) == UNREAD
    # A side it has no input for still has none.
    assert unread(remote, slots, "negative") == MISSING.format(side="negative")
    # The user's word goes over one known not to read them, either way.
    known = loaded("CLIPLoader", clip_name="qwen_3_4b.safetensors", type="lumina2")
    assert unread(known, SLOTS) == UNREAD
    assert unread(known, {**SLOTS, "reads_weights": True}) is None
