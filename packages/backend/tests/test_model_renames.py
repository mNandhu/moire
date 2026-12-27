"""The user's own names for models, and a model file renamed for good."""

import asyncio
import json

import pytest
import sqlalchemy as sa

from moire.database import schema as t
from moire.database.db import async_conn, async_tx, sync_tx
from moire.services.generate import model_renames
from moire.services.metadata import model_names, reproject

GRAPH = {
    "1": {
        "class_type": "CheckpointLoaderSimple",
        "inputs": {"ckpt_name": "sub/Old_Mix.safetensors"},
    },
    "2": {
        "class_type": "LoraLoader",
        "inputs": {
            "lora_name": "old_style.safetensors",
            "strength_model": 0.7,
            "strength_clip": 0.7,
            "model": ["1", 0],
            "clip": ["1", 1],
        },
    },
    "3": {
        "class_type": "CLIPTextEncode",
        "inputs": {"text": "smile", "clip": ["2", 1]},
    },
    "4": {
        "class_type": "CLIPTextEncode",
        "inputs": {"text": "embedding:old_neg, blurry", "clip": ["2", 1]},
    },
    "5": {
        "class_type": "KSampler",
        "inputs": {
            "model": ["2", 0],
            "positive": ["3", 0],
            "negative": ["4", 0],
            "seed": 1,
            "steps": 20,
        },
    },
}


async def _names(client):
    return (await client.get("/generate/comfyui/names")).json()


async def _name(client, kind, name, label):
    return await client.put(
        "/generate/comfyui/names", json={"kind": kind, "name": name, "label": label}
    )


async def test_a_models_own_name_is_kept_until_cleared(client):
    r = await _name(client, "lora", "x/rain_v2.safetensors", "  Soft   rain ")
    assert r.json()["names"] == [
        {"kind": "lora", "key": "rain_v2", "label": "Soft rain"}
    ]
    # One per model, whatever folder it is asked by.
    await _name(client, "lora", "rain_v2", "Rain")
    assert [n["label"] for n in (await _names(client))["names"]] == ["Rain"]
    for gone in (None, " ", "rain_v2"):
        await _name(client, "lora", "rain_v2", "Rain")
        r = await _name(client, "lora", "rain_v2", gone)
        assert r.json()["names"] == []


async def test_a_bad_name_is_refused(client):
    assert (await _name(client, "lora", "rain", "x" * 200)).status_code == 400
    assert (await _name(client, "lora", " ", "Rain")).status_code == 400
    assert (await _name(client, "sampler", "rain", "Rain")).status_code == 422


def test_name_now_keeps_folder_and_extension_and_each_file_once():
    gen = {
        "model": "sub/Old.safetensors",
        "loras": [{"name": "a", "strength": 1}, {"name": "b", "strength": 0.5}],
        "embeddings": [
            {"name": "e", "negative": True},
            {"name": "f", "negative": True},
            {"name": "f", "negative": False},
        ],
    }
    model_names.name_now(
        gen,
        {"checkpoint": {"old": "new"}, "lora": {"a": "b"}, "embedding": {"e": "f"}},
    )
    assert gen["model"] == "sub/new.safetensors"
    assert gen["loras"] == [{"name": "b", "strength": 1}]
    assert [e["negative"] for e in gen["embeddings"]] == [True, False]


@pytest.mark.parametrize(
    "kind, doc, out",
    [
        (
            "lora",
            {
                "loras": [{"name": "s/old.safetensors", "strength": 1}],
                "prompt": "old, <lora:old:0.7>, <lora:old_two:1>",
                "n": {"lora": "old"},
            },
            {
                "loras": [{"name": "s/new.safetensors", "strength": 1}],
                "prompt": "old, <lora:new:0.7>, <lora:old_two:1>",
                "n": {"lora": "new"},
            },
        ),
        (
            "embedding",
            {
                "prompt": "old, (embedding:old:1.2), embedding:old.pt, embedding:old_b",
                "blocks": [
                    {"kind": "embedding", "name": "old"},
                    {"kind": "text", "text": "old"},
                ],
            },
            {
                "prompt": "old, (embedding:new:1.2), embedding:new.pt, embedding:old_b",
                "blocks": [
                    {"kind": "embedding", "name": "new"},
                    {"kind": "text", "text": "old"},
                ],
            },
        ),
        (
            "checkpoint",
            {"checkpoint": "Old", "prompt": "old", "tried": ["x/old.safetensors"]},
            {"checkpoint": "new", "prompt": "old", "tried": ["x/new.safetensors"]},
        ),
    ],
)
def test_renamer_changes_only_what_names_the_file(kind, doc, out):
    swap = model_renames.renamer(kind, "old.safetensors", "new.safetensors")
    assert swap(doc) == out


