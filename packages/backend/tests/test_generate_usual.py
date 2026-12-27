"""The prefix and negative a checkpoint is usually given (services/generate/usual.py)."""

import pytest
import sqlalchemy as sa

from moire.database import db, schema as t
from moire.services.generate import usual

PRESETS = {"p1": ("positive", "best quality"), "n1": ("negative", "blurry, lowres")}


def test_a_preset_used_twice_is_the_habit():
    composers = [
        {
            "prefix": {"id": "p1", "text": "old words"},
            "negativePreset": {"id": "n1"},
            "negative": "text",
        },
        {"prefix": {"id": "p1"}, "negativePreset": {"id": "n1"}, "negative": "text"},
        {"prefix": None, "negativePreset": None, "negative": ""},
    ]
    got = usual.pick(composers, [], PRESETS)
    # The preset's words as saved now, not as the batch kept them.
    assert got["prefix"] == {"id": "p1", "text": "best quality"}
    assert got["negative"] == {
        "preset": {"id": "n1", "text": "blurry, lowres"},
        "text": "text",
    }


def test_no_habit_from_once_a_tie_or_a_deleted_preset():
    once = [{"prefix": {"id": "p1"}}]
    assert usual.pick(once, [], PRESETS) == {"prefix": None, "negative": None}
    tie = [{"negative": "a"}, {"negative": "a"}, {"negative": "b"}, {"negative": "b"}]
    assert usual.pick(tie, [], PRESETS)["negative"] is None
    gone = [{"prefix": {"id": "deleted"}}] * 3
    assert usual.pick(gone, [], PRESETS)["prefix"] is None


def test_the_library_negative_when_no_batch_says():
    assert usual.pick([], ["grainy", "grainy"], PRESETS)["negative"] is None
    got = usual.pick([], ["grainy ", "grainy", "grainy", "other"], PRESETS)
    assert got["negative"] == {"preset": None, "text": "grainy"}
    # A saved preset's own words: that preset.
    got = usual.pick([], ["blurry, lowres"] * 3, PRESETS)
    assert got["negative"] == {
        "preset": {"id": "n1", "text": "blurry, lowres"},
        "text": "",
    }


@pytest.mark.asyncio
async def test_the_route_reads_this_checkpoints_batches_and_images(client, seed):
    with db.sync_tx() as conn:
        conn.execute(
            sa.insert(t.prompt_presets),
            [
                {
                    "_id": "n1",
                    "name": "Neg",
                    "kind": "negative",
                    "text": "blurry, lowres",
                },
            ],
        )
        rows = [
            {
                "name": f"b{i}",
                "generator_id": "g",
                "state": "done",
                "created_at": i,
                "inputs": {
                    "checkpoint": ck,
                    "composer": {"negativePreset": {"id": "n1"}, "negative": ""},
                },
            }
            for i, ck in enumerate(
                ["dir/one.safetensors", "dir/one.safetensors", "two.safetensors"]
            )
        ]
        conn.execute(sa.insert(t.generation_batches), rows)
    got = (
        await client.get("/generate/usual", params={"checkpoint": "one.safetensors"})
    ).json()
    assert got["negative"]["preset"]["id"] == "n1"
    got = (
        await client.get("/generate/usual", params={"checkpoint": "two.safetensors"})
    ).json()
    assert got == {"prefix": None, "negative": None}
    for i in range(3):
        seed(
            f"L1:{i}.png",
            gen={"model": "Three.safetensors", "negative": "grainy"},
        )
    got = (
        await client.get(
            "/generate/usual", params={"checkpoint": "models/three.safetensors"}
        )
    ).json()
    assert got["negative"] == {"preset": None, "text": "grainy"}


async def test_a_runs_batches_and_images_say_nothing_of_what_is_usual(client, seed):
    composer = {"negativePreset": None, "negative": "grainy"}
    with db.sync_tx() as conn:
        for i in range(3):
            conn.execute(
                sa.insert(t.generation_batches).values(
                    name=f"b{i}",
                    generator_id="g",
                    state="done",
                    created_at=i,
                    inputs={
                        "checkpoint": "one.safetensors",
                        "composer": composer,
                        "run": {"id": "run-00001", "step": i},
                    },
                )
            )
    for i in range(3):
        seed(f"L1:{i}.png", gen={"model": "one.safetensors", "negative": "grainy"})
        with db.sync_tx() as conn:
            conn.execute(sa.insert(t.run_images).values(image_id=f"L1:{i}.png"))
    got = await client.get("/generate/usual", params={"checkpoint": "one"})
    assert got.json() == {"prefix": None, "negative": None}


async def test_a_version_is_part_of_a_checkpoints_name(client, seed):
    # A file's metadata names it without an extension.
    for i in range(3):
        seed(f"L1:{i}.png", gen={"model": "rain_v1.5", "negative": "grainy"})

    async def negative(checkpoint):
        got = await client.get("/generate/usual", params={"checkpoint": checkpoint})
        return got.json()["negative"]

    assert (await negative("a/rain_v1.5.safetensors"))["text"] == "grainy"
    assert await negative("a/rain_v1.0.safetensors") is None
    assert await negative("a/rain_v1.safetensors") is None


async def test_hidden_and_private_images_offer_no_negative(client, seed):
    gen = {"model": "rain", "negative": "grainy"}
    seed("L1:a.png", gen=gen)
    seed("L1:b.png", gen=gen)
    seed("L1:c.png", gen=gen)

    async def negative():
        got = await client.get("/generate/usual", params={"checkpoint": "rain"})
        return got.json()["negative"]

    assert (await negative())["text"] == "grainy"
    with db.sync_tx() as conn:
        conn.execute(sa.insert(t.private_images).values(image_id="L1:a.png", at=9e12))
    assert await negative() is None
    with db.sync_tx() as conn:
        conn.execute(sa.delete(t.private_images))
        conn.execute(
            sa.update(t.images)
            .where(t.images.c._id == "L1:a.png")
            .values(quarantined=True)
        )
    assert await negative() is None


async def test_a_private_batch_says_nothing_elsewhere(client):
    with db.sync_tx() as conn:
        for i in range(3):
            conn.execute(
                sa.insert(t.generation_batches).values(
                    name=f"b{i}",
                    generator_id="g",
                    state="done",
                    created_at=i,
                    inputs={
                        "checkpoint": "rain",
                        "private": True,
                        "composer": {"negative": "grainy"},
                    },
                )
            )
    got = await client.get("/generate/usual", params={"checkpoint": "rain"})
    assert got.json()["negative"] is None
