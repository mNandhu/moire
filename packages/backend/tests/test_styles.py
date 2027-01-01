"""Styles: what is kept of one, the images made in it, and which of an
image's prompt words are its style's."""

from __future__ import annotations

import pytest
import sqlalchemy as sa

from moire.database import db, schema as t
from moire.services.generate import model_renames, styles
from moire.services.tags import sensitivity_filter

INK = [
    {"name": "s/ink.safetensors", "strength": 0.3},
    {"name": "fine.safetensors", "strength": 0.5},
]
BODY = {"name": " Ink ", "checkpoint": "one.safetensors", "loras": INK}


def _image(seed, image_id, prompt, terms, loras=(("fine", 0.5), ("ink", 0.3)), **kw):
    seed(
        image_id,
        gen={
            "model": "One.safetensors",
            "prompt": prompt,
            "prompt_terms": terms,
            "prompt_weights": {"soft_light": 1.2},
            "source": "a1111",
            "steps": 30,
            "clip_skip": -2,
            "loras": [{"name": n, "strength": s} for n, s in loras],
        },
        **kw,
    )
    with db.sync_tx() as conn:
        for n, s in loras:
            conn.execute(
                sa.insert(t.image_loras).values(image_id=image_id, name=n, strength=s)
            )


def test_clean_checks_each_part():
    got = styles.clean({**BODY, "sampling": {"steps": 30.0, "cfg": 5}}, new=True)
    assert got["name"] == "Ink"
    assert got["sampling"] == {"steps": 30, "cfg": 5.0}
    # What is left alone is kept apart from what is empty.
    assert styles.clean({"negative": None, "sampling": None}, new=False) == {
        "negative": None,
        "sampling": None,
    }
    assert styles.clean({"negative": ""}, new=False) == {"negative": ""}
    for bad in (
        {"name": ""},
        {"checkpoint": " "},
        {"loras": [{"name": "a"}]},
        {"loras": [{"name": "a", "strength": True}]},
        {"sampling": {"steps": "many"}},
        {"words": "x" * 9000},
    ):
        with pytest.raises(styles.PresetError):
            styles.clean(bad, new=False)


def test_terms_of_reads_words_as_prompts_keep_them():
    assert styles.terms_of(
        r"(Soft Light:1.1), (embedding:glow:0.8), fern \(plant\), , best quality"
    ) == {
        "soft_light",
        "fern_(plant)",
        "best_quality",
    }


async def test_a_style_knows_its_images_and_cover(client, seed):
    _image(seed, "L1:a.png", "a", ["a"], score=3)
    _image(seed, "L1:b.png", "b", ["b"], score=5)
    # Other strengths, or one LoRA more, is another style.
    _image(seed, "L1:c.png", "c", ["c"], loras=(("fine", 0.5), ("ink", 0.8)))
    _image(
        seed, "L1:d.png", "d", ["d"], loras=(("fine", 0.5), ("ink", 0.3), ("x", 1.0))
    )
    made = (await client.post("/generate/styles", json=BODY)).json()
    assert (made["images"], made["cover"]) == (2, "L1:b.png")
    assert made["negative"] is None and made["sampling"] is None
    # The image it was saved from leads, as long as it is there to see.
    url = f"/generate/styles/{made['_id']}"
    assert (await client.put(url, json={"cover": "L1:a.png"})).json()[
        "cover"
    ] == "L1:a.png"
    with db.sync_tx() as conn:
        conn.execute(
            sa.update(t.images)
            .where(t.images.c._id == "L1:a.png")
            .values(quarantined=True)
        )
    (row,) = (await client.get("/generate/styles")).json()
    assert (row["images"], row["cover"]) == (1, "L1:b.png")
    assert row["thumb_url"]
    assert (await client.delete(url)).status_code == 200
    assert (await client.delete(url)).status_code == 404
    # Back under its id, with the cover it was saved with.
    back = (await client.post(f"{url}/restore")).json()
    assert (back["_id"], back["cover"]) == (made["_id"], "L1:b.png")
    assert (await client.post(f"{url}/restore")).status_code == 404
    bad = await client.post("/generate/styles", json={"name": "x"})
    assert bad.status_code == 400


