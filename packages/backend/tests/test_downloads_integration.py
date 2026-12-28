"""Models a batch needs that ComfyUI doesn't have: asked about, downloaded by
ComfyUI before the batch's images, named as the user wants, and what happens
when that fails or is cancelled. ComfyUI and CivitAI are fakes."""

from __future__ import annotations

import httpx
import pytest
import pytest_asyncio

from moire.services.civitai import client as civitai
from moire.services.civitai import workflow as wf
from moire.services.generate import comfy_models, jobs as generation_jobs
from moire.services.generate.comfy_client import ComfyError
from moire.services.generate.downloads import file_name
from moire.services.generate.errors import Invalid
from moire.services.generate.jobs import get_generation_manager
from moire.services.tags import sensitivity_filter
from tests.runs_kit import ready_kit
from tests.test_civitai import on, site, version  # noqa: F401

FILE = "civitai_20_x.safetensors"
MODEL = {"id": 2, "name": "Lamp Glow", "type": "LORA"}
OWN = {
    "1": {
        "class_type": "Fetch",
        "inputs": {"id": "{version_id}", "to": "{folder}/{file_name}"},
    }
}


@pytest_asyncio.fixture
async def kit(on, site, seed):  # noqa: F811
    site["answers"]["/model-versions/20"] = version(20, model=MODEL)
    async with ready_kit(on, seed) as k:
        yield k


def body(name=FILE, **more):
    return {
        "base": "harbour",
        "checkpoint": "illustriousXL_v01.safetensors",
        "loras": [{"name": name, "strength": 0.8}],
        **more,
    }


def asked(save_as="Lamp Glow v1", name=FILE):
    return [{"kind": "lora", "name": name, "save_as": save_as}]


async def queue(client, **more):
    r = await client.post("/generate/batches", json=body(**more))
    assert r.status_code == 200, r.text
    return r.json()


async def get(client, batch):
    return (await client.get(f"/generate/batches/{batch['_id']}")).json()


def test_a_files_name_from_the_users():
    assert file_name("civitai_7_Old.safetensors", 7, "Soft lamp, v1.5!") == (
        "civitai_7_Soft_lamp_v1.5.safetensors"
    )
    assert file_name("civitai_7_Old.pt", 7, "灯 a/b:c") == "civitai_7_灯_a_b_c.pt"
    with pytest.raises(Invalid):
        file_name("civitai_7_Old.pt", 7, " ,/ ")


@pytest.mark.parametrize("graph", [None, [], {"nodes": []}, {"1": {"class_type": "A"}}])
def test_what_is_no_workflow(graph):
    with pytest.raises(wf.WorkflowError):
        wf.check(graph)


async def test_it_is_asked_about_and_comes_before_the_images(kit):
    client, comfy = kit.client, kit.fake
    r = await client.post(
        "/generate/downloads/plan", json={"files": [{"kind": "lora", "name": FILE}]}
    )
    (item,) = r.json()["items"]
    assert (item["save_as"], item["size"], item["coming"]) == (
        "Lamp Glow v1",
        1024 * 1024,
        False,
    )
    sent = len(comfy.order)
    batch = await queue(client, downloads=asked())
    assert len(comfy.order) == sent and batch["requests"][0]["state"] == "pending"
    m = get_generation_manager()
    await m.tick()
    pid = comfy.order[-1]
    assert comfy.prompts[pid]["1"] == {
        "class_type": "CivitaiModelSelector",
        "inputs": {"air": "urn:air:other:lora:civitai:2@20"},
    }
    comfy.start(pid)
    await m.tick()
    m._on_event(
        {
            "type": "progress",
            "data": {"prompt_id": pid, "node": "1", "value": 500_000, "max": 1_048_576},
        }
    )
    (d,) = (await get(client, batch))["downloads"]
    assert (d["state"], d["done"], d["total"]) == ("running", 500_000, 1_048_576)
    (active,) = (await client.get("/generate/status")).json()["active"]
    assert active["download"]["name"] == FILE
    tasks = (await client.get("/background")).json()["items"]
    (task,) = [t for t in tasks if t["kind"] == "civitai_download"]
    assert (task["name"], task["done"]) == ("Lamp Glow v1", 500_000)
    # Nothing else goes meanwhile.
    await m.tick()
    assert comfy.order[-1] == pid
    comfy.loras.append(FILE)
    comfy.finish(pid, images=0)
    await m.tick()
    after = await get(client, batch)
    assert after["downloads"][0]["state"] == "done"
    assert after["requests"][0]["state"] == "queued"
    nodes = comfy.prompts[comfy.order[-1]].values()
    assert FILE in [n["inputs"].get("lora_name") for n in nodes]
    # New until something is made with it.
    loras = (await client.get("/generate/comfyui/profiles")).json()["loras"]
    assert [x["stem"] for x in loras if x.get("new")] == ["civitai_20_x"]
    # Installed now: nothing to ask about.
    r = await client.post(
        "/generate/downloads/plan", json={"files": [{"kind": "lora", "name": FILE}]}
    )
    assert r.json()["items"] == []


