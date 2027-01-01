"""Starting a graph from a picture: rewiring what Moiré sees, and the slots of
one that takes an image itself."""

import json
from pathlib import Path

import pytest

from moire.services.generate import builtin_generator, redraw
from moire.services.generate.generator_discovery import check_slots, discover
from moire.services.generate.generator_graph import GraphError, build_prompt
from moire.services.generate.hires import target_size

FIXTURES = Path(__file__).parent / "fixtures"


def _load(name: str):
    return json.loads((FIXTURES / name).read_text())


def _rewired(graph, **over):
    args = {"denoise": 0.4, "width": 1248, "height": 1824, "images": 1, **over}
    return redraw.rewired(graph, "moire/x.png", **args)


def _of(graph, class_type):
    return [n["inputs"] for n in graph.values() if n["class_type"] == class_type]


def _dangling(graph):
    return [
        v
        for n in graph.values()
        for v in n["inputs"].values()
        if isinstance(v, list) and len(v) == 2 and str(v[0]) not in graph
    ]


def test_rewired_drops_what_follows_the_base_sampler():
    graph = _load("graph_hires_detailer.json")
    before = {n["class_type"] for n in graph.values()}
    assert "FaceDetailer" in before
    g = _rewired(graph)
    after = {n["class_type"] for n in g.values()}
    assert not any("Detailer" in c or "Upscale" in c for c in after)
    (sampler,) = _of(g, "KSampler")
    assert sampler["denoise"] == 0.4
    assert len(_of(g, "LoadImage")) == 1 and not _dangling(g)
    # Its own LoRAs stay.
    assert len(_of(g, "LoraLoader")) == len(
        [
            n
            for n in _load("graph_hires_detailer.json").values()
            if n["class_type"] == "LoraLoader"
        ]
    )


def test_rewired_keeps_separate_loaders():
    """A diffusion model with its text encoder and VAE loaded beside it."""
    g = builtin_generator.graph()
    g["20"] = {"class_type": "VAELoader", "inputs": {"vae_name": "v.safetensors"}}
    g["21"] = {"class_type": "CLIPLoader", "inputs": {"clip_name": "c.safetensors"}}
    g["8"]["inputs"]["vae"] = ["20", 0]
    g["6"]["inputs"]["clip"] = g["7"]["inputs"]["clip"] = ["21", 0]
    g = _rewired(g)
    assert _of(g, "VAEEncode")[0]["vae"] == ["20", 0] == _of(g, "VAEDecode")[0]["vae"]
    assert "21" in g and not _dangling(g)


def test_what_can_start_from_an_image():
    assert redraw.starts(builtin_generator.graph(), builtin_generator.slots()) == "can"
    remote = _load("graph_no_sampler.json")
    assert redraw.starts(remote, {}) is None
    assert redraw.starts(remote, {"image": ["1", "image"]}) == "needs"
    with pytest.raises(GraphError):
        _rewired(remote)


def _img2img():
    g = builtin_generator.graph()
    del g["5"]
    g["30"] = {"class_type": "LoadImage", "inputs": {"image": "a.png"}}
    g["31"] = {
        "class_type": "ImageScale",
        "inputs": {"image": ["30", 0], "width": 640, "height": 960},
    }
    g["32"] = {
        "class_type": "VAEEncode",
        "inputs": {"pixels": ["31", 0], "vae": ["4", 2]},
    }
    g["33"] = {"class_type": "PrimitiveFloat", "inputs": {"value": 0.5}}
    g["3"]["inputs"].update(latent_image=["32", 0], denoise=["33", 0])
    return g


def test_setup_finds_the_starting_image_and_its_strength():
    g = _img2img()
    s = discover(g)["slots"]
    assert s["image"] == ["30", "image"] and s["denoise"] == ["33", "value"]
    assert s["width"] == ["31", "width"] and s["height"] == ["31", "height"]
    assert check_slots(g, s) == []
    assert check_slots(g, {**s, "denoise": None}) != []
    assert check_slots(g, {**s, "image": None}) != []
    out = build_prompt(
        g,
        s,
        {
            "positive": "x",
            "seed": 1,
            "image": "moire/b.png",
            "denoise": 0.3,
            "width": 800,
        },
    )
    assert out["30"]["inputs"]["image"] == "moire/b.png"
    assert out["33"]["inputs"]["value"] == 0.3 and out["31"]["inputs"]["width"] == 800


def test_target_size_is_in_steps_of_eight():
    assert target_size(832, 1216, 1.5) == (1248, 1824)
    assert target_size(833, 1217, 1.3) == (1080, 1584)
