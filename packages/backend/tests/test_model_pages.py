"""A checkpoint's or LoRA's page: what it is used for, and with what."""

import sqlalchemy as sa

from moire.database import schema as t
from moire.database.db import async_tx, sync_tx
from moire.services.generate import model_pages
from tests.test_feed_integration import _gen_batch


async def _page(client, kind, name):
    r = await client.get(f"/generate/comfyui/models/{kind}", params={"name": name})
    assert r.status_code == 200, r.text
    return r.json()


async def _loras(*rows: tuple[str, str, float]):
    async with async_tx() as conn:
        await conn.execute(
            sa.insert(t.image_loras),
            [{"image_id": i, "name": n, "strength": s} for i, n, s in rows],
        )


def test_distinctive_tags_are_the_common_and_telling():
    here = {"snow": 6, "smile": 8, "fox_mask": 3, "hat": 2}
    everywhere = {"snow": 10, "smile": 85, "fox_mask": 3, "hat": 2}
    got = model_pages.distinctive(here, 10, everywhere, 110)
    # A smile is as common everywhere; two prompts in a hat say nothing.
    assert [x["tag"] for x in got] == ["snow", "fox_mask"]
    assert got[0] == {"tag": "snow", "prompts": 6, "share": 0.6, "rest": 0.04}
    # Too little on either side to tell.
    assert model_pages.distinctive(here, 7, everywhere, 110) == []
    assert model_pages.distinctive(here, 10, everywhere, 12) == []


async def test_a_batch_of_one_prompt_counts_once(client, seed):
    for i in range(10):
        seed(f"L1:s{i}.png", tags=("snow",), gen={"model": "x/Hazel.safetensors"})
    for i in range(20):
        gen = {"model": "hazel", "group_id": "one"}
        seed(f"L1:b{i}.png", tags=("rain",), gen=gen)
        seed(f"L1:o{i}.png", tags=("smile",), gen={"model": "fox"})
    got = await _page(client, "checkpoint", "hazel")
    assert (got["images"], got["prompts"]) == (30, 11)
    assert [x["tag"] for x in got["tags"]] == ["snow"]
    # The spelling most images have is the one the gallery filters by.
    assert got["name"] == "hazel"


async def test_the_gallery_filters_by_every_spelling_of_a_checkpoint(client, seed):
    for i, model in enumerate(["hazel", "x/Hazel.safetensors", "hazel", "fox"]):
        seed(f"L1:{i}.png", gen={"model": model}, mtime=i)
    for name in ("hazel", "x/Hazel.safetensors"):
        for path in ("/images", "/images/groups"):
            rows = (await client.get(path, params={"model": name})).json()
            assert len(rows) == 3, (name, path)
    assert (await client.get("/images/models")).json() == [
        {"model": "hazel", "count": 3},
        {"model": "fox", "count": 1},
    ]


async def test_quarantined_images_are_left_out(client, seed):
    seed("L1:a.png", gen={"model": "hazel"}, score=4, mtime=1)
    seed("L1:b.png", gen={"model": "hazel"}, score=5, mtime=9, quarantined=True)
    got = await _page(client, "checkpoint", "hazel")
    assert (got["images"], got["last"], got["scored"]["count"]) == (1, 1, 1)


async def test_a_model_with_no_images_has_a_page(client):
    got = await _page(client, "lora", "rain.safetensors")
    assert (got["key"], got["name"], got["images"]) == ("rain", None, 0)
    assert got["tags"] == got["checkpoints"] == [] and got["strength"] is None
    r = await client.get("/generate/comfyui/models/vae", params={"name": "x"})
    assert r.status_code == 422


async def test_a_lora_says_which_checkpoints_and_strengths(client, seed):
    for i, model in enumerate(["hazel", "x/Hazel.safetensors", "fox"]):
        seed(f"L1:{i}.png", gen={"model": model}, score=3)
    await _loras(
        ("L1:0.png", "rain", 0.8),
        ("L1:1.png", "rain", 0.8),
        ("L1:2.png", "rain", 0.5),
        ("L1:2.png", "ink", 1.0),
    )
    got = await _page(client, "lora", "style/rain.safetensors")
    assert [(c["key"], c["count"]) for c in got["checkpoints"]] == [
        ("hazel", 2),
        ("fox", 1),
    ]
    assert got["strength"]["usual"] == 0.8
    values = got["strength"]["values"]
    assert [(v["value"], v["count"], v["scored"]["count"]) for v in values] == [
        (0.5, 1, 1),
        (0.8, 2, 2),
    ]
    assert [x["name"] for x in got["loras"]] == ["ink"]


