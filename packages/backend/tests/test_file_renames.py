"""A model's file renamed with the user's workflow: its turn between images,
what follows it, and what happens when it can't be. ComfyUI is a fake."""

from __future__ import annotations

import asyncio

import pytest
import pytest_asyncio

from moire.services.generate import file_renames
from moire.services.generate.jobs import get_generation_manager
from moire.services.generate.model_renames import RenameError
from moire.services.tags import sensitivity_filter
from tests.runs_kit import ready_kit

FLAT = "styles/flat_color_xl.safetensors"
GRAPH = {
    "1": {
        "class_type": "Rename",
        "inputs": {"in": "{folder}", "from": "{old_name}", "to": "{new_name}"},
    }
}


@pytest_asyncio.fixture
async def kit(client, seed):
    async with ready_kit(client, seed) as k:
        yield k


async def own(client, graph=GRAPH):
    return await client.put(
        "/generate/comfyui/rename-workflow", json={"name": "mine.json", "graph": graph}
    )


async def call(client, label, name=FLAT, kind="lora"):
    return await client.put(
        "/generate/comfyui/names", json={"kind": kind, "name": name, "label": label}
    )


async def queue(client, lora=FLAT):
    body = {
        "base": "harbour",
        "checkpoint": "illustriousXL_v01.safetensors",
        "loras": [{"name": lora, "strength": 0.8}],
    }
    r = await client.post("/generate/batches", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_a_files_new_name():
    new = file_renames.new_name
    assert new(FLAT, "Soft, flat") == "styles/Soft_flat.safetensors"
    assert new("a\\civitai_7_Old.pt", "Lamp") == "a\\civitai_7_Lamp.pt"
    assert new("pos/aesthetic", "Nice v1.5") == "pos/Nice_v1.5"
    with pytest.raises(RenameError):
        new(FLAT, " / ")


async def test_a_workflow_says_both_names(client):
    half = {"1": {"class_type": "Rename", "inputs": {"from": "{old_name}"}}}
    r = await own(client, half)
    assert r.status_code == 400 and "{new_name}" in r.json()["detail"]
    assert (await own(client)).json()["name"] == "mine.json"
    r = await client.put("/generate/comfyui/rename-workflow", json={"graph": None})
    assert r.json() == {"name": None, "graph": None}


async def test_without_one_the_name_is_only_shown(kit):
    got = (await call(kit.client, "Harbour")).json()
    assert got["renaming"] == [] and got["names"][0]["label"] == "Harbour"


async def test_the_file_is_renamed_between_images(kit):
    client, comfy, m = kit.client, kit.fake, get_generation_manager()
    await own(client)
    await queue(client)
    await queue(client)
    await m.tick()
    (image,) = comfy.pending
    got = (await call(client, "Soft flat")).json()
    assert got["names"] == [
        {"kind": "lora", "key": "flat_color_xl", "label": "Soft flat"}
    ]
    assert got["renaming"][0]["state"] == "pending"
    await m.tick()
    assert comfy.pending == [image]
    comfy.finish(image)
    await m.tick()
    (pid,) = comfy.pending
    assert comfy.prompts[pid]["1"]["inputs"] == {
        "in": "loras",
        "from": FLAT,
        "to": "Soft_flat.safetensors",
    }
    # Not while it is under way, and nothing else goes.
    assert (await call(client, "Other")).status_code == 400
    await m.tick()
    assert comfy.pending == [pid]
    comfy.loras[0] = "styles/Soft_flat.safetensors"
    comfy.finish(pid, images=0)
    await m.tick()
    got = (await client.get("/generate/comfyui/names")).json()
    assert got["renaming"] == []
    assert got["names"] == [{"kind": "lora", "key": "Soft_flat", "label": "Soft flat"}]
    assert got["renamed"] == [
        {"kind": "lora", "key": "flat_color_xl", "stem": "Soft_flat"}
    ]
    listed = (await client.get("/generate/comfyui/models")).json()["loras"]
    assert "styles/Soft_flat.safetensors" in listed and FLAT not in listed
    # What waited goes by the new one.
    nodes = comfy.prompts[comfy.order[-1]].values()
    assert "styles/Soft_flat.safetensors" in [
        n["inputs"].get("lora_name") for n in nodes
    ]


async def test_a_batch_queued_during_one_waits_for_it(kit):
    client, comfy, m = kit.client, kit.fake, get_generation_manager()
    await own(client)
    await call(client, "Soft flat")
    await m.tick()
    (pid,) = comfy.pending
    comfy.start(pid)
    batch = await queue(client)
    assert (comfy.running, comfy.pending) == ([pid], [])
    comfy.loras[0] = "styles/Soft_flat.safetensors"
    comfy.finish(pid, images=0)
    await m.tick()
    after = (await client.get(f"/generate/batches/{batch['_id']}")).json()
    assert after["inputs"]["loras"][0]["name"] == "styles/Soft_flat.safetensors"
    assert after["requests"][0]["state"] == "queued"


async def test_one_that_fails_says_why_and_is_asked_again(kit):
    client, comfy, m = kit.client, kit.fake, get_generation_manager()
    await own(client)
    await call(client, "Soft flat")
    await m.tick()
    comfy.fail(comfy.order[-1], "A file already has that name\ntrace")
    await m.tick()
    got = (await client.get("/generate/comfyui/names")).json()
    assert got["renaming"] == [
        {
            "kind": "lora",
            "key": "flat_color_xl",
            "state": "failed",
            "error": "A file already has that name",
        }
    ]
    assert got["names"][0]["key"] == "flat_color_xl"
    assert (await call(client, "Soft flat")).json()["renaming"][0]["state"] == "pending"
    # Back to its own name: nothing left to do.
    assert (await call(client, None)).json()["renaming"] == []


async def test_names_its_file_cant_have(kit, monkeypatch):
    client = kit.client
    await own(client)
    r = await call(client, "HU tao v2")
    assert r.status_code == 400 and "Another" in r.json()["detail"]
    monkeypatch.setattr(sensitivity_filter, "text_allowed", lambda s: "bad" not in s)
    r = await call(client, "a bad name")
    assert r.status_code == 400 and "filter" in r.json()["detail"]
    got = (await client.get("/generate/comfyui/names")).json()
    assert got["names"] == got["renaming"] == []


async def test_a_diffusion_model_is_in_its_own_folder(kit):
    client, comfy = kit.client, kit.fake
    await own(client)
    await call(client, "Calm flow", "flow_base.safetensors", "checkpoint")
    await get_generation_manager().tick()
    assert comfy.prompts[comfy.order[-1]]["1"]["inputs"]["in"] == "diffusion_models"


async def test_a_second_name_waits_for_the_pass_that_sends_the_first(kit):
    client, m = kit.client, get_generation_manager()
    await own(client)
    await call(client, "Soft flat")
    async with m.tick_lock:
        second = asyncio.create_task(call(client, "Other"))
        await asyncio.sleep(0.05)
        assert not second.done()
        await m.renames.send_next()
    # Sent meanwhile: it says so, and the one under way is still followed.
    assert (await second).status_code == 400
    (row,) = (await client.get("/generate/comfyui/names")).json()["renaming"]
    assert row["state"] == "queued"
