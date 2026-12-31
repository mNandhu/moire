"""GET /images/compare: what each image was made with, side by side."""

from __future__ import annotations

import pytest
import sqlalchemy as sa

from moire.database import db
from moire.database import schema as t
from moire.services.tags import sensitivity as tag_sensitivity, sensitivity_filter

LISTED = "level_two_tag"


@pytest.fixture(autouse=True)
def shipped_levels():
    tag_sensitivity.ship_for_tests({LISTED: 2})


GEN = {
    "source": "comfyui",
    "prompt": f"1girl, (red dress:1.2), 1girl, <lora:x:1>, {LISTED}",
    "negative": "lowres",
    "model": "sdxl/base_model.safetensors",
    "sampler": "euler",
    "steps": 28,
    "cfg": 5.0,
    "seed": 7,
    "loras": [{"name": "styles/Flat.safetensors", "strength": 0.7}, {"name": "flat"}],
}


async def _compare(client, *ids):
    res = await client.get("/images/compare", params=[("image", i) for i in ids])
    assert res.status_code == 200
    return res.json()


async def test_reads_each_image_from_its_own_file(client, seed):
    seed("L1:a.png", gen=GEN, width=832, height=1216)
    seed("L1:plain.png", width=10, height=20)
    a, plain, gone = await _compare(client, "L1:a.png", "L1:plain.png", "L1:gone.png")
    assert gone is None
    assert [(x["text"], x["weight"]) for x in a["prompt"]] == [
        ("1girl", 1),
        ("red_dress", 1.2),
        (LISTED, 1),
    ]
    assert not any(x["hidden"] for x in a["prompt"])
    assert a["checkpoint"] == "base_model"
    # One file, whichever way its name is written.
    assert a["loras"] == [{"name": "Flat", "strength": 0.7}]
    assert (a["sampler"], a["steps"], a["cfg"], a["seed"]) == ("euler", 28, 5, 7)
    # The file doesn't say: unknown, not a default.
    assert a["scheduler"] is None and a["place"] is None
    assert plain["recorded"] is False
    assert plain["prompt"] is None and plain["loras"] is None
    assert (plain["width"], plain["height"]) == (10, 20)


async def test_the_batch_fills_in_what_the_file_leaves_out(client, seed):
    seed("OUT:c.png", gen=GEN)
    seed("OUT:bare.png")
    inputs = {
        "checkpoint": "other.safetensors",
        "sampling": {"scheduler": "karras", "steps": 40},
        "loras": [{"name": "ink.safetensors", "strength": 0.5}],
        "positive_text": "smile, hat",
        "negative_text": "blurry",
    }
    with db.sync_tx() as conn:
        bid = conn.execute(
            sa.insert(t.generation_batches).values(
                name="Batch 1", generator_id="builtin", inputs=inputs, state="done"
            )
        ).inserted_primary_key[0]
        rid = conn.execute(
            sa.insert(t.generation_requests).values(
                batch_id=bid, idx=0, seed=9, images=2, state="done"
            )
        ).inserted_primary_key[0]
        for idx, image in enumerate(("OUT:c.png", "OUT:bare.png")):
            conn.execute(
                sa.insert(t.generation_outputs).values(
                    request_id=rid, idx=idx, filename=image[4:], image_id=image
                )
            )
    c, bare = await _compare(client, "OUT:c.png", "OUT:bare.png")
    # The file's own word first, as the viewer shows it.
    assert (c["steps"], c["seed"], c["checkpoint"]) == (28, 7, "base_model")
    assert (c["scheduler"], c["place"]) == ("karras", 1)
    assert c["workflow"]["name"]
    assert (bare["steps"], bare["seed"], bare["checkpoint"]) == (40, 9, "other")
    assert bare["place"] == 2
    assert [x["text"] for x in bare["prompt"]] == ["smile", "hat"]
    assert bare["loras"] == [{"name": "ink", "strength": 0.5}]


async def test_a_word_the_filter_hides_is_marked(client, seed):
    seed("L1:a.png", gen=GEN, tags=("1girl",), rating="general", rating_manual=True)
    await sensitivity_filter.set_max_level("general")
    (a,) = await _compare(client, "L1:a.png")
    assert [x["text"] for x in a["prompt"] if x["hidden"]] == [LISTED]


async def test_at_most_eight(client):
    res = await client.get(
        "/images/compare", params=[("image", f"L1:{i}.png") for i in range(9)]
    )
    assert res.status_code == 422
