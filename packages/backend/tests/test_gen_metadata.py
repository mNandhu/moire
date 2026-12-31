"""Unit tests for pure generation-metadata extraction: A1111 string parsing,
ComfyUI graph walking, signature stability across id renumbering, tokenisation,
and grouping."""

import pytest

from moire.services.metadata import gen_metadata as gm
from moire.services.metadata import workflow_identity as wi


# --- A1111 -------------------------------------------------------------------

A1111_FULL = (
    "a cyberpunk city, neon, masterpiece\n"
    "Negative prompt: blurry, lowres\n"
    "Steps: 30, Sampler: Euler a, CFG scale: 7.5, Seed: 12345, "
    "Size: 512x768, Model: realisticVision_v5"
)


def test_a1111_parses_all_fields():
    g = gm.parse_a1111(A1111_FULL)
    assert g["source"] == "a1111"
    assert g["prompt"] == "a cyberpunk city, neon, masterpiece"
    assert g["negative"] == "blurry, lowres"
    assert g["seed"] == 12345
    assert g["steps"] == 30
    assert g["cfg"] == 7.5
    assert g["sampler"] == "Euler a"
    assert g["model"] == "realisticVision_v5"


def test_a1111_without_negative():
    g = gm.parse_a1111("just a prompt\nSteps: 20, Seed: 1")
    assert g["prompt"] == "just a prompt"
    assert g["negative"] is None
    assert g["seed"] == 1


def test_a1111_empty_is_safe():
    g = gm.parse_a1111("")
    assert g["source"] == "a1111"
    assert g["prompt"] is None and g["seed"] is None


# --- ComfyUI -----------------------------------------------------------------

COMFY = {
    "3": {
        "class_type": "KSampler",
        "inputs": {
            "seed": 999,
            "steps": 25,
            "cfg": 8.0,
            "sampler_name": "dpmpp_2m",
            "model": ["4", 0],
            "positive": ["6", 0],
            "negative": ["7", 0],
            "latent_image": ["5", 0],
        },
    },
    "4": {
        "class_type": "CheckpointLoaderSimple",
        "inputs": {"ckpt_name": "sdxl.safetensors"},
    },
    "6": {"class_type": "CLIPTextEncode", "inputs": {"text": "a fox in snow"}},
    "7": {"class_type": "CLIPTextEncode", "inputs": {"text": "ugly, blurry"}},
    "5": {"class_type": "EmptyLatentImage", "inputs": {"width": 1024, "height": 1024}},
}


def test_comfyui_structural_extraction():
    g = gm.parse_comfyui(COMFY)
    assert g["source"] == "comfyui"
    assert g["prompt"] == "a fox in snow"
    assert g["negative"] == "ugly, blurry"
    assert g["seed"] == 999
    assert g["steps"] == 25
    assert g["cfg"] == 8.0
    assert g["sampler"] == "dpmpp_2m"
    assert g["model"] == "sdxl.safetensors"


def test_comfyui_positive_negative_disambiguated_by_edge_not_order():
    # The negative encoder comes first in the graph: only the edge from the
    # sampler's `positive` link tells the two apart.
    graph = {"7": COMFY["7"], **{k: v for k, v in COMFY.items() if k != "7"}}
    assert next(iter(graph)) == "7"
    g = gm.parse_comfyui(graph)
    assert g["prompt"] == "a fox in snow"
    assert g["negative"] == "ugly, blurry"


def test_comfyui_model_via_lora_passthrough():
    graph = dict(COMFY)
    graph["3"] = {**COMFY["3"], "inputs": {**COMFY["3"]["inputs"], "model": ["8", 0]}}
    graph["8"] = {
        "class_type": "LoraLoader",
        "inputs": {"lora_name": "x.safetensors", "model": ["4", 0]},
    }
    g = gm.parse_comfyui(graph)
    assert g["model"] == "sdxl.safetensors"


def _with_layer(layer):
    """COMFY with a CLIPSetLastLayer between its checkpoint and its prompts."""
    graph = {
        **COMFY,
        "9": {
            "class_type": "CLIPSetLastLayer",
            "inputs": {"stop_at_clip_layer": layer, "clip": ["4", 1]},
        },
    }
    for nid in ("6", "7"):
        inputs = {**COMFY[nid]["inputs"], "clip": ["9", 0]}
        graph[nid] = {**COMFY[nid], "inputs": inputs}
    return graph