async def test_a_strength_is_averaged_over_every_spelling_of_a_checkpoint(client, seed):
    for i, model in enumerate(["hazel", "hazel", "x/Hazel.safetensors"]):
        seed(f"L1:{i}.png", gen={"model": model})
    await _loras(
        ("L1:0.png", "rain", 0.5), ("L1:1.png", "rain", 0.5), ("L1:2.png", "rain", 1.1)
    )
    got = await _page(client, "lora", "rain")
    assert [(c["count"], c["strength"]) for c in got["checkpoints"]] == [(3, 0.7)]


async def test_settings_used_most_leave_out_what_a_run_tried(client, seed):
    def made(i, steps):
        gen = {"model": "hazel", "sampler": "euler", "steps": steps, "cfg": 5}
        seed(f"L1:{i}.png", gen=gen, mtime=1)

    for i in range(4):
        made(i, 28)
    assert (await _page(client, "checkpoint", "hazel"))["settings"] is None
    made(4, 20)
    for i in range(5, 15):
        made(i, 40)
    async with async_tx() as conn:
        await conn.execute(
            sa.insert(t.run_images),
            [{"image_id": f"L1:{i}.png", "at": 1.0} for i in range(5, 15)],
        )
    model_pages.tag_index.invalidate()
    got = (await _page(client, "checkpoint", "hazel"))["settings"]
    assert got["of"] == 5
    assert [(x["steps"], x["count"]) for x in got["rows"]] == [(28, 4), (20, 1)]


async def test_the_latest_calibration_of_each_setting(client):
    row = {
        "run_id": "r",
        "checkpoint": "hazel",
        "workflow": "builtin",
        "graph": "g",
        "conditions": {},
        "tried": [],
    }
    async with async_tx() as conn:
        await conn.execute(
            sa.insert(t.calibration_findings),
            [
                {
                    **row,
                    "_id": "1",
                    "setting": "cfg",
                    "pick": {"value": 5},
                    "created_at": 1,
                },
                {
                    **row,
                    "_id": "2",
                    "setting": "cfg",
                    "pick": {"value": 6},
                    "created_at": 2,
                },
            ],
        )
    got = (await _page(client, "checkpoint", "hazel"))["findings"]
    assert [(f["setting"], f["value"]) for f in got] == [("cfg", 6)]


async def test_an_embedding_says_which_prompt_it_is_in(client, seed):
    for i, model in enumerate(["hazel", "hazel", "fox"]):
        seed(f"L1:{i}.png", gen={"model": model})
    rows = [("0", "neat", True), ("1", "neat", True), ("2", "neat", False)]
    rows += [("0", "crisp", False)]
    async with async_tx() as conn:
        await conn.execute(
            sa.insert(t.image_embeddings),
            [{"image_id": f"L1:{i}.png", "name": n, "negative": g} for i, n, g in rows],
        )
    got = await _page(client, "embedding", "neat.safetensors")
    assert got["images"] == 3 and got["sides"] == {"positive": 1, "negative": 2}
    assert [(c["key"], c["count"], c["strength"]) for c in got["checkpoints"]] == [
        ("hazel", 2, None),
        ("fox", 1, None),
    ]
    assert [e["name"] for e in got["embeddings"]] == ["crisp"]


async def test_a_workflow_of_generate_has_the_images_it_made(client, seed):
    for i in range(3):
        seed(f"L1:{i}.png", gen={"model": "hazel"})
    with sync_tx() as conn:
        _gen_batch(conn, ["L1:0.png", "L1:1.png"], generator="one")
        # Returned again by another workflow: the newest's.
        _gen_batch(conn, ["L1:1.png"], generator="two")
    got = await _page(client, "workflow", "one")
    assert (got["images"], got["name"], got["sides"]) == (1, None, None)
    assert [c["key"] for c in got["checkpoints"]] == ["hazel"]
    assert (await _page(client, "workflow", "two"))["images"] == 1
    # As its tile and the gallery count them.
    covers = (await client.get("/generate/comfyui/covers")).json()["workflows"]
    assert {k: v["images"] for k, v in covers.items()} == {"one": 1, "two": 1}


async def test_a_workflow_found_in_the_images_has_all_its_versions(client, seed):
    for i, (sig, family) in enumerate([("a", "w"), ("a", "w"), ("b", "w"), ("c", "x")]):
        seed(f"L1:{i}.png", gen={"model": "hazel", "workflow_sig": sig})
        async with async_tx() as conn:
            await conn.execute(
                sa.insert(t.image_gen_raw).values(
                    _id=f"L1:{i}.png", library_id="L1", raw={"workflow": {"id": family}}
                )
            )
    assert (await _page(client, "family", "w"))["images"] == 3
    assert (await _page(client, "family", "gone"))["images"] == 0
