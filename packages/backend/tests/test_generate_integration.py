"""Generation end to end against a fake ComfyUI: settings, test-run gate,
batching into requests, failures, retry, cancel, lost, connection down."""

from __future__ import annotations

import asyncio
import io

import pytest
import pytest_asyncio
import sqlalchemy as sa
from PIL import Image
from PIL.PngImagePlugin import PngInfo

from moire.database import schema as t
from moire.database.db import async_conn, async_tx
from moire.services import activity
from moire.services.generate import (
    batches as generation_batches,
    comfy_history,
    comfy_settings,
    errors as generation_errors,
    jobs as generation_jobs,
    generator_test,
)
from moire.services.generate.jobs import get_generation_manager
from moire.services.generate.generators_store import load_generator
from tests.fake_comfy import FakeComfy

OUT = "OUT"


@pytest_asyncio.fixture
async def comfy(temp_db):
    generation_jobs.reset_for_tests()
    fake = FakeComfy()
    m = get_generation_manager()
    m.transport = fake.transport()
    await comfy_settings.update_settings(
        {"address": "http://fake", "output_library_id": OUT}
    )
    await m.configure()
    yield fake
    await m.stop()
    generation_jobs.reset_for_tests()


def scanned(seed, paths):
    """What the output library's scan does once ComfyUI writes the files."""
    for p in paths:
        seed(f"{OUT}:{p}", library_id=OUT, width=832, height=1216)


async def tick():
    await get_generation_manager().tick()


async def make_ready(client, fake, seed):
    r = await client.post("/generate/generators/builtin/test", json={})
    assert r.status_code == 200, r.text
    pid = fake.order[-1]
    await asyncio.to_thread(scanned, seed, fake.finish(pid, images=1))
    await tick()
    g = (await client.get("/generate/generators/builtin")).json()
    assert g["ready"] is True
    return pid


async def test_connection_and_models(client, comfy):
    r = await client.post("/generate/comfyui/test")
    assert r.json()["ok"] is True and r.json()["connected"] is True
    models = (await client.get("/generate/comfyui/models")).json()
    assert models["checkpoints"] == sorted(comfy.checkpoints, key=str.lower)
    assert "styles/flat_color_xl.safetensors" in models["loras"]
    assert models["embeddings"] == ["easynegative", "pos/aesthetic"]
    assert models["diffusion_models"] == ["flow_base.safetensors"]
    # ComfyUI's own order, not sorted.
    assert models["samplers"] == ["euler", "euler_ancestral", "dpmpp_2m"]
    assert models["schedulers"] == ["normal", "karras"]


async def test_headers_are_masked_and_kept(client, comfy):
    r = await client.put(
        "/generate/comfyui", json={"headers": {"Authorization": "Bearer secret"}}
    )
    assert r.json()["headers"] == {"Authorization": "••••"}
    await client.put(
        "/generate/comfyui", json={"headers": {"Authorization": "••••", "X-Other": "1"}}
    )
    s = await comfy_settings.get_settings()
    assert s["headers"] == {"Authorization": "Bearer secret", "X-Other": "1"}
    assert "secret" not in (await client.get("/generate/comfyui")).text


async def test_queue_refused_until_test_run_passes(client, comfy, seed):
    r = await client.post("/generate/batches", json={"base": "1girl"})
    assert r.status_code == 400
    pid = await make_ready(client, comfy, seed)
    # The test chains one installed LoRA at strength 0.
    loras = [n for n in comfy.prompts[pid].values() if n["class_type"] == "LoraLoader"]
    assert len(loras) == 1 and loras[0]["inputs"]["strength_model"] == 0.0
    # Test runs stay out of the Generations list.
    assert (await client.get("/generate/batches")).json() == []


async def test_eight_images_at_two_per_request(client, comfy, seed):
    await make_ready(client, comfy, seed)
    await comfy_settings.update_settings({"builtin_per_request": 2})
    r = await client.post(
        "/generate/batches",
        json={
            "base": "masterpiece",
            "extra": ["red_dress", "night", "embedding:easynegative"],
            "loras": [{"name": "styles/flat_color_xl.safetensors", "strength": 0.8}],
            "checkpoint": "illustriousXL_v01.safetensors",
            "width": 832,
            "height": 1216,
            "seed": {"mode": "fixed", "value": 100},
            "count": 8,
        },
    )
    assert r.status_code == 200, r.text
    batch = r.json()
    assert batch["name"] == "Built-in, red dress, night"
    active = (await client.get("/generate/status")).json()["active"]
    assert [(a["name"], a["requests"], a["finished"]) for a in active] == [
        ("Built-in, red dress, night", 4, 0)
    ]
    # A frame per image asked, at the batch's size, none made yet.
    assert len(active[0]["frames"]) == 8
    assert {f["state"] for f in active[0]["frames"]} == {"waiting"}
    assert (active[0]["width"], active[0]["height"]) == (832, 1216)
    assert [q["images"] for q in batch["requests"]] == [2, 2, 2, 2]
    assert [q["seed"] for q in batch["requests"]] == [100, 101, 102, 103]
    assert [q["state"] for q in batch["requests"]] == [
        "queued",
        "pending",
        "pending",
        "pending",
    ]

    first = comfy.order[-1]
    g = comfy.prompts[first]
    assert (
        g["6"]["inputs"]["text"]
        == "masterpiece, red_dress, night, embedding:easynegative"
    )
    assert g["5"]["inputs"]["batch_size"] == 2 and g["3"]["inputs"]["seed"] == 100

    # One request in ComfyUI at a time; each finish submits the next.
    for _ in range(4):
        pid = comfy.order[-1]
        scanned(seed, comfy.finish(pid))
        await tick()
    batch = (await client.get(f"/generate/batches/{batch['_id']}")).json()
    assert batch["state"] == "done"
    assert all(
        len(q["outputs"]) == 2 and all(o["in_library"] for o in q["outputs"])
        for q in batch["requests"]
    )
    listed = (await client.get("/generate/batches")).json()
    assert listed[0]["images"] == 8 and listed[0]["kept"] == 8


async def test_an_output_past_the_sensitivity_filter_is_kept_not_rejected(
    client, comfy, seed
):
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x", "count": 2})).json()
    scanned(seed, comfy.finish(comfy.order[-1], images=2))
    await tick()
    # Untagged, so of unknown level: past any maximum.
    await client.post("/sensitivity", json={"max_level": "general"})

    async def listed():
        got = (await client.get("/generate/batches")).json()[0]
        assert got["_id"] == b["_id"]
        return {k: got[k] for k in ("images", "kept", "hidden", "arriving", "thumbs")}

    assert await listed() == {
        "images": 2, "kept": 2, "hidden": 2, "arriving": 0, "thumbs": []
    }  # fmt: skip
    # Rejecting one is still a rejection, hidden or not.
    batch = (await client.get(f"/generate/batches/{b['_id']}")).json()
    first = batch["requests"][0]["outputs"][0]["image_id"]
    await client.post(f"/images/{first}/quarantine", json={"quarantined": True})
    got = await listed()
    assert (got["images"], got["kept"], got["hidden"]) == (2, 1, 1)