def test_clip_skip_is_read_in_comfyui_counting():
    assert gm.parse_comfyui(COMFY)["clip_skip"] is None
    assert gm.parse_comfyui(_with_layer(-2))["clip_skip"] == -2
    # Set by a link: decided at run time.
    assert gm.parse_comfyui(_with_layer(["5", 0]))["clip_skip"] is None
    # A1111 counts the same layer up from 1.
    assert gm.parse_a1111(A1111_FULL)["clip_skip"] is None
    g = gm.parse_a1111(A1111_FULL + ", Clip skip: 2")
    assert (g["clip_skip"], g["model"]) == (-2, "realisticVision_v5")


@pytest.mark.parametrize("held, read", [("-2", -2), (2, -2), ("0", None), ("x", None)])
def test_clip_skip_can_be_pinned(held, read):
    """A remote workflow holds it as text on a node of its own; 0 is the
    model's own layer."""
    raw = {
        "source": "comfyui",
        "prompt": {
            **COMFY,
            "94": {"class_type": "KeyWrite", "inputs": {"new_value_str": held}},
        },
    }
    pins = {"clip_skip": ["prompt.94.inputs.new_value_str"]}
    assert gm.clean_rule_fields(pins) == pins
    assert gm.extract(raw, {"fields": pins})["clip_skip"] == read


# --- Signature ---------------------------------------------------------------


def test_signature_stable_across_id_renumber():
    renumbered = {("4" + k if False else str(int(k) + 40)): v for k, v in COMFY.items()}
    assert wi.workflow_sig(COMFY) == wi.workflow_sig(renumbered)


def test_signature_stable_across_value_tweak():
    tweaked = dict(COMFY)
    tweaked["6"] = {
        "class_type": "CLIPTextEncode",
        "inputs": {"text": "totally different"},
    }
    assert wi.workflow_sig(COMFY) == wi.workflow_sig(tweaked)


def test_signature_changes_on_node_kind_change():
    extra = dict(COMFY)
    extra["99"] = {"class_type": "UpscaleModelLoader", "inputs": {}}
    assert wi.workflow_sig(COMFY) != wi.workflow_sig(extra)


def test_signature_none_on_empty():
    assert wi.workflow_sig({}) is None
    assert wi.workflow_sig(None) is None


# --- Tokenise / group --------------------------------------------------------


@pytest.mark.parametrize(
    "prompt, expected",
    [
        # Commas are the tag separator; multi-word tags keep their spaces.
        ("Cyberpunk City, neon, NEON", ["cyberpunk_city", "neon"]),
        # The reported bug: "hu tao \\(genshin impact\\)" is ONE tag, not hu + tao.
        (
            r"1girl, hu tao \(genshin impact\), smile",
            ["1girl", "hu_tao_(genshin_impact)", "smile"],
        ),
        # Loras are structured data (gen.loras), not prompt tags.
        ("1girl, <lora:foo:0.8>", ["1girl"]),
        # Bracket + trailing :weight stripped.
        ("(tag1:1.1,tag2)", ["tag1", "tag2"]),
        # The orphan :1.1 weight collapses to empty and is dropped.
        ("(tag1,tag2,:1.1)", ["tag1", "tag2"]),
        # name_(series) qualifiers are the dominant wd-tagger tag shape: the
        # closing paren is part of the tag and must survive.
        ("hatsune_miku_(vocaloid)", ["hatsune_miku_(vocaloid)"]),
        # Fully wrapping emphasis, weighted or not, reduces to the bare tag.
        ("(masterpiece)", ["masterpiece"]),
        ("(masterpiece:1.2)", ["masterpiece"]),
    ],
)
def test_tokenize_prompt(prompt, expected):
    assert gm.tokenize_prompt(prompt) == expected


def test_tokenize_keeps_numeric_tags():
    # A weight strip must not eat legitimate numeric tags (year, danbooru counts).
    assert "1990" in gm.tokenize_prompt("1990, sunset")