async def test_one_without_loras_goes_by_its_words(client, seed):
    _image(seed, "L1:a.png", "a", ["soft_light", "grain", "1girl"], loras=())
    _image(seed, "L1:b.png", "b", ["1girl"], loras=())
    body = {"name": "Plain", "checkpoint": "one", "words": "(soft light, grain:1.1)"}
    assert (await client.post("/generate/styles", json=body)).json()["images"] == 1


async def test_an_images_style_words(client, seed):
    with db.sync_tx() as conn:
        conn.execute(
            sa.insert(t.civitai_links).values(
                kind="lora",
                key="ink",
                by="user",
                checked_at=0,
                words=["inkk style, drips"],
            )
        )
    both = ["soft_light", "looking_at_viewer", "zorblat"]
    words = (
        "masterpiece, inkk_style, soft light, looking at viewer, zorblat, rating_safe, "
    )
    scene = ["blue_dress", "sunset_pier", "red_hat"]
    for i, one in enumerate(scene):
        terms = [*both, one, "masterpiece", "inkk_style", "rating_safe"]
        # Two of a batch are one prompt.
        for n in range(2):
            _image(seed, f"L1:{i}{n}.png", words + one.replace("_", " "), terms)
    got = await client.get("/generate/style-words", params={"image_id": "L1:00.png"})
    doc = got.json()
    assert doc["prompts"] == 3 and doc["sampling"] == {"steps": 30, "clip_skip": -2}
    # In the order written, without the rating.
    assert [w["term"] for w in doc["words"]] == [
        "masterpiece",
        "inkk_style",
        *both,
        "blue_dress",
    ]
    by = {w["term"]: w for w in doc["words"]}
    assert by["masterpiece"]["style"] and by["inkk_style"]["style"]
    assert by["soft_light"] == {
        "term": "soft_light",
        "weight": 1.2,
        "style": True,
        "seen": 3,
    }
    # In every prompt, but about the subject.
    assert not by["looking_at_viewer"]["style"]
    assert not by["blue_dress"]["style"] and by["blue_dress"]["seen"] == 1
    missing = await client.get("/generate/style-words", params={"image_id": "L1:no"})
    assert missing.status_code == 404


async def test_words_the_filter_hides_are_left_out(client, seed, monkeypatch):
    _image(seed, "L1:a.png", "soft light, mist", ["soft_light", "mist"])
    monkeypatch.setattr(sensitivity_filter, "text_allowed", lambda x: x != "mist")
    got = await client.get("/generate/style-words", params={"image_id": "L1:a.png"})
    assert [w["term"] for w in got.json()["words"]] == ["soft_light"]


async def test_a_renamed_file_keeps_its_styles(client, seed):
    body = {**BODY, "words": "embedding:glow, one", "negative": "embedding:glow"}
    await client.post("/generate/styles", json=body)
    await model_renames.moved("checkpoint", "one.safetensors", "two.safetensors")
    await model_renames.moved("lora", "s/ink.safetensors", "s/pen.safetensors")
    await model_renames.moved("embedding", "glow.pt", "shine.pt")
    (row,) = (await client.get("/generate/styles")).json()
    assert row["checkpoint"] == "two.safetensors"
    assert [x["name"] for x in row["loras"]] == ["s/pen.safetensors", INK[1]["name"]]
    assert (row["words"], row["negative"]) == (
        "embedding:shine, one",
        "embedding:shine",
    )


async def test_its_hidden_words_are_marked(client, monkeypatch):
    monkeypatch.setattr(sensitivity_filter, "_max", 0)
    monkeypatch.setattr(sensitivity_filter, "_blur", True)
    monkeypatch.setattr(sensitivity_filter, "allowed", lambda x: x != "mist")
    body = {**BODY, "words": "soft light, mist", "negative": "mist"}
    made = (await client.post("/generate/styles", json=body)).json()
    assert made["hidden_spans"] == {"words": [[12, 16]], "negative": [[0, 4]]}


async def test_more_images_than_a_query_can_name(client, seed, monkeypatch):
    monkeypatch.setattr(styles, "_split", lambda ids: ([i] for i in ids))
    for x in "abc":
        _image(seed, f"L1:{x}.png", x, ["soft_light", x], loras=())
    body = {"name": "Plain", "checkpoint": "one", "words": "soft light"}
    assert (await client.post("/generate/styles", json=body)).json()["images"] == 3