async def test_extra_images_are_kept_and_zero_is_reported(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x", "count": 2})).json()
    scanned(seed, comfy.finish(comfy.order[-1], images=3))
    await tick()
    comfy.finish(comfy.order[-1], images=0)
    await tick()
    reqs = (await client.get(f"/generate/batches/{b['_id']}")).json()["requests"]
    assert [len(q["outputs"]) for q in reqs] == [3, 0]
    assert [q["state"] for q in reqs] == ["done", "done"]
    # Its end is announced once, with the images it made; the test run isn't.
    finished = [e for e in activity.events()["items"] if e["kind"] == "generate"]
    assert [(e["batch_id"], e["status"], e["images"]) for e in finished][-1:] == [
        (b["_id"], "done", 3)
    ]
    await tick()
    again = [e for e in activity.events()["items"] if e["kind"] == "generate"]
    assert len(again) == len(finished)


async def test_first_request_rejected_keeps_nothing(client, comfy, seed):
    await make_ready(client, comfy, seed)
    comfy.reject_next = {
        "error": {"message": "Prompt outputs failed validation"},
        "node_errors": {
            "4": {
                "class_type": "CheckpointLoaderSimple",
                "errors": [
                    {
                        "type": "value_not_in_list",
                        "message": "Value not in list",
                        "details": "ckpt_name",
                        "extra_info": {"input_name": "ckpt_name"},
                    }
                ],
            }
        },
    }
    r = await client.post(
        "/generate/batches", json={"base": "x", "checkpoint": "gone.safetensors"}
    )
    assert r.status_code == 422
    assert r.json()["node_errors"][0]["input"] == "ckpt_name"
    assert (await client.get("/generate/batches")).json() == []


async def test_failure_retry_one_at_a_time(client, comfy, seed):
    await make_ready(client, comfy, seed)
    await comfy_settings.update_settings({"builtin_per_request": 2})
    b = (await client.post("/generate/batches", json={"base": "x", "count": 2})).json()
    comfy.fail(comfy.order[-1])
    await tick()
    batch = (await client.get(f"/generate/batches/{b['_id']}")).json()
    assert batch["state"] == "failed"
    req = batch["requests"][0]
    assert (
        req["error"]["message"] == "CUDA out of memory" and req["error"]["node"] == "3"
    )

    r = await client.post(
        f"/generate/batches/{b['_id']}/requests/{req['_id']}/retry",
        json={"single": True},
    )
    reqs = r.json()["requests"]
    assert [(q["images"], q["state"]) for q in reqs] == [(1, "pending"), (1, "pending")]
    await tick()
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    assert (await client.get(f"/generate/batches/{b['_id']}")).json()["state"] == "done"


async def test_cancel_pending_and_interrupt_running(client, comfy, seed):
    await make_ready(client, comfy, seed)
    seq = activity.events()["seq"]
    b = (await client.post("/generate/batches", json={"base": "x", "count": 3})).json()
    pid = comfy.order[-1]
    comfy.start(pid)
    await tick()
    r = await client.post(f"/generate/batches/{b['_id']}/cancel")
    assert [q["state"] for q in r.json()["requests"]] == [
        "running",
        "cancelled",
        "cancelled",
    ]
    assert comfy.interrupted == [pid]
    comfy.history[pid] = {
        "outputs": {},
        "status": {"status_str": "error", "messages": [["execution_interrupted", {}]]},
    }
    comfy.running.remove(pid)
    await tick()
    assert (await client.get(f"/generate/batches/{b['_id']}")).json()[
        "state"
    ] == "cancelled"
    # Whoever cancelled it knows: no notification.
    assert [e for e in activity.events()["items"] if e["seq"] > seq] == []


async def test_lost_when_comfyui_forgets_the_prompt(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x"})).json()
    comfy.pending.clear()  # ComfyUI restarted: in neither queue nor history
    await tick()
    batch = (await client.get(f"/generate/batches/{b['_id']}")).json()
    assert batch["requests"][0]["state"] == "lost"
    assert batch["state"] == "failed"


async def test_connection_down_pauses_and_refuses(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x", "count": 2})).json()
    comfy.up = False
    await tick()
    assert (await client.get("/generate/status")).json()["connected"] is False
    assert (await client.get(f"/generate/batches/{b['_id']}")).json()[
        "state"
    ] == "paused"
    assert (
        await client.post("/generate/batches", json={"base": "y"})
    ).status_code == 503
    comfy.up = True
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    assert (await client.get(f"/generate/batches/{b['_id']}")).json()[
        "state"
    ] == "running"


async def test_rename_and_requeue(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (
        await client.post("/generate/batches", json={"base": "x", "extra": ["a"]})
    ).json()
    r = await client.patch(f"/generate/batches/{b['_id']}", json={"name": "Keepers"})
    assert r.json()["name"] == "Keepers" and r.json()["auto_name"] is False
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    r = await client.post(f"/generate/batches/{b['_id']}/requeue")
    assert (
        r.status_code == 200
        and r.json()["_id"] != b["_id"]
        and r.json()["name"] == "Keepers"
    )


async def test_more_seeds_makes_the_image_again_on_new_seeds(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (
        await client.post(
            "/generate/batches",
            json={
                "base": "x",
                "extra": ["a"],
                "width": 832,
                "height": 1216,
                "seed": {"mode": "fixed", "value": 100},
                "count": 1,
            },
        )
    ).json()
    made = comfy.prompts[comfy.order[-1]]
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()

    async def outputs(batch_id):
        got = (await client.get(f"/generate/batches/{batch_id}")).json()
        return [o["image_id"] for q in got["requests"] for o in q["outputs"]]

    (image,) = await outputs(b["_id"])
    r = await client.post("/generate/more-seeds", json={"image_id": image})
    assert r.status_code == 200, r.text
    more = r.json()
    assert more["_id"] != b["_id"]
    seeds = [q["seed"] for q in more["requests"]]
    assert sum(q["images"] for q in more["requests"]) == 4
    assert len(set(seeds)) == len(seeds) and 100 not in seeds
    assert more["inputs"]["seed"] == {"mode": "random", "value": None}
    assert more["inputs"]["seeds"] == {"of": image, "batch": b["_id"]}
    assert more["original"]["image_id"] == image and b["original"] is None
    # Nothing else in the graph moved.
    again = comfy.prompts[comfy.order[-1]]
    assert again["6"] == made["6"]
    assert again["5"]["inputs"]["width"] == made["5"]["inputs"]["width"]

    # More of one of those: still tied to the batch it all started from.
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    second = (await outputs(more["_id"]))[0]
    r = await client.post("/generate/more-seeds", json={"image_id": second, "count": 8})
    assert r.json()["inputs"]["count"] == 8
    assert r.json()["inputs"]["seeds"] == {"of": second, "batch": b["_id"]}
    # Queue again of it is a plain batch.
    r = await client.post(f"/generate/batches/{more['_id']}/requeue")
    assert r.json()["inputs"]["seeds"] is None and r.json()["original"] is None

    # Only an image a batch of the user's made.
    seed("L1:other.png")
    r = await client.post("/generate/more-seeds", json={"image_id": "L1:other.png"})
    assert r.status_code == 400
    r = await client.post("/generate/more-seeds", json={"image_id": "L1:gone.png"})
    assert r.status_code == 404
    # Hidden by the sensitivity filter: neither shown nor queued from.
    await client.post("/sensitivity", json={"max_level": "general"})
    got = (await client.get(f"/generate/batches/{more['_id']}")).json()
    assert got["original"] is None
    r = await client.post("/generate/more-seeds", json={"image_id": image})
    assert r.status_code == 404


async def _drawn(client, comfy, seed, tmp_path, rating="general", **body):
    """One image of the built-in's, its file on disk with a prompt in it."""
    await make_ready(client, comfy, seed)
    r = await client.post(
        "/generate/batches",
        json={
            "base": "red_dress",
            "width": 832,
            "height": 1216,
            "checkpoint": "illustriousXL_v01.safetensors",
            "seed": {"mode": "fixed", "value": 100},
            "sampling": {"steps": 20},
            "count": 1,
            **body,
        },
    )
    assert r.status_code == 200, r.text
    made = comfy.prompts[comfy.order[-1]]
    await asyncio.to_thread(scanned, seed, comfy.finish(comfy.order[-1]))
    await tick()
    got = (await client.get(f"/generate/batches/{r.json()['_id']}")).json()
    image = got["requests"][0]["outputs"][0]["image_id"]
    path = tmp_path / "made.png"
    told = PngInfo()
    told.add_text("prompt", "secret words")
    Image.new("RGB", (832, 1216), (200, 30, 30)).save(path, pnginfo=told)
    async with async_tx() as conn:
        await conn.execute(
            sa.update(t.images)
            .where(t.images.c._id == image)
            .values(path=str(path), rating=rating)
        )
    return image, made


async def test_hires_draws_the_image_again_larger(client, comfy, seed, tmp_path):
    lora = "styles/flat_color_xl.safetensors"
    image, made = await _drawn(
        client, comfy, seed, tmp_path, loras=[{"name": lora, "strength": 0.8}]
    )
    offer = (await client.get(f"/generate/hires/{image}")).json()
    assert offer["base"] == "Illustrious" and offer["prompt_from"] == "image"
    (own,) = offer["workflows"]
    assert own["_id"] == "builtin" and own["suits"]
    assert own["checkpoint"] == offer["checkpoint"] == "illustriousXL_v01.safetensors"
    # Pony is another base model.
    assert own["checkpoints"] == ["illustriousXL_v01.safetensors"]

    r = await client.post("/generate/hires", json={"image_id": image, "scale": 1.5})
    assert r.status_code == 200, r.text
    b = r.json()
    assert (b["inputs"]["width"], b["inputs"]["height"]) == (1248, 1824)
    assert b["inputs"]["start"] == {"of": image, "denoise": 0.4, "scale": 1.5}
    assert b["original"]["image_id"] == image
    g = comfy.prompts[comfy.order[-1]]
    kinds = {n["class_type"]: n["inputs"] for n in g.values()}
    assert "EmptyLatentImage" not in kinds
    assert (kinds["ImageScale"]["width"], kinds["ImageScale"]["height"]) == (1248, 1824)
    sampler = kinds["KSampler"]
    assert sampler["denoise"] == 0.4 and sampler["seed"] == 100
    assert sampler["steps"] == 20
    assert g[sampler["latent_image"][0]]["class_type"] == "VAEEncode"
    # The same prompt, model and LoRAs.
    assert g["6"] == made["6"] and g["4"] == made["4"]
    assert kinds["LoraLoader"]["lora_name"] == lora
    # Only the pixels were sent.
    (sent,) = comfy.uploads
    assert b"secret words" not in sent
    png = sent[sent.index(b"\x89PNG") :]
    with Image.open(io.BytesIO(png)) as img:
        assert img.size == (832, 1216) and not img.info
        assert img.getpixel((5, 5)) == (200, 30, 30)
    # Queue again is the same again, without asking.
    r = await client.post(f"/generate/batches/{b['_id']}/requeue")
    assert r.json()["inputs"]["start"] == b["inputs"]["start"]


async def test_hires_refuses_what_it_cannot_draw(client, comfy, seed, tmp_path):
    image, _ = await _drawn(client, comfy, seed, tmp_path)

    async def asked(**body):
        r = await client.post("/generate/hires", json={"image_id": image, **body})
        return r.status_code, r.json()["detail"]

    assert await asked(scale=4) == (
        400,
        "3328 x 4864 is too large: 4096 a side at most",
    )
    status, _ = await asked(checkpoint="sdxl/pony_v6.safetensors")
    assert status == 400
    assert (await asked(generator_id="nope"))[0] == 400
    seed("L1:sizeless.png")
    for path in ("L1:sizeless.png", "L1:gone.png"):
        r = await client.get(f"/generate/hires/{path}")
        assert r.status_code == (400 if "sizeless" in path else 404)
    # Its file is gone: nothing is queued.
    (tmp_path / "made.png").unlink()
    before = len(comfy.order)
    assert await asked() == (422, "The starting image can't be read")
    assert len(comfy.order) == before


async def _elsewhere(seed, tmp_path, **doc):
    """An image Moiré didn't queue."""
    path = tmp_path / "elsewhere.png"
    Image.new("RGB", (832, 1216), (30, 200, 30)).save(path)
    seed("L1:elsewhere.png", width=832, height=1216, rating="general", **doc)
    async with async_tx() as conn:
        await conn.execute(
            sa.update(t.images)
            .where(t.images.c._id == "L1:elsewhere.png")
            .values(path=str(path))
        )
    return "L1:elsewhere.png"


async def test_hires_of_an_image_made_elsewhere(client, comfy, seed, tmp_path):
    await make_ready(client, comfy, seed)
    lora = "styles/flat_color_xl.safetensors"
    image = await _elsewhere(
        seed,
        tmp_path,
        gen={
            "source": "a1111",
            "model": "illustriousXL_v01",
            "prompt": "green_dress <lora:flat_color_xl:0.7>",
            "negative": "blurry",
            "seed": 42,
            "steps": 24,
            "loras": [{"name": "flat_color_xl", "strength": 0.7}],
        },
    )
    offer = (await client.get(f"/generate/hires/{image}")).json()
    assert offer["prompt_from"] == "image" and offer["base"] == "Illustrious"
    assert [(w["_id"], w["suits"]) for w in offer["workflows"]] == [("builtin", True)]
    r = await client.post("/generate/hires", json={"image_id": image, "scale": 1.5})
    assert r.status_code == 200, r.text
    inputs = r.json()["inputs"]
    assert inputs["positive_text"] == "green_dress"
    assert inputs["negative_text"] == "blurry"
    assert inputs["checkpoint"] == "illustriousXL_v01.safetensors"
    assert inputs["loras"] == [{"name": lora, "strength": 0.7}]
    kinds = {
        n["class_type"]: n["inputs"] for n in comfy.prompts[comfy.order[-1]].values()
    }
    assert kinds["KSampler"]["seed"] == 42 and kinds["KSampler"]["steps"] == 24


async def test_hires_of_an_image_that_says_nothing_asks_for_a_workflow(
    client, comfy, seed, tmp_path
):
    await make_ready(client, comfy, seed)
    image = await _elsewhere(seed, tmp_path, tags=["green_dress", "manual:mine"])
    offer = (await client.get(f"/generate/hires/{image}")).json()
    assert offer["base"] is None and offer["prompt_from"] == "ai_tags"
    (only,) = offer["workflows"]
    assert only["_id"] == "builtin" and not only["suits"]
    assert only["checkpoints"] == sorted(comfy.checkpoints, key=str.lower)
    # Never on one nobody chose.
    r = await client.post("/generate/hires", json={"image_id": image})
    assert r.status_code == 400 and "Choose a workflow" in r.json()["detail"]
    picked = {"generator_id": "builtin", "checkpoint": "sdxl/pony_v6.safetensors"}
    r = await client.post("/generate/hires", json={"image_id": image, **picked})
    assert r.status_code == 200, r.text
    inputs = r.json()["inputs"]
    assert inputs["positive_text"] == "green dress" and not inputs["loras"]
    assert inputs["checkpoint"] == picked["checkpoint"]


@pytest.mark.parametrize("rating", [None, "questionable"])
async def test_a_picture_that_may_not_be_safe_is_asked_about(
    client, comfy, seed, tmp_path, rating
):
    image, _ = await _drawn(client, comfy, seed, tmp_path, rating=rating)
    start = {"image_id": image, "denoise": 0.5}
    for path, body in (
        ("/generate/hires", {"image_id": image}),
        ("/generate/batches", {"base": "x", "start": start}),
    ):
        r = await client.post(path, json=body)
        assert r.status_code == 409 and not comfy.uploads, r.text
    r = await client.post(
        "/generate/hires", json={"image_id": image, "confirmed": True}
    )
    assert r.status_code == 200 and len(comfy.uploads) == 1


async def test_a_batch_starts_from_an_image(client, comfy, seed, tmp_path):
    image, _ = await _drawn(client, comfy, seed, tmp_path, private=True)
    r = await client.post(
        "/generate/batches",
        json={
            "base": "blue_dress",
            "width": 1024,
            "height": 1024,
            "count": 2,
            "per_request": 2,
            "start": {"image_id": image, "denoise": 0.6},
        },
    )
    assert r.status_code == 200, r.text
    inputs = r.json()["inputs"]
    # What comes of a private image is private too.
    assert inputs["start"] == {"of": image, "denoise": 0.6} and inputs["private"]
    kinds = {
        n["class_type"]: n["inputs"] for n in comfy.prompts[comfy.order[-1]].values()
    }
    assert kinds["RepeatLatentBatch"]["amount"] == 2
    assert kinds["ImageScale"]["crop"] == "center"
    assert kinds["KSampler"]["denoise"] == 0.6
    r = await client.post(
        "/generate/batches", json={"base": "x", "start": {"image_id": "L1:gone.png"}}
    )
    assert r.status_code == 400


async def test_queueing_again_asks_about_a_picture_rated_since(
    client, comfy, seed, tmp_path
):
    image, _ = await _drawn(client, comfy, seed, tmp_path)
    r = await client.post("/generate/hires", json={"image_id": image})
    assert "confirmed" not in r.json()["inputs"]["start"]
    first = r.json()["_id"]
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    got = (await client.get(f"/generate/batches/{first}")).json()
    larger = got["requests"][0]["outputs"][0]["image_id"]
    async with async_tx() as conn:
        await conn.execute(
            sa.update(t.images)
            .where(t.images.c._id == image)
            .values(rating="questionable")
        )
    sent = len(comfy.order)
    for path, body in (
        (f"/generate/batches/{first}/requeue", {}),
        ("/generate/more-seeds", {"image_id": larger, "count": 1}),
    ):
        r = await client.post(path, json=body)
        assert r.status_code == 409 and len(comfy.order) == sent, r.text
        r = await client.post(path, json={**body, "confirmed": True})
        assert r.status_code == 200, r.text
        assert r.json()["inputs"]["start"]["scale"] == 1.5
        sent = len(comfy.order)
    # Said once, that batch again doesn't ask.
    r = await client.post(f"/generate/batches/{r.json()['_id']}/requeue", json={})
    assert r.status_code == 200, r.text


async def test_the_starting_image_is_sent_once_and_an_outage_waits(
    client, comfy, seed, tmp_path
):
    image, _ = await _drawn(client, comfy, seed, tmp_path)
    body = {
        "base": "x",
        "count": 2,
        "per_request": 1,
        "start": {"image_id": image, "denoise": 0.5},
    }
    assert (await client.post("/generate/batches", json=body)).status_code == 200
    assert (await client.post("/generate/batches", json=body)).status_code == 200
    assert len(comfy.uploads) == 1
    # Gone from ComfyUI's folder: sent again.
    comfy.inputs.clear()
    assert (await client.post("/generate/batches", json=body)).status_code == 200
    assert len(comfy.uploads) == 2
    comfy.inputs.clear()
    for status, said in ((502, 503), (413, 422)):
        comfy.upload_status = status
        r = await client.post("/generate/batches", json=body)
        assert r.status_code == said, r.text


async def test_hires_needs_a_workflow_that_takes_the_size(
    client, comfy, seed, tmp_path
):
    from moire.services.generate import hires

    image, _ = await _drawn(client, comfy, seed, tmp_path)
    graph = {
        "1": {"class_type": "LoadImage", "inputs": {"image": "a.png"}},
        "2": {"class_type": "KSampler", "inputs": {"denoise": 0.5}},
    }
    slots = {"image": ["1", "image"], "denoise": ["2", "denoise"]}
    async with async_tx() as conn:
        await conn.execute(
            sa.insert(t.generators).values(
                _id="gfixed",
                name="Own size",
                kind="custom",
                graph=graph,
                slots=slots,
                ready=True,
                bases=[],
                created_at=0,
                updated_at=0,
            )
        )
    offer = await hires.options(image)
    assert [w["_id"] for w in offer["workflows"]] == ["builtin"]


async def test_hires_offers_another_base_models_workflow_after_its_own(
    client, comfy, seed, tmp_path
):
    lora = "styles/flat_color_xl.safetensors"
    image, _ = await _drawn(
        client, comfy, seed, tmp_path, loras=[{"name": lora, "strength": 0.8}]
    )
    built = await load_generator("builtin")
    graph, slots = built["graph"], built["slots"]
    async with async_tx() as conn:
        await conn.execute(
            sa.insert(t.generators).values(
                _id="gpony", name="Pony", kind="custom", graph=graph, slots=slots,
                ready=True, bases=["Pony"], created_at=0, updated_at=0,
            )
        )  # fmt: skip
    offer = (await client.get(f"/generate/hires/{image}")).json()
    own, other = offer["workflows"]
    assert own["_id"] == "builtin" and own["suits"]
    assert other["_id"] == "gpony" and not other["suits"]
    assert other["checkpoints"] == ["sdxl/pony_v6.safetensors"]
    r = await client.post(
        "/generate/hires",
        json={
            "image_id": image,
            "generator_id": "gpony",
            "checkpoint": "sdxl/pony_v6.safetensors",
        },
    )
    assert r.status_code == 200, r.text
    inputs = r.json()["inputs"]
    # The prompt goes along; LoRAs of another base model don't.
    assert "red_dress" in inputs["positive_text"] and not inputs["loras"]


async def test_a_private_batch_marks_all_that_comes_of_it(client, comfy, seed):
    await make_ready(client, comfy, seed)

    async def queue(path="/generate/batches", **body):
        r = await client.post(path, json=body)
        assert r.status_code == 200, r.text
        scanned(seed, comfy.finish(comfy.order[-1]))
        await tick()
        b = (await client.get(f"/generate/batches/{r.json()['_id']}")).json()
        return b, b["requests"][0]["outputs"][0]["image_id"]

    async def private(image):
        async with async_conn() as conn:
            return await generation_batches.private_image(conn, image)

    plain, open_image = await queue(base="x")
    assert "private" not in plain["inputs"] and not await private(open_image)
    secret, image = await queue(base="x", private=True)
    assert secret["inputs"]["private"] is True and await private(image)
    # Queue again and More seeds keep it, whatever the browser remembers.
    again, _ = await queue(f"/generate/batches/{secret['_id']}/requeue")
    more, _ = await queue("/generate/more-seeds", image_id=image, count=1)
    assert again["inputs"]["private"] is True and more["inputs"]["private"] is True
    # And mark what the browser alone knows to be private.
    again, _ = await queue(f"/generate/batches/{plain['_id']}/requeue", private=True)
    more, _ = await queue(
        "/generate/more-seeds", image_id=open_image, count=1, private=True
    )
    assert again["inputs"]["private"] is True and more["inputs"]["private"] is True

    # The image's own mark stays once no batch lists it.
    async with async_tx() as conn:
        await conn.execute(sa.delete(t.generation_batches))
    assert await private(image) and not await private(open_image)
    # A much newer file at its path is another image.
    async with async_tx() as conn:
        await conn.execute(
            sa.update(t.images).where(t.images.c._id == image).values(mtime=9e9)
        )
    assert not await private(image)


async def test_manager_starts_with_comfyui_down(temp_db):
    generation_jobs.reset_for_tests()
    fake = FakeComfy()
    fake.up = False
    m = get_generation_manager()
    m.transport = fake.transport()
    m.ws_connect = fake.connect
    await comfy_settings.update_settings({"address": "http://fake"})
    m.start()
    await asyncio.sleep(0.05)
    assert m.status()["configured"] is True and m.status()["connected"] is False
    assert not m._loop_task.done()  # type: ignore[union-attr]
    await m.stop()
    generation_jobs.reset_for_tests()


@pytest.mark.parametrize(
    "states,connected,expected",
    [
        (["done", "running"], True, "running"),
        (["done", "queued"], False, "paused"),
        (["done", "lost"], True, "failed"),
        (["cancelled"], True, "cancelled"),
    ],
)
def test_batch_state(states, connected, expected):
    from moire.services.generate.batches import batch_state

    assert batch_state(states, connected) == expected


async def test_live_loop_never_double_submits_or_loses(client, comfy, seed):
    """The background loop runs while the API queues: no prompt is sent twice,
    none is called lost."""
    m = get_generation_manager()
    m.transport = comfy.transport(latency=0.005)
    m.ws_connect = comfy.connect
    old = m.client
    m.start()
    # The loop's first step rebuilds the client (closing the old one): wait
    # for it, or a request still in flight on the old client fails.
    for _ in range(1000):
        if m.client is not None and m.client is not old:
            break
        await asyncio.sleep(0.001)
    else:
        raise AssertionError("the loop never set up its client")
    await make_ready(client, comfy, seed)
    m.interval = m.idle_interval = 0.001
    sent_before = len(comfy.order)
    posts = await asyncio.gather(
        *(
            client.post("/generate/batches", json={"base": "x", "count": 2})
            for _ in range(5)
        )
    )
    ids = [p.json()["_id"] for p in posts]
    for _ in range(500):
        await asyncio.sleep(0.005)
        if comfy.pending:
            # Off the event loop: the seed helper's sync write would otherwise
            # block the loop's own async transaction until busy_timeout.
            files = comfy.finish(comfy.pending[0])
            await asyncio.to_thread(scanned, seed, files)
        states = [
            (await client.get(f"/generate/batches/{i}")).json()["state"] for i in ids
        ]
        if all(st != "running" for st in states):
            break
    assert states == ["done"] * 5
    # Ten images; a batch queued behind others is sent once to be checked,
    # then taken back (deleted) until its turn.
    assert len(comfy.order) - sent_before - len(comfy.deleted) == 10


async def test_rejection_maps_errors_to_fields(client, comfy, seed):
    await make_ready(client, comfy, seed)
    comfy.reject_next = {
        "error": {"message": "Prompt outputs failed validation"},
        "node_errors": {
            "4": {
                "class_type": "CheckpointLoaderSimple",
                "errors": [
                    {"type": "value_not_in_list", "message": "Value not in list"}
                ],
            },
            "10": {
                "class_type": "LoraLoader",
                "errors": [
                    {"type": "value_not_in_list", "message": "Value not in list"}
                ],
            },
        },
    }
    r = await client.post(
        "/generate/batches",
        json={"base": "x", "loras": [{"name": "gone.safetensors", "strength": 1}]},
    )
    errs = {e["node"]: e for e in r.json()["node_errors"]}
    assert errs["4"]["field"] == "checkpoint"
    assert {k: errs["10"][k] for k in ("field", "lora_name", "added")} == {
        "field": "lora",
        "lora_name": "gone.safetensors",
        "added": True,
    }


async def test_retry_refuses_a_request_that_returned_images(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x"})).json()
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    rid = b["requests"][0]["_id"]
    r = await client.post(f"/generate/batches/{b['_id']}/requests/{rid}/retry", json={})
    assert r.status_code == 400


async def test_retry_failed_requeues_every_failed_request(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x", "count": 3})).json()
    comfy.fail(comfy.order[-1])
    await tick()
    comfy.fail(comfy.order[-1])
    await tick()
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    states = lambda x: [q["state"] for q in x["requests"]]  # noqa: E731
    before = (await client.get(f"/generate/batches/{b['_id']}")).json()
    assert states(before) == ["failed", "failed", "done"]

    r = await client.post(f"/generate/batches/{b['_id']}/retry-failed")
    assert r.status_code == 200
    assert states(r.json()) == ["pending", "pending", "done"]
    assert r.json()["state"] in ("active", "running")

    assert (await client.post("/generate/batches/9999/retry-failed")).status_code == 404


async def test_clear_failed_removes_only_the_failed_requests(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x", "count": 3})).json()
    comfy.fail(comfy.order[-1])
    await tick()
    comfy.fail(comfy.order[-1])
    await tick()
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()

    r = await client.post(f"/generate/batches/{b['_id']}/clear-failed")
    assert r.status_code == 200
    reqs = r.json()["requests"]
    assert [q["state"] for q in reqs] == ["done"]
    assert reqs[0]["outputs"]
    assert (await client.get(f"/generate/batches/{b['_id']}")).json()[
        "requests"
    ] == reqs

    assert (await client.post("/generate/batches/9999/clear-failed")).status_code == 404


async def test_clear_failed_keeps_a_failed_request_with_images(client, comfy, seed):
    """Failed in ComfyUI after its images were saved: shown as images, not
    as a failed cell, so Clear failed leaves it."""
    import sqlalchemy as sa
    from moire.database import db
    from moire.database import schema as t

    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x", "count": 2})).json()
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    comfy.fail(comfy.order[-1])
    await tick()
    made = b["requests"][0]["_id"]
    async with db.async_tx() as conn:
        await conn.execute(
            sa.update(t.generation_requests)
            .where(t.generation_requests.c._id == made)
            .values(state="failed")
        )

    r = (await client.post(f"/generate/batches/{b['_id']}/clear-failed")).json()
    assert [q["_id"] for q in r["requests"]] == [made]
    assert r["requests"][0]["outputs"]
    # Hidden, not deleted.
    async with db.async_conn() as conn:
        state = (
            await conn.execute(
                sa.select(t.generation_requests.c.state).where(
                    t.generation_requests.c._id == b["requests"][1]["_id"]
                )
            )
        ).scalar()
    assert state == "cleared"


async def test_clear_failed_deletes_a_batch_with_nothing_else(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x", "count": 1})).json()
    comfy.fail(comfy.order[-1])
    await tick()

    r = await client.post(f"/generate/batches/{b['_id']}/clear-failed")
    assert r.status_code == 200
    assert r.json() is None
    assert (await client.get(f"/generate/batches/{b['_id']}")).status_code == 404


async def test_cancel_one_request_leaves_the_rest(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x", "count": 3})).json()
    second = b["requests"][1]["_id"]
    r = await client.post(f"/generate/batches/{b['_id']}/requests/{second}/cancel")
    assert [q["state"] for q in r.json()["requests"]] == [
        "queued",
        "cancelled",
        "pending",
    ]
    assert comfy.interrupted == []
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    reqs = (await client.get(f"/generate/batches/{b['_id']}")).json()["requests"]
    assert [q["state"] for q in reqs] == ["done", "cancelled", "queued"]


async def test_a_cancelled_request_is_not_a_done_frame_in_the_queue(
    client, comfy, seed
):
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x", "count": 3})).json()
    second = b["requests"][1]["_id"]
    await client.post(f"/generate/batches/{b['_id']}/requests/{second}/cancel")
    active = (await client.get("/generate/status")).json()["active"]
    states = [f["state"] for f in active[0]["frames"]]
    assert "done" not in states
    assert states.count("cancelled") == b["requests"][1]["images"]


async def test_outputs_ComfyUI_wrote_elsewhere_are_downloaded(
    client, comfy, seed, tmp_path
):
    """A remote ComfyUI: the output folder here starts empty, so each output
    is fetched over /view into it; one already there is left alone."""
    import sqlalchemy as sa
    from moire.database import db
    from moire.database import schema as t

    out = tmp_path / "out"
    out.mkdir()
    with db.sync_tx() as conn:
        conn.execute(
            sa.insert(t.libraries).values(_id=OUT, path=str(out), name="ComfyUI output")
        )
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x"})).json()
    pid = comfy.order[-1]
    (out / "moire").mkdir(exist_ok=True)
    (out / "moire" / f"gen_{pid}_00000_.png").write_bytes(b"local")
    comfy.finish(pid, images=2)
    await tick()
    assert (out / "moire" / f"gen_{pid}_00000_.png").read_bytes() == b"local"
    assert (
        out / "moire" / f"gen_{pid}_00001_.png"
    ).read_bytes() == f"PNG:gen_{pid}_00001_.png".encode()
    assert not [p for p in (out / "moire").iterdir() if p.name.startswith(".")]
    assert b["_id"]


async def test_bad_certificate_path_is_refused(client, comfy):
    r = await client.put("/generate/comfyui", json={"ca_cert": "/nope/cert.pem"})
    assert r.status_code == 400


async def test_download_can_be_turned_off(client, comfy, seed, tmp_path):
    import sqlalchemy as sa
    from moire.database import db
    from moire.database import schema as t

    out = tmp_path / "out"
    out.mkdir()
    with db.sync_tx() as conn:
        conn.execute(
            sa.insert(t.libraries).values(_id=OUT, path=str(out), name="ComfyUI output")
        )
    await client.put("/generate/comfyui", json={"download_outputs": False})
    await make_ready(client, comfy, seed)
    assert not any(out.rglob("*.png"))


async def test_outputs_a_library_already_holds_link_there(
    client, comfy, seed, tmp_path
):
    """A local ComfyUI whose output folder isn't the output library: its
    folder is found from the library holding the first output, the outputs
    link to that library's files and nothing is downloaded."""
    import sqlalchemy as sa
    from moire.database import db
    from moire.database import schema as t

    out, comfy_out = tmp_path / "out", tmp_path / "ComfyUI" / "output"
    out.mkdir()
    (comfy_out / "moire").mkdir(parents=True)
    with db.sync_tx() as conn:
        conn.execute(
            sa.insert(t.libraries),
            [
                {"_id": OUT, "path": str(out), "name": "ComfyUI output"},
                {"_id": "MOIRE", "path": str(comfy_out / "moire"), "name": "moire"},
            ],
        )
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x"})).json()
    pid = comfy.order[-1]
    names = [f"gen_{pid}_{i:05}_.png" for i in range(2)]
    for n in names:
        (comfy_out / "moire" / n).write_bytes(b"PNG:" + n.encode())
    comfy.finish(pid, images=2)
    await tick()
    got = (await client.get(f"/generate/batches/{b['_id']}")).json()
    assert [o["image_id"] for o in got["requests"][0]["outputs"]] == [
        f"MOIRE:{n}" for n in names
    ]
    assert not [n for n in names if (out / "moire" / n).exists()]
    assert (await comfy_settings.get_settings())["output_root"] == str(comfy_out)

    # Another ComfyUI: its folder is found again.
    await client.put("/generate/comfyui", json={"address": "http://other"})
    assert (await comfy_settings.get_settings())["output_root"] == ""


async def test_output_folder_can_be_set_by_hand(client, comfy, tmp_path):
    r = await client.put(
        "/generate/comfyui", json={"output_root": str(tmp_path / "nope")}
    )
    assert r.status_code == 400
    r = await client.put("/generate/comfyui", json={"output_root": str(tmp_path)})
    assert r.json()["output_root"] == str(tmp_path)


def test_held_by_is_the_innermost_library(tmp_path):
    from moire.services.generate.outputs import held_by, root_candidates

    root = tmp_path / "output"
    (root / "Unorganized10").mkdir(parents=True)
    (root / "Unorganized10" / "img_1.png").write_bytes(b"x")
    libs = [
        ("OUTER", str(root)),
        ("U10", str(root / "Unorganized10")),
        ("ELSE", str(tmp_path / "else")),
    ]
    assert held_by(libs, str(root / "Unorganized10" / "img_1.png")) == "U10:img_1.png"
    assert held_by(libs, str(root / "a.png")) == "OUTER:a.png"
    assert held_by(libs[1:], str(root / "a.png")) is None
    assert root_candidates(libs[1:], "Unorganized10", "img_1.png") == [str(root)]
    assert root_candidates(libs, "Unorganized10", "img_1.png") == [str(root)]
    assert root_candidates(libs[1:], "Other", "img_1.png") == []
    # Older than the run: another run's file with the same name.
    import os

    os.utime(root / "Unorganized10" / "img_1.png", (1, 1))
    assert root_candidates(libs[1:], "Unorganized10", "img_1.png", since=100) == []


async def test_an_unwatched_library_doesnt_take_outputs(client, comfy, seed, tmp_path):
    """Nothing would pick the file up there: it downloads as before."""
    import sqlalchemy as sa
    from moire.database import db
    from moire.database import schema as t

    out, comfy_out = tmp_path / "out", tmp_path / "ComfyUI" / "output"
    out.mkdir()
    (comfy_out / "moire").mkdir(parents=True)
    with db.sync_tx() as conn:
        conn.execute(
            sa.insert(t.libraries),
            [
                {
                    "_id": OUT,
                    "path": str(out),
                    "name": "ComfyUI output",
                    "watch_enabled": True,
                },
                {
                    "_id": "MOIRE",
                    "path": str(comfy_out / "moire"),
                    "name": "moire",
                    "watch_enabled": False,
                },
            ],
        )
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x"})).json()
    pid = comfy.order[-1]
    name = f"gen_{pid}_00000_.png"
    (comfy_out / "moire" / name).write_bytes(b"PNG:" + name.encode())
    comfy.finish(pid, images=1)
    await tick()
    got = (await client.get(f"/generate/batches/{b['_id']}")).json()
    assert got["requests"][0]["outputs"][0]["image_id"] == f"{OUT}:moire/{name}"
    assert (out / "moire" / name).exists()


async def test_clip_skip_is_put_in_only_when_asked_for(client, comfy, seed):
    await make_ready(client, comfy, seed)

    async def sent(value):
        r = await client.post(
            "/generate/batches", json={"base": "x", "sampling": {"clip_skip": value}}
        )
        assert r.status_code == 200, r.text
        return r.json(), comfy.prompts[comfy.order[-1]]

    batch, g = await sent(-2)
    assert batch["inputs"]["sampling"] == {"clip_skip": -2}
    (nid,) = [n for n in g if g[n]["class_type"] == "CLIPSetLastLayer"]
    assert g[nid]["inputs"] == {"stop_at_clip_layer": -2, "clip": ["4", 1]}
    assert g["6"]["inputs"]["clip"] == g["7"]["inputs"]["clip"] == [nid, 0]
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    batch, g = await sent(0)
    assert batch["inputs"]["sampling"] == {}
    assert g["6"]["inputs"]["clip"] == ["4", 1]
    bad = await client.post(
        "/generate/batches", json={"base": "x", "sampling": {"clip_skip": 2}}
    )
    assert bad.status_code == 422


async def test_sampling_reaches_the_sampler_and_requeue_keeps_it(client, comfy, seed):
    await make_ready(client, comfy, seed)
    g = (await client.get("/generate/generators/builtin")).json()
    assert g["sampling"] == {
        "sampler": "euler_ancestral",
        "scheduler": "normal",
        "steps": 28,
        "cfg": 6.0,
        "clip_skip": 0,
    }
    # Only what was set changes; the rest stays as the graph has it.
    b = (
        await client.post(
            "/generate/batches",
            json={"base": "x", "sampling": {"sampler": "dpmpp_2m", "steps": 20}},
        )
    ).json()
    ks = comfy.prompts[comfy.order[-1]]["3"]["inputs"]
    assert (ks["sampler_name"], ks["steps"], ks["cfg"], ks["scheduler"]) == (
        "dpmpp_2m",
        20,
        6.0,
        "normal",
    )
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    await client.post(f"/generate/batches/{b['_id']}/requeue")
    ks = comfy.prompts[comfy.order[-1]]["3"]["inputs"]
    assert (ks["sampler_name"], ks["steps"]) == ("dpmpp_2m", 20)
    bad = await client.post(
        "/generate/batches", json={"base": "x", "sampling": {"steps": 0}}
    )
    assert bad.status_code == 422


async def test_images_per_request_for_one_batch(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (
        await client.post(
            "/generate/batches", json={"base": "x", "count": 7, "per_request": 3}
        )
    ).json()
    assert comfy.prompts[comfy.order[-1]]["5"]["inputs"]["batch_size"] == 3
    got = (await client.get(f"/generate/batches/{b['_id']}")).json()
    assert [q["images"] for q in got["requests"]] == [3, 3, 1]
    assert got["inputs"]["per_request"] == 3


def test_only_a_sampling_input_flags_sampling():
    from moire.services.generate import builtin_generator

    gen = {"slots": builtin_generator.slots(), "graph": builtin_generator.graph()}
    errs = [
        {"node": "3", "input": "steps"},
        {"node": "3", "input": "seed"},
    ]
    out = generation_errors.annotate_node_errors(errs, gen, gen["graph"])
    assert [e["field"] for e in out] == ["sampling", None]


async def test_time_comfyui_spent_is_kept(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x"})).json()
    got = (await client.get(f"/generate/batches/{b['_id']}")).json()
    assert got["requests"][0]["ran"] is None
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    got = (await client.get(f"/generate/batches/{b['_id']}")).json()
    assert got["requests"][0]["ran"] == 12.5


def test_run_seconds_needs_both_ends():
    msg = lambda kind, ts: [kind, {"timestamp": ts}]  # noqa: E731
    entry = lambda *m: {"status": {"messages": list(m)}}  # noqa: E731
    run = comfy_history.run_seconds
    assert run(entry(msg("execution_start", 1000), msg("execution_error", 4000))) == 3
    assert run(entry(msg("execution_start", 1000))) is None
    assert run(entry(msg("execution_success", 1000))) is None
    assert run({}) is None


async def test_requeue_replays_a_chosen_batch_size_not_the_setting(client, comfy, seed):
    await make_ready(client, comfy, seed)
    plain = (
        await client.post("/generate/batches", json={"base": "x", "count": 2})
    ).json()
    await comfy_settings.update_settings({"builtin_per_request": 2})
    again = (await client.post(f"/generate/batches/{plain['_id']}/requeue")).json()
    got = (await client.get(f"/generate/batches/{again['_id']}")).json()
    # Queued at the old setting (1), requeued at today's (2).
    assert [q["images"] for q in got["requests"]] == [2]
    assert got["inputs"]["per_request_asked"] is None


async def test_outputs_are_found_when_the_output_library_comes_back(client, tmp_path):
    """A library removed and added again keeps its id (it comes from the
    folder), so its generations, keyed by that id, find their images again
    instead of waiting for a scan that never matches."""
    import sqlalchemy as sa

    from moire.database import schema as t
    from moire.database.db import async_tx
    from moire.services.generate.outputs import output_image_id

    out = tmp_path / "out"
    out.mkdir()
    assert (
        await client.put("/generate/comfyui", json={"output_path": str(out)})
    ).status_code == 200
    lib = (await comfy_settings.get_settings())["output_library_id"]
    async with async_tx() as conn:
        await conn.execute(
            sa.insert(t.generation_batches).values(
                _id=1,
                generator_id="builtin",
                name="b",
                inputs={},
                state="done",
                created_at=0,
            )
        )
        await conn.execute(
            sa.insert(t.generation_requests).values(
                _id=1, batch_id=1, idx=0, state="done"
            )
        )
        await conn.execute(
            sa.insert(t.generation_outputs).values(
                request_id=1,
                idx=0,
                filename="a.png",
                subfolder="",
                image_id=output_image_id(lib, "", "a.png"),
            )
        )

    await client.delete(f"/libraries/{lib}")
    again = (await client.post("/libraries", json={"path": str(out)})).json()
    assert again["_id"] == lib
    # Re-pointing Generate at the folder lands on the same library too.
    await client.put("/generate/comfyui", json={"output_path": str(out)})
    assert (await comfy_settings.get_settings())["output_library_id"] == lib


async def test_estimate_learns_from_runs_and_counts_checkpoint_loads(
    client, comfy, seed
):
    await make_ready(client, comfy, seed)
    body = {
        "base": "x",
        "checkpoint": "a.safetensors",
        "width": 832,
        "height": 1216,
        "count": 3,
    }
    # No history yet: no number.
    first = (await client.post("/generate/estimate", json=body)).json()
    assert first["seconds"] is None and first["ahead"] == 0

    await client.post("/generate/batches", json=body)
    # The first run loads the checkpoint (its loader, node 4, isn't cached).
    for cached, seconds in ((["9"], 30), (["4"], 10), (["4"], 10)):
        pid = comfy.order[-1]
        scanned(seed, comfy.finish(pid, seconds=seconds, cached=cached))
        await tick()

    same = (await client.post("/generate/estimate", json=body)).json()
    assert same == {
        "seconds": 30,
        "load": None,
        "ahead": 0,
        "basis": "exact",
        "samples": 2,
    }
    other = (
        await client.post(
            "/generate/estimate", json={**body, "checkpoint": "b.safetensors"}
        )
    ).json()
    # Scaled from the Generator's other checkpoint, plus one load (30 - 10).
    assert other["basis"] == "generator"
    assert other["seconds"] == pytest.approx(50)
    assert other["load"] == pytest.approx(20)

    # Queued work shows up as time left, and ahead of a new batch.
    b = (await client.post("/generate/batches", json={**body, "count": 2})).json()
    status = (await client.get("/generate/status")).json()
    assert status["eta"] == pytest.approx(20, abs=1)
    assert status["active"][0]["eta"] == pytest.approx(20, abs=1)
    got = (await client.get(f"/generate/batches/{b['_id']}")).json()
    assert [q["expected"] for q in got["requests"]] == [10, 10]
    ahead = (await client.post("/generate/estimate", json=body)).json()["ahead"]
    assert ahead == pytest.approx(20, abs=1)

    await tick()
    items = (await client.get("/background")).json()["items"]
    gen = next(i for i in items if i["kind"] == "generate")
    assert gen["eta_s"] == pytest.approx(20, abs=1)

    # Batch after batch: a second one starts once the first is done.
    c = (await client.post("/generate/batches", json={**body, "count": 2})).json()
    await tick()
    active = {
        a["_id"]: a for a in (await client.get("/generate/status")).json()["active"]
    }
    first, second = active[b["_id"]], active[c["_id"]]
    assert second["eta"] == pytest.approx(20, abs=1)
    assert first["starts_in"] == pytest.approx(0, abs=1)
    assert first["done_in"] == pytest.approx(20, abs=1)
    assert second["starts_in"] == pytest.approx(20, abs=1)
    assert second["done_in"] == pytest.approx(40, abs=1)
    assert first["running"] is False and second["running"] is False
    assert first["over"] == 0 and second["over"] == 0


async def test_a_failed_setup_at_startup_is_retried(temp_db, monkeypatch):
    """The certificate's drive not mounted yet at boot: the connection is set
    up on a later tick, not only when someone presses Test."""
    generation_jobs.reset_for_tests()
    fake = FakeComfy()
    m = get_generation_manager()
    m.transport = fake.transport()
    await comfy_settings.update_settings(
        {"address": "http://fake", "output_library_id": OUT}
    )
    real = generation_jobs.ComfyClient
    calls = {"n": 0}

    def flaky(*a, **kw):
        calls["n"] += 1
        if calls["n"] == 1:
            raise OSError("ca file not found")
        return real(*a, **kw)

    monkeypatch.setattr(generation_jobs, "ComfyClient", flaky)
    await m._set_up()
    assert m.status()["configured"] is False
    assert "Couldn't set up the connection" in m.status()["error"]
    # Not every tick: after the wait.
    await m.tick()
    assert calls["n"] == 1
    m._setup_retry_at = 0.0
    await m.tick()
    assert m.status()["configured"] is True and m.status()["connected"] is True
    await m.stop()
    generation_jobs.reset_for_tests()


def test_slot_value_is_the_graphs_own_value():
    from moire.services.generate.generator_graph import slot_value

    graph = {"86": {"inputs": {"value": "anima.safetensors", "link": ["3", 0]}}}
    assert slot_value(graph, ["86", "value"]) == "anima.safetensors"
    assert slot_value(graph, ["86", "link"]) is None
    assert slot_value(graph, ["9", "value"]) is None
    assert slot_value(graph, None) is None


async def test_running_time_counts_without_the_websocket(client, comfy, seed):
    # The start event never arrives (the websocket is down or reconnecting):
    # the queue poll still marks when the request started.
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "x", "count": 1})).json()
    pid = comfy.order[-1]
    comfy.pending.remove(pid)
    comfy.running.append(pid)
    await tick()
    q = (await client.get(f"/generate/batches/{b['_id']}")).json()["requests"][0]
    assert q["state"] == "running"
    assert q["elapsed"] is not None and q["elapsed"] >= 0


async def test_batches_run_one_after_another(client, comfy, seed):
    await make_ready(client, comfy, seed)
    a = (await client.post("/generate/batches", json={"base": "a", "count": 2})).json()
    b = (await client.post("/generate/batches", json={"base": "b", "count": 2})).json()
    # B's first went to ComfyUI to be checked, then came back to wait for A.
    assert [q["state"] for q in b["requests"]] == ["pending", "pending"]
    assert len(comfy.pending) == 1
    ran = []
    for _ in range(4):
        pid = comfy.pending[0]
        ran.append(comfy.prompts[pid]["6"]["inputs"]["text"])
        scanned(seed, comfy.finish(pid))
        await tick()
    assert ran == ["a", "a", "b", "b"]
    for x in (a, b):
        assert (await client.get(f"/generate/batches/{x['_id']}")).json()[
            "state"
        ] == "done"


async def test_a_test_run_goes_ahead_of_waiting_batches(client, comfy, seed):
    await make_ready(client, comfy, seed)
    await client.post("/generate/batches", json={"base": "a", "count": 2})
    await client.post("/generate/batches", json={"base": "b"})
    r = await client.post("/generate/generators/builtin/test", json={})
    assert r.status_code == 200, r.text
    # The test stays in ComfyUI's queue, behind A's image being made.
    assert len(comfy.pending) == 2
    ran = []
    for _ in range(4):
        pid = comfy.pending[0]
        ran.append(comfy.prompts[pid]["6"]["inputs"]["text"])
        scanned(seed, comfy.finish(pid))
        await tick()
    assert ran[0] == "a" and ran[2:] == ["a", "b"]


async def test_cancelling_a_batch_that_never_ran_deletes_it(client, comfy, seed):
    await make_ready(client, comfy, seed)
    await client.post("/generate/batches", json={"base": "a"})
    b = (await client.post("/generate/batches", json={"base": "b", "count": 2})).json()
    r = await client.post(f"/generate/batches/{b['_id']}/cancel")
    assert r.status_code == 200 and r.json() is None
    assert (await client.get(f"/generate/batches/{b['_id']}")).status_code == 404


async def test_a_retry_on_an_older_batch_waits_for_the_one_being_made(
    client, comfy, seed
):
    await make_ready(client, comfy, seed)
    a = (await client.post("/generate/batches", json={"base": "a"})).json()
    comfy.fail(comfy.order[-1])
    await tick()
    await client.post("/generate/batches", json={"base": "b", "count": 3})
    scanned(seed, comfy.finish(comfy.pending[0]))
    await tick()
    await client.post(
        f"/generate/batches/{a['_id']}/requests/{a['requests'][0]['_id']}/retry",
        json={},
    )
    ran = []
    for _ in range(3):
        pid = comfy.pending[0]
        ran.append(comfy.prompts[pid]["6"]["inputs"]["text"])
        scanned(seed, comfy.finish(pid))
        await tick()
    assert ran == ["b", "b", "a"]


async def test_a_parked_prompt_that_already_ran_is_not_sent_again(client, comfy, seed):
    await make_ready(client, comfy, seed)
    await client.post("/generate/batches", json={"base": "a", "count": 2})
    # ComfyUI makes B's first before the take-back lands: it's in history.
    nxt = f"p{len(comfy.order) + 1}"
    comfy.history[nxt] = {"outputs": {}, "status": {"status_str": "success"}}
    b = (await client.post("/generate/batches", json={"base": "b"})).json()
    assert b["requests"][0]["state"] == "queued"


async def test_cancelling_a_batch_already_sent_keeps_it(client, comfy, seed):
    await make_ready(client, comfy, seed)
    b = (await client.post("/generate/batches", json={"base": "a"})).json()
    r = await client.post(f"/generate/batches/{b['_id']}/cancel")
    # In ComfyUI's hands, so it may be running already: kept, cancelled.
    assert r.json()["requests"][0]["state"] == "cancelled"


async def test_cancelling_a_batch_that_isnt_there_is_404(client, comfy, seed):
    r = await client.post("/generate/batches/999/cancel")
    assert r.status_code == 404


def test_a_cancelled_request_keeps_the_images_it_made():
    from types import SimpleNamespace

    from moire.services.generate.batches import _frames

    q = SimpleNamespace(state="cancelled", images=4)
    frames = _frames(q, [{"thumb_url": "/a"}, {"thumb_url": "/b"}])
    assert [f["state"] for f in frames] == ["done", "done", "cancelled", "cancelled"]
    assert [f["thumb"] for f in frames[:2]] == ["/a", "/b"]


async def test_rejected_comfyui_patch_registers_no_output_library(client, tmp_path):
    out = tmp_path / "out"
    out.mkdir()
    r = await client.put(
        "/generate/comfyui",
        json={"output_path": str(out), "ca_cert": str(tmp_path / "missing.pem")},
    )
    assert r.status_code == 400
    assert (await client.get("/libraries")).json() == []
    assert not (await comfy_settings.get_settings()).get("output_library_id")


async def test_unbuildable_request_fails_as_invalid_not_rejected(
    client, comfy, seed, monkeypatch
):
    # A request whose graph can't be built never reached ComfyUI: its error
    # says so instead of passing for a ComfyUI rejection.
    await make_ready(client, comfy, seed)
    await comfy_settings.update_settings({"builtin_per_request": 1})
    b = (await client.post("/generate/batches", json={"base": "x", "count": 2})).json()

    async def gone(_id):
        return None

    monkeypatch.setattr(generation_jobs, "load_generator", gone)
    scanned(seed, comfy.finish(comfy.order[-1]))
    await tick()
    await tick()
    reqs = (await client.get(f"/generate/batches/{b['_id']}")).json()["requests"]
    assert reqs[1]["state"] == "failed"
    assert reqs[1]["error"]["type"] == "invalid"
    assert reqs[1]["error"]["message"] == "Its workflow was deleted"


async def test_reading_a_generator_never_flips_ready(client, comfy, seed):
    # The gate settles on the manager's tick (or when queueing), not on GET.
    await client.post("/generate/generators/builtin/test", json={})
    paths = comfy.finish(comfy.order[-1], images=1)
    await tick()
    view = (await client.get("/generate/generators/builtin")).json()
    assert view["ready"] is False and view["test"]["image_id"] is None

    # The scan brings the image in: a GET reports it ready but writes nothing.
    await asyncio.to_thread(scanned, seed, paths)
    view = (await client.get("/generate/generators/builtin")).json()
    assert view["ready"] is True and view["test"]["image_id"]
    assert (await load_generator("builtin"))["ready"] is False
    await tick()
    assert (await load_generator("builtin"))["ready"] is True


async def test_a_save_while_settling_keeps_the_generator_unready(
    client, comfy, seed, monkeypatch
):
    # settle_tests reads which tests arrived, then writes: a save landing in
    # between (it clears the test) must not be marked ready.
    import sqlalchemy as sa
    from contextlib import asynccontextmanager

    from moire.database import schema as t

    await client.post("/generate/generators/builtin/test", json={})
    paths = comfy.finish(comfy.order[-1], images=1)
    await asyncio.to_thread(scanned, seed, paths)
    real_tx = generator_test.async_tx

    @asynccontextmanager
    async def saved_first():
        async with real_tx() as conn:
            await conn.execute(
                sa.update(t.generators)
                .where(t.generators.c._id == "builtin")
                .values(test=None)
            )
            yield conn

    monkeypatch.setattr(generator_test, "async_tx", saved_first)
    await tick()
    assert (await load_generator("builtin"))["ready"] is False


@pytest.mark.parametrize("conversation", [True, False])
async def test_who_listens_hears_of_what_a_request_made(
    client, comfy, seed, conversation
):
    from moire.services.generate import finished

    await make_ready(client, comfy, seed)
    heard = []

    async def listener(done):
        heard.append(done)
        raise RuntimeError("never holds up Generate")

    finished.listen(listener)
    try:
        r = await client.post(
            "/generate/batches",
            json={
                "positive": [{"kind": "text", "role": "prompt", "text": "garden"}],
                "negative": [],
                "composer": {"conversation": conversation},
                "count": 2,
            },
        )
        assert r.status_code == 200, r.text
        scanned(seed, comfy.finish(comfy.order[-1], images=1))
        await tick()
    finally:
        finished.listen(None)
    (done,) = heard
    assert len(done.images) == 1 and done.images[0].startswith(f"{OUT}:")
    assert (done.conversation, done.count, done.private) == (conversation, 2, False)