def test_group_id_is_one_per_signature_prompt_and_checkpoint():
    a = gm.group_id("sigX", "same prompt")
    assert a is not None and a == gm.group_id("sigX", "same prompt")
    assert gm.group_id("sigX", "p1") != gm.group_id("sigX", "p2")
    assert gm.group_id("sigX", "p1", "one") != gm.group_id("sigX", "p1", "two")
    assert gm.group_id("sigX", "p1", "one") == gm.group_id("sigX", "p1", "one")
    assert gm.group_id("sigX", "", "one") is None
    assert gm.group_id("sigX", "") is None
    assert gm.group_id("sigX", None) is None


# --- Dispatcher --------------------------------------------------------------


def test_extract_comfyui_fills_derived_fields():
    g = gm.extract({"source": "comfyui", "prompt": COMFY})
    assert g["model"] == "sdxl.safetensors"
    assert g["workflow_sig"] is not None
    assert "a_fox_in_snow" in g["prompt_terms"]
    assert g["group_id"] is not None


def test_extract_unknown_source_returns_none():
    assert gm.extract({"source": "nope"}) is None


def test_extract_positive_only_default_excludes_negative_terms():
    # A1111_FULL negative is "blurry, lowres"; default (positive-only) drops them.
    g = gm.extract({"source": "a1111", "parameters": A1111_FULL})
    assert g["seed"] == 12345
    assert "a_cyberpunk_city" in g["prompt_terms"]
    assert "blurry" not in g["prompt_terms"]
    assert "lowres" not in g["prompt_terms"]


def test_extract_positive_only_false_includes_negative_terms():
    g = gm.extract(
        {"source": "a1111", "parameters": A1111_FULL}, prompt_positive_only=False
    )
    assert "a_cyberpunk_city" in g["prompt_terms"]
    assert "blurry" in g["prompt_terms"]
    assert gm.extract(None) is None


# --- Path resolver -----------------------------------------------------------

RAW_COMFY = {"source": "comfyui", "prompt": COMFY}


@pytest.mark.parametrize(
    "raw, path, expected",
    [
        (RAW_COMFY, "prompt.6.inputs.text", "a fox in snow"),  # dict keys
        (RAW_COMFY, "prompt.3.inputs.positive.0", "6"),  # list index
        (RAW_COMFY, "prompt.999.inputs.text", None),  # missing
        (RAW_COMFY, "prompt.6.inputs.text.deeper", None),  # past a scalar
        (RAW_COMFY, "prompt.3.inputs.positive.99", None),  # index out of range
        (RAW_COMFY, "prompt.3.inputs.positive.x", None),  # not an index
        (RAW_COMFY, "", None),
        (None, "a.b", None),
    ],
)
def test_resolve_path(raw, path, expected):
    assert gm.resolve_path(raw, path) == expected


# --- Ruleset application -----------------------------------------------------


def test_pin_overrides_structural():
    rs = {
        "fields": {"prompt": ["prompt.7.inputs.text"]}
    }  # point prompt at the negative node
    g = gm.extract(RAW_COMFY, rs)
    assert g["prompt"] == "ugly, blurry"  # pin won
    assert g["negative"] == "ugly, blurry"  # structural untouched


def test_pin_null_leaves_structural_baseline():
    rs = {"fields": {"prompt": ["prompt.999.inputs.text"]}}  # resolves to None
    g = gm.extract(RAW_COMFY, rs)
    assert g["prompt"] == "a fox in snow"  # structural baseline intact


def test_first_non_null_pin_wins():
    rs = {"fields": {"prompt": ["prompt.999.inputs.text", "prompt.6.inputs.text"]}}
    assert gm.extract(RAW_COMFY, rs)["prompt"] == "a fox in snow"


def test_pin_on_link_or_dict_is_miss_falls_through():
    # `prompt.3.inputs.positive` is a link list ["6",0]; a str field rejects it.
    rs = {"fields": {"prompt": ["prompt.3.inputs.positive"]}}
    g = gm.extract(RAW_COMFY, rs)
    assert g["prompt"] == "a fox in snow"  # fell through to structural


def test_pinned_scalar_is_coerced_per_field():
    rs = {"fields": {"seed": ["prompt.3.inputs.steps"]}}  # steps is 25 (int already)
    g = gm.extract(RAW_COMFY, rs)
    assert g["seed"] == 25 and isinstance(g["seed"], int)