async def test_the_file_goes_by_the_users_name_where_the_workflow_can(kit):
    client, comfy = kit.client, kit.fake
    r = await client.put("/civitai/workflow", json={"name": "mine.json", "graph": OWN})
    assert r.status_code == 200 and r.json()["name"] == "mine.json"
    batch = await queue(client, downloads=asked("Harbour lamp"))
    named = "civitai_20_Harbour_lamp.safetensors"
    assert batch["inputs"]["loras"][0]["name"] == named
    m = get_generation_manager()
    await m.tick()
    assert comfy.prompts[comfy.order[-1]]["1"]["inputs"] == {
        "id": "20",
        "to": f"loras/{named}",
    }
    names = (await client.get("/generate/comfyui/names")).json()
    assert names["names"] == [
        {"kind": "lora", "key": "civitai_20_Harbour_lamp", "label": "Harbour lamp"}
    ]
    # A draft that still says the old name follows.
    assert names["renamed"][0]["key"] == "civitai_20_x"
    # A second batch waits for the same download.
    other = await queue(client, name=named, downloads=asked("Else", named))
    assert other["downloads"][0]["_id"] == batch["downloads"][0]["_id"]


async def test_the_built_in_one_only_changes_the_shown_name(kit):
    batch = await queue(kit.client, downloads=asked("Harbour lamp"))
    assert batch["inputs"]["loras"][0]["name"] == FILE
    names = (await kit.client.get("/generate/comfyui/names")).json()["names"]
    assert names[0]["label"] == "Harbour lamp"


async def test_a_name_the_filter_hides_is_refused(kit, monkeypatch):
    monkeypatch.setattr(sensitivity_filter, "text_allowed", lambda s: "Lamp" not in s)
    r = await kit.client.post(
        "/generate/downloads/plan", json={"files": [{"kind": "lora", "name": FILE}]}
    )
    assert r.json()["items"][0]["save_as"] == ""
    r = await kit.client.post("/generate/batches", json=body(downloads=asked("Lamp")))
    assert r.status_code == 400
    assert (await kit.client.get("/generate/batches")).json() == []


async def test_a_failure_fails_the_batch_and_a_retry_asks_again(kit):
    client, comfy, m = kit.client, kit.fake, get_generation_manager()
    batch = await queue(client, downloads=asked(), count=2)
    await m.tick()
    comfy.fail(comfy.order[-1], "401 Unauthorized\ntraceback")
    await m.tick()
    failed = await get(client, batch)
    assert {q["state"] for q in failed["requests"]} == {"failed"}
    assert failed["requests"][0]["error"]["message"] == "401 Unauthorized"
    n = len(comfy.order)
    r = await client.post(f"/generate/batches/{batch['_id']}/retry-failed")
    assert r.json()["downloads"][0]["state"] == "pending"
    await m.tick()
    assert len(comfy.order) == n + 1
    assert "1" in comfy.prompts[comfy.order[-1]]
    # ComfyUI says it is done, but has no such file.
    comfy.finish(comfy.order[-1], images=0)
    await m.tick()
    again = await get(client, batch)
    assert "doesn't list" in again["requests"][0]["error"]["message"]


async def test_cancelling_the_batch_stops_its_download(kit):
    client, comfy, m = kit.client, kit.fake, get_generation_manager()
    first = await queue(client, downloads=asked())
    second = await queue(client, downloads=asked())
    await m.tick()
    pid = comfy.order[-1]
    comfy.start(pid)
    await m.tick()
    # The other one still needs it.
    await client.post(f"/generate/batches/{first['_id']}/cancel")
    assert comfy.interrupted == []
    await client.post(f"/generate/batches/{second['_id']}/cancel")
    assert comfy.interrupted == [pid]
    assert (await client.get("/generate/batches")).json() == []