async def _settled():
    for _ in range(200):
        if not reproject.busy() and not await asyncio.to_thread(model_renames.behind):
            return
        await asyncio.sleep(0.02)
    raise AssertionError("images left under the old name")


def _image(seed, image_id):
    seed(image_id)
    with sync_tx() as conn:
        conn.execute(
            sa.insert(t.image_gen_raw).values(
                _id=image_id,
                library_id="L1",
                raw={"source": "comfyui", "prompt": GRAPH},
            )
        )
    reproject.reproject_ids([image_id])


async def _found(client, **params):
    r = await client.get("/images", params=params)
    assert r.status_code == 200, r.text
    return [i["_id"] for i in r.json()]


async def test_a_renamed_file_takes_its_images_and_settings_along(client, seed):
    _image(seed, "L1:a.png")
    async with async_conn() as conn:
        before = (await conn.execute(sa.select(t.images))).mappings().one()
    async with async_tx() as conn:
        await conn.execute(
            sa.insert(t.comfy_models),
            [
                {
                    "kind": "checkpoint",
                    "name": "sub/Old_Mix.safetensors",
                    "stem": "Old_Mix",
                },
                {"kind": "lora", "name": "old_style.safetensors", "stem": "old_style"},
            ],
        )
        await conn.execute(
            sa.insert(t.generation_batches).values(
                name="b",
                generator_id="builtin",
                state="done",
                inputs={
                    "checkpoint": "sub/Old_Mix.safetensors",
                    "loras": [{"name": "old_style.safetensors", "strength": 0.7}],
                },
            )
        )
    for kind, name, patch in (
        ("checkpoint", "Old_Mix", {"steps": 30, "prefix_text": "masterwork"}),
        ("lora", "old_style", {"bases": ["Anima"]}),
    ):
        await client.put(
            "/generate/comfyui/profiles",
            json={"kind": kind, "name": name, "patch": patch},
        )
    await _name(client, "checkpoint", "Old_Mix", "My mix")

    await model_renames.moved(
        "checkpoint", "sub/Old_Mix.safetensors", "sub/clean_mix.safetensors"
    )
    await model_renames.moved(
        "lora", "old_style.safetensors", "clean_style.safetensors"
    )
    await model_renames.moved("embedding", "old_neg", "clean_neg")
    await _settled()

    async with async_conn() as conn:
        row = (await conn.execute(sa.select(t.images))).mappings().one()
        inputs = (await conn.execute(sa.select(t.generation_batches.c.inputs))).scalar()
        preset = (await conn.execute(sa.select(t.prompt_presets))).mappings().one()
    gen = row["gen"]
    assert model_names.ckpt_key(gen["model"]) == "clean_mix" == preset["model"]
    assert preset["name"] == "clean_mix"
    assert [lo["name"] for lo in gen["loras"]] == ["clean_style"]
    assert [e["name"] for e in gen["embeddings"]] == ["clean_neg"]
    # A batch stays one group.
    assert row["gen_group_id"] == before["gen_group_id"]
    assert "old" not in json.dumps(inputs).lower()
    profiles = (await client.get("/generate/comfyui/profiles")).json()
    (ckpt,) = profiles["checkpoints"]
    assert ckpt["name"] == "sub/clean_mix.safetensors"
    assert ckpt["defaults"]["steps"] == 30
    assert profiles["loras"][0] == {
        "stem": "clean_style",
        "bases": ["Anima"],
        "set": True,
    }
    assert (await _names(client))["names"] == [
        {"kind": "checkpoint", "key": "clean_mix", "label": "My mix"}
    ]
    # By either name.
    for q in ("lora:old_style", "lora:clean_style", "embedding:old_neg"):
        assert await _found(client, q=q) == ["L1:a.png"]
    for model in ("Old_Mix", "clean_mix"):
        assert await _found(client, model=model) == ["L1:a.png"]

    # Read again from its file, which still says the old names.
    reproject.reproject_all(force=True)
    assert await asyncio.to_thread(model_renames.behind) == []


async def test_names_lead_to_the_last_one_and_back(client, seed):
    _image(seed, "L1:a.png")
    await model_renames.moved("lora", "old_style.safetensors", "b.safetensors")
    await model_renames.moved("lora", "b.safetensors", "c.safetensors")
    assert {(r["key"], r["stem"]) for r in (await _names(client))["renamed"]} == {
        ("old_style", "c"),
        ("b", "c"),
    }
    await _settled()
    assert await _found(client, q="lora:c") == ["L1:a.png"]
    # Its first name again: nothing leads away from it.
    await model_renames.moved("lora", "c.safetensors", "old_style.safetensors")
    assert {(r["key"], r["stem"]) for r in (await _names(client))["renamed"]} == {
        ("b", "old_style"),
        ("c", "old_style"),
    }