def test_empty_ruleset_behaves_like_none():
    assert gm.extract(RAW_COMFY, {"fields": {}}) == gm.extract(RAW_COMFY)
    assert gm.extract(RAW_COMFY, {}) == gm.extract(RAW_COMFY)


def test_unknown_rule_field_ignored():
    rs = {"fields": {"workflow_sig": ["prompt.6.inputs.text"], "bogus": ["x"]}}
    g = gm.extract(RAW_COMFY, rs)
    # workflow_sig stays the computed hash, not overridden by a pin
    assert g["workflow_sig"] == wi.workflow_sig(COMFY)


def test_resolve_ruleset_paths_reports_per_path():
    fields = {"prompt": ["prompt.6.inputs.text", "prompt.999.x"]}
    rows = gm.resolve_ruleset_paths(RAW_COMFY, fields)["prompt"]
    assert rows[0] == {
        "path": "prompt.6.inputs.text",
        "raw": "a fox in snow",
        "coerced": "a fox in snow",
    }
    assert rows[1] == {"path": "prompt.999.x", "raw": None, "coerced": None}


# --- Resilient JSON parsing (loads_lenient) ----------------------------------


def test_loads_lenient_valid_passes_through():
    assert gm.loads_lenient('{"a": 1, "b": [2, 3]}') == {"a": 1, "b": [2, 3]}


def test_loads_lenient_recovers_unescaped_control_char():
    # A real newline pasted into a text-encode widget; strict json.loads rejects.
    s = '{"6":{"class_type":"CLIPTextEncode","inputs":{"text":"line1\nmasterpiece"}}}'
    out = gm.loads_lenient(s)
    assert out["6"]["inputs"]["text"] == "line1\nmasterpiece"


def test_loads_lenient_recovers_trailing_bytes():
    # NUL padding / a concatenated blob after the document.
    s = '{"3":{"class_type":"KSampler"}}\x00\x00garbage'
    assert gm.loads_lenient(s) == {"3": {"class_type": "KSampler"}}


def test_loads_lenient_truncated_is_unrecoverable():
    assert gm.loads_lenient('{"3":{"inputs":{"seed":99') is None


def test_loads_lenient_empty_and_non_str():
    assert gm.loads_lenient("") is None
    assert gm.loads_lenient("   ") is None
    assert gm.loads_lenient(None) is None
    assert gm.loads_lenient(123) is None


# --- Non-finite-float sanitization (strict-JSON serialization guard) ---------


def test_sanitize_json_replaces_non_finite_with_none():
    nan = float("nan")
    inf = float("inf")
    src = {
        "prompt": {"34": {"is_changed": nan, "cfg": inf, "steps": 20}},
        "list": [1, nan, "ok"],
        "fine": 7.5,
    }
    out = gm.sanitize_json(src)
    assert out["prompt"]["34"]["is_changed"] is None
    assert out["prompt"]["34"]["cfg"] is None
    assert out["prompt"]["34"]["steps"] == 20
    assert out["list"] == [1, None, "ok"]
    assert out["fine"] == 7.5
    # Result must round-trip through strict JSON (what Starlette does).
    import json

    json.dumps(out, allow_nan=False)


def test_to_float_rejects_non_finite():
    # NaN/Infinity must never enter gen.* (they would 500 the feed on render).
    assert gm._to_float(float("nan")) is None
    assert gm._to_float(float("inf")) is None
    assert gm._to_float("NaN") is None
    assert gm._to_float(7.5) == 7.5


def test_to_int_rejects_non_finite():
    assert gm._to_int(float("nan")) is None
    assert gm._to_int(float("inf")) is None
    assert gm._to_int(20) == 20


def test_workflow_node_types_reads_class_types():
    graph = {
        "1": {"class_type": "KSampler"},
        "2": {"class_type": "LoraLoader"},
        "3": {"inputs": {}},
        "x": "not a node",
    }
    # Same multiset workflow_sig hashes: a node without class_type is "".
    assert sorted(wi.workflow_node_types(graph)) == ["", "KSampler", "LoraLoader"]
    assert wi.workflow_node_types(None) == []