async def test_without_the_node_pack_nothing_is_queued(kit, monkeypatch):
    async def info(self, *, fresh=False):
        return {"KSampler": {}}

    monkeypatch.setattr(generation_jobs.GenerationManager, "node_info", info)
    r = await kit.client.post(
        "/generate/downloads/plan", json={"files": [{"kind": "lora", "name": FILE}]}
    )
    assert r.json()["missing_nodes"] == ["CivitaiModelSelector", "PreviewAny"]
    assert r.json()["pack"] == wf.PACK_URL
    r = await kit.client.post("/generate/batches", json=body(downloads=asked()))
    assert r.status_code == 400 and "node pack" in r.json()["detail"]


async def test_queue_again_downloads_what_is_gone(kit):
    client, comfy, m = kit.client, kit.fake, get_generation_manager()
    batch = await queue(client, downloads=asked("Harbour lamp"))
    await m.tick()
    comfy.fail(comfy.order[-1])
    await m.tick()
    r = await client.post(f"/generate/batches/{batch['_id']}/requeue")
    assert r.status_code == 200, r.text
    assert r.json()["downloads"][0]["state"] == "pending"
    assert (await comfy_models.installed())["lora"]


async def test_turning_civitai_off_and_on_keeps_the_workflow(kit):
    await kit.client.put("/civitai/workflow", json={"name": "a", "graph": OWN})
    await kit.client.put("/civitai", json={"enabled": False})
    r = await kit.client.post("/generate/batches", json=body(downloads=asked()))
    assert r.status_code == 400
    assert (await kit.client.get("/civitai/workflow")).json()["name"] == "a"
    r = await kit.client.put("/civitai/workflow", json={"graph": None})
    assert r.json() == {"name": None, "graph": wf.BUILTIN}


async def test_the_key_only_asks_for_the_link(kit, monkeypatch):
    client, comfy, m = kit.client, kit.fake, get_generation_manager()
    graph = {"1": {"class_type": "Fetch", "inputs": {"from": "{link}"}}}
    r = await client.put("/civitai/workflow", json={"name": "a", "graph": graph})
    assert r.status_code == 200
    r = await client.put("/civitai/key", json={"key": " secret \n"})
    assert r.json()["has_key"] and "secret" not in r.text
    seen = []

    async def link(version_id, key):
        seen.append((version_id, key))
        return "https://files.example.com/x?signed=1"

    monkeypatch.setattr(civitai, "file_link", link)
    batch = await queue(client, downloads=asked())
    await m.tick()
    sent = comfy.prompts[comfy.order[-1]]
    assert sent["1"]["inputs"]["from"] == "https://files.example.com/x?signed=1"
    assert seen == [(20, "secret")]

    async def refused(version_id, key):
        raise civitai.CivitaiError("CivitAI refused your API key for this model", 401)

    # Asked again on a retry: a link lasts a while only.
    monkeypatch.setattr(civitai, "file_link", refused)
    comfy.fail(comfy.order[-1])
    await m.tick()
    await client.post(f"/generate/batches/{batch['_id']}/retry-failed")
    await m.tick()
    failed = await get(client, batch)
    assert "refused your API key" in failed["requests"][0]["error"]["message"]


@pytest.mark.parametrize(
    "status, to, said",
    [
        (307, "https://files.example.com/x", None),
        (307, "/login?reason=x", "add yours in Settings"),
        (401, "", "add yours in Settings"),
        (404, "", "no longer has"),
        (200, "", "HTTP 200"),
    ],
)
async def test_what_civitai_says_to_a_download(monkeypatch, status, to, said):
    real = httpx.AsyncClient
    answer = httpx.MockTransport(
        lambda r: httpx.Response(status, headers={"Location": to} if to else {})
    )
    monkeypatch.setattr(
        civitai.httpx, "AsyncClient", lambda **kw: real(transport=answer, **kw)
    )
    if said is None:
        assert await civitai.file_link(5, None) == to
        return
    with pytest.raises(civitai.CivitaiError, match=said):
        await civitai.file_link(5, None)


async def test_turned_off_before_its_turn_nothing_is_downloaded(kit):
    client, comfy, m = kit.client, kit.fake, get_generation_manager()
    batch = await queue(client, downloads=asked())
    await client.put("/civitai", json={"enabled": False})
    n = len(comfy.order)
    await m.tick()
    assert len(comfy.order) == n
    (request,) = (await get(client, batch))["requests"]
    assert request["error"]["message"] == "CivitAI is turned off"