def test_describe_signatures_subtracts_shared_baseline():
    base = ["KSampler", "CLIPTextEncode", "CLIPTextEncode", "VAEDecode"]
    out = wi.describe_signatures(
        {
            "a": base,
            "b": base + ["LoraLoader", "LoraLoader", "FaceDetailer"],
        }
    )
    assert out["a"] == {"node_count": 4, "distinct": []}
    assert out["b"]["node_count"] == 7
    assert out["b"]["distinct"] == [
        {"type": "LoraLoader", "count": 2},
        {"type": "FaceDetailer", "count": 1},
    ]


def test_describe_signatures_prefers_rare_nodes_and_skips_ui_nodes():
    base = ["KSampler"]
    out = wi.describe_signatures(
        {
            "a": base + ["PreviewImage", "PreviewImage", "Upscale"],
            "b": base + ["Upscale", "FaceDetailer"],
            "c": base,
        }
    )
    # FaceDetailer is in one sig, Upscale in two: the rarer names it first.
    assert [d["type"] for d in out["b"]["distinct"]] == ["FaceDetailer", "Upscale"]
    assert [d["type"] for d in out["a"]["distinct"]] == ["Upscale"]


def test_describe_single_signature_lists_its_most_common_nodes():
    out = wi.describe_signatures({"a": ["A", "B", "B", "C"]}, limit=2)
    assert out["a"]["distinct"] == [
        {"type": "B", "count": 2},
        {"type": "A", "count": 1},
    ]


def test_describe_signatures_ignores_unreadable_samples_for_baseline():
    base = ["KSampler", "CLIPTextEncode"]
    out = wi.describe_signatures(
        {"a": base, "b": base + ["FaceDetailer"], "broken": []}
    )
    # Without the guard, "broken" would zero the baseline and name every
    # workflow after the shared KSampler/CLIPTextEncode nodes.
    assert out["a"]["distinct"] == []
    assert [d["type"] for d in out["b"]["distinct"]] == ["FaceDetailer"]
    assert out["broken"] == {"node_count": 0, "distinct": []}


def test_editor_node_types_reads_ui_graph():
    wf = {"nodes": [{"type": "KSampler"}, {"type": "Note"}, {"id": 3}, "junk"]}
    assert wi.editor_node_types(wf) == ["KSampler", "Note"]
    assert wi.editor_node_types({"nodes": "x"}) == []
    assert wi.editor_node_types(None) == []


def test_node_type_similarity_is_multiset_jaccard():
    assert wi.node_type_similarity(["A", "B"], ["A", "B"]) == 1.0
    assert wi.node_type_similarity(["A", "A"], ["A"]) == 0.5
    assert wi.node_type_similarity([], []) == 0.0


def test_match_workflow_file_picks_closest_above_threshold():
    base = ["KSampler", "VAEDecode", "CLIPTextEncode", "CLIPTextEncode", "SaveImage"]
    image = base + ["FaceDetailer"]
    files = [
        ("RemoteQV2.1", base),  # 5/6, just above threshold
        ("RemoteQV2.2", image),  # exact
        ("Other", ["LoadImage"]),
    ]
    assert wi.match_workflow_file(image, files) == ("RemoteQV2.2", 1.0)
    # The file has gained many nodes since: no longer recognisably this one.
    assert wi.match_workflow_file(["LoadImage", "X", "Y", "Z", "W"], files) is None
    assert wi.match_workflow_file([], files) is None


def test_match_workflow_file_ties_go_to_newest_name():
    t = ["A", "B", "C"]
    assert wi.match_workflow_file(t, [("V2.2", t), ("V2.1", t)]) == ("V2.2", 1.0)


def test_tokenize_space_and_underscore_spellings_are_one_term():
    assert gm.tokenize_prompt("blue eyes, blue_eyes,  blue   eyes") == ["blue_eyes"]


# --- loras -------------------------------------------------------------------