async def test_a_list_that_cant_be_read_isnt_a_missing_file(kit, monkeypatch):
    client, comfy, m = kit.client, kit.fake, get_generation_manager()
    batch = await queue(client, downloads=asked())
    await m.tick()
    comfy.loras.append(FILE)
    comfy.finish(comfy.order[-1], images=0)

    async def refused(_client):
        raise ComfyError("502")

    with monkeypatch.context() as patch:
        patch.setattr(comfy_models, "refresh", refused)
        await m.tick()
        assert (await get(client, batch))["requests"][0]["state"] == "pending"
    await m.tick()
    after = await get(client, batch)
    assert after["downloads"][0]["state"] == "done"
    assert after["requests"][0]["state"] == "queued"


async def test_a_comfyui_without_models_tests_on_one_it_downloads(on, site, seed):  # noqa: F811
    name = "civitai_20_x.safetensors"
    model = {"id": 2, "name": "Lamp", "type": "Checkpoint"}
    site["answers"]["/model-versions/20"] = version(20, model=model)
    async with ready_kit(on, seed) as kit:
        client, comfy, m = kit.client, kit.fake, get_generation_manager()
        comfy.checkpoints, comfy.loras = [], []
        await m.check(refresh_models=True)
        r = await client.post(
            "/generate/generators/builtin/test",
            json={
                "checkpoint": name,
                "downloads": [{"kind": "checkpoint", "name": name}],
            },
        )
        assert r.status_code == 200, r.text
        await m.tick()
        assert comfy.prompts[comfy.order[-1]]["1"]["class_type"] == (
            "CivitaiModelSelector"
        )
        comfy.checkpoints = [name]
        comfy.finish(comfy.order[-1], images=0)
        await m.tick()
        nodes = comfy.prompts[comfy.order[-1]].values()
        assert name in [n["inputs"].get("ckpt_name") for n in nodes]


async def start(client, **more):
    r = await client.post("/generate/downloads", json={**asked()[0], **more})
    assert r.status_code == 200, r.text
    return r.json()


async def test_one_asked_for_on_its_own(kit):
    client, comfy, m = kit.client, kit.fake, get_generation_manager()
    await queue(client)
    await queue(client)
    await m.tick()
    (image,) = comfy.pending
    (d,) = await start(client)
    assert (d["state"], d["version_id"], d["for_batch"]) == ("pending", 20, False)
    # Asked for twice, it comes once; next, though a batch waits too.
    assert len(await start(client)) == 1
    comfy.finish(image)
    await m.tick()
    (pid,) = comfy.pending
    assert comfy.prompts[pid]["1"]["class_type"] == "CivitaiModelSelector"
    comfy.loras.append(FILE)
    comfy.finish(pid, images=0)
    await m.tick()
    (d,) = (await client.get("/generate/downloads")).json()
    assert d["state"] == "done"
    assert "CheckpointLoaderSimple" in str(comfy.prompts[comfy.order[-1]])
    # There already: nothing to do.
    n = len(comfy.order)
    await start(client)
    await m.tick()
    assert len(comfy.order) == n


async def test_one_on_its_own_is_cancelled_or_fails_alone(kit):
    client, comfy, m = kit.client, kit.fake, get_generation_manager()
    (d,) = await start(client)
    r = await client.delete(f"/generate/downloads/{d['_id']}")
    assert r.json() == []
    await m.tick()
    assert comfy.pending == []
    await start(client)
    await m.tick()
    comfy.fail(comfy.order[-1], "No space left")
    await m.tick()
    (d,) = (await client.get("/generate/downloads")).json()
    assert (d["state"], d["error"]["message"]) == ("failed", "No space left")
    # Asked for again, that is what is shown.
    (d,) = await start(client)
    assert d["state"] == "pending"
    comfy.start(comfy.pending[0]) if comfy.pending else await m.tick()
    r = await client.delete(f"/generate/downloads/{d['_id']}")
    await m.tick()
    assert (await client.get("/generate/downloads")).json() == []


async def test_one_a_batch_waits_for_too(kit):
    client, m = kit.client, get_generation_manager()
    batch = await queue(client, downloads=asked())
    (d,) = await start(client)
    assert d["for_batch"]
    assert (await client.delete(f"/generate/downloads/{d['_id']}")).status_code == 400
    # The batch cancelled, it still comes.
    await client.post(f"/generate/batches/{batch['_id']}/cancel")
    (d,) = (await client.get("/generate/downloads")).json()
    assert d["state"] in ("pending", "queued") and not d["for_batch"]
    await m.tick()
    assert (await client.get("/generate/downloads")).json()[0]["state"] == "queued"