def test_comfy_loras_from_loader_chain_stackers_and_rgthree():
    graph = {
        "1": {
            "class_type": "LoraLoader",
            "inputs": {
                "lora_name": "styles/Twilight Style.safetensors",
                "strength_model": 0.5,
            },
        },
        "2": {
            "class_type": "LoraLoaderModelOnly",
            "inputs": {"lora_name": "eyes.safetensors", "strength_model": 1.0},
        },
        "3": {
            "class_type": "LoraLoader",
            "inputs": {"lora_name": "off.safetensors", "strength_model": 0},
        },
        "4": {
            "class_type": "Power Lora Loader (rgthree)",
            "inputs": {
                "lora_1": {"on": True, "lora": "detail.safetensors", "strength": 0.7},
                "lora_2": {"on": False, "lora": "skipped.safetensors", "strength": 1},
            },
        },
        "5": {
            "class_type": "LoRA Stacker",
            "inputs": {
                "lora_name_1": "a.pt",
                "model_str_1": 0.4,
                "lora_name_2": "None",
                "switch_1": "On",
            },
        },
        "6": {"class_type": "KSampler", "inputs": {"seed": 1}},
    }
    assert gm.comfy_loras(graph) == [
        {"name": "Twilight Style", "strength": 0.5},
        {"name": "eyes", "strength": 1.0},
        {"name": "detail", "strength": 0.7},
        {"name": "a", "strength": 0.4},
    ]


def test_a1111_loras_come_from_prompt_tokens():
    g = gm.parse_a1111("1girl, <lora:my_style:0.8>, <lora:other>\nSteps: 20")
    assert g["loras"] == [
        {"name": "my_style", "strength": 0.8},
        {"name": "other", "strength": None},
    ]
    assert "<lora" not in " ".join(gm.tokenize_prompt(g["prompt"]))


# --- prompts built at run time -------------------------------------------------

# The AutoCaption shape: fixed text + a captioner's output, joined by a concat
# node, shown by a ShowText node. The captioner's output isn't in the graph.
RUNTIME = {
    "17": {"class_type": "CLIPTextEncode", "inputs": {"text": ["81", 0]}},
    "31": {"class_type": "CLIPTextEncode", "inputs": {"text": "lowres"}},
    "42": {
        "class_type": "KSampler",
        "inputs": {"seed": 1, "positive": ["17", 0], "negative": ["31", 0]},
    },
    "78": {"class_type": "WD14Tagger|pysssss", "inputs": {"image": ["76", 0]}},
    "79": {"class_type": "Text Multiline", "inputs": {"text": "score_9, nahida"}},
    "81": {
        "class_type": "TextConcat",
        "inputs": {
            "delimiter": ",",
            "text1": ["79", 0],
            "text2": ["78", 0],
            "text3": "",
        },
    },
    "82": {"class_type": "ShowText|pysssss", "inputs": {"text": ["81", 0]}},
}


def test_runtime_prompt_from_the_editor_workflow_display_cache():
    workflow = {
        "nodes": [
            {
                "id": 82,
                "type": "ShowText|pysssss",
                "widgets_values": [["score_9, nahida,1girl, smile"]],
            }
        ]
    }
    g = gm.parse_comfyui(RUNTIME, workflow)
    assert g["prompt"] == "score_9, nahida,1girl, smile"
    assert g["negative"] == "lowres"


def test_runtime_prompt_from_the_api_graph_text_0_cache():
    graph = {
        **RUNTIME,
        "82": {
            "class_type": "ShowText|pysssss",
            "inputs": {"text": ["81", 0], "text_0": "cached, prompt"},
        },
    }
    assert gm.parse_comfyui(graph)["prompt"] == "cached, prompt"


def test_runtime_prompt_without_cache_keeps_the_resolvable_parts():
    assert gm.parse_comfyui(RUNTIME)["prompt"] == "score_9, nahida"


def test_sdxl_text_g_and_primitive_strings_resolve():
    graph = {
        "1": {
            "class_type": "CLIPTextEncodeSDXL",
            "inputs": {"text_g": ["2", 0], "text_l": ["2", 0]},
        },
        "2": {"class_type": "Primitive string", "inputs": {"string": "a cat"}},
        "3": {"class_type": "KSampler", "inputs": {"positive": ["1", 0]}},
    }
    assert gm.parse_comfyui(graph)["prompt"] == "a cat"


def test_extract_passes_the_workflow_for_display_caches():
    raw = {
        "source": "comfyui",
        "prompt": RUNTIME,
        "workflow": {
            "nodes": [
                {
                    "id": 82,
                    "type": "ShowText|pysssss",
                    "widgets_values": ["score_9, nahida, smile"],
                }
            ]
        },
    }
    assert "smile" in gm.extract(raw)["prompt_terms"]


def test_comfy_prompt_lora_tags_count_after_the_graph_loras():
    # A LoRA written into the prompt (a prompt-parsing encoder, or a remote
    # workflow) is a used LoRA too; one the graph loads isn't listed twice.
    graph = {
        "1": {
            "class_type": "LoraLoader",
            "inputs": {"lora_name": "eyes.safetensors", "strength_model": 1.0},
        },
        "2": {
            "class_type": "CLIPTextEncode",
            "inputs": {
                "text": "1girl, <lora:Fern_IlluXL.safetensors:0.8> <lora:fern_illuxl:0.6> <lora:Eyes:0.5>"
            },
        },
        "3": {
            "class_type": "KSampler",
            "inputs": {"seed": 1, "positive": ["2", 0], "negative": ["2", 0]},
        },
    }
    # A stock CLIPTextEncode reads the tags as text: not used LoRAs.
    g = gm.extract({"source": "comfyui", "prompt": graph})
    assert g["loras"] == [{"name": "eyes", "strength": 1.0}]
    # A prompt-parsing encoder (or a remote queue) applies them.
    graph["2"]["class_type"] = "ImpactWildcardEncode"
    graph["2"]["inputs"] = {"populated_text": graph["2"]["inputs"]["text"]}
    g = gm.extract(
        {"source": "comfyui", "prompt": graph},
        {"fields": {"prompt": ["prompt.2.inputs.populated_text"]}},
    )
    assert g["loras"] == [
        {"name": "eyes", "strength": 1.0},
        {"name": "Fern_IlluXL", "strength": 0.8},
    ]


# --- Prompt weights ----------------------------------------------------------


def test_prompt_weights_read_emphasis_as_the_source_does():
    text = "1girl, ((smile:1.2)), [red eyes], {solo}"
    assert gm.prompt_weights(text, "comfyui") == {"smile": 1.2}
    assert gm.prompt_weights(text, "a1111") == {"smile": 1.32, "red_eyes": 0.9091}


def test_prompt_weights_keep_the_weight_farthest_from_1():
    assert gm.prompt_weights("smile, (smile:1.3), (smile:0.8)", "comfyui") == {
        "smile": 1.3
    }
    # A tie keeps the first.
    assert gm.prompt_weights("(cat:0.8), (cat:1.2)", "comfyui") == {"cat": 0.8}


def test_a_doubly_escaped_qualifier_reads_as_the_source_does():
    # ComfyUI escapes only a paren: `\\(` is a stray backslash and a literal
    # paren, so one tag at 1. A1111 reads an escaped backslash, then a group.
    text = "furina \\\\(genshin impact\\\\), 1girl"
    assert gm.tokenize_prompt(text, source="comfyui") == [
        "1girl",
        "furina_(genshin_impact)",
    ]
    assert gm.prompt_weights(text, "comfyui") == {}
    assert gm.tokenize_prompt(text, source="a1111") == [
        "1girl",
        "furina_\\",
        "genshin_impact\\",
    ]
    assert gm.prompt_weights(text, "a1111") == {"genshin_impact\\": 1.1}


def test_extract_weights_come_from_the_positive_prompt_only():
    params = "(neon:1.2), city\nNegative prompt: (blurry:1.4), (neon:0.5)\nSteps: 20, Seed: 1"
    g = gm.extract(
        {"source": "a1111", "parameters": params}, prompt_positive_only=False
    )
    assert "blurry" in g["prompt_terms"]
    assert g["prompt_weights"] == {"neon": 1.2}


def test_derive_carries_weights_through_merge_and_split_rules():
    from moire.services.metadata.extraction_settings import ExtractionConfig
    from moire.services.metadata.prompt_guess import DEFAULT_KEYWORDS

    params = "(cat:1.2), (kitty:1.4), [dog], (outfit:0.8)\nSteps: 20, Seed: 1"
    config = ExtractionConfig(
        keywords=DEFAULT_KEYWORDS,
        positive_only=True,
        rules={"kitty": ["cat"], "outfit": ["shirt", "skirt"]},
    )
    g = gm.derive({"source": "a1111", "parameters": params}, None, config)
    assert g["prompt_weights"] == {
        "cat": 1.4,
        "dog": 0.9091,
        "shirt": 0.8,
        "skirt": 0.8,
    }
