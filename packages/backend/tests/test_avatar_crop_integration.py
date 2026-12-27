"""The avatar crop editor's storage: a character's focus carries its size,
a pin sets (or clears) the framing with the new image, and one image's face
and shape say where the editor starts."""

from __future__ import annotations

import pytest

NAME = "ana_(series_a)"


@pytest.fixture
def character(monkeypatch):
    from moire.services.ai import face_detect
    from moire.services.tags import categories as tag_categories

    async def vocab():
        return tag_categories.vocab({NAME}, set())

    async def not_ready():
        return False

    monkeypatch.setattr(tag_categories, "load", vocab)
    monkeypatch.setattr(face_detect.model, "ready", not_ready)


async def _page(client):
    return (await client.get("/tags/character", params={"tag": NAME})).json()


async def _pin(client, image_id, **body):
    return await client.post(
        f"/tags/thumbnail/{NAME}", json={"image_id": image_id, **body}
    )


async def test_the_focus_carries_its_size(client, seed, character):
    seed("L1:a", tags=(NAME,), width=200, height=100)
    res = await client.patch(
        "/tags/character",
        params={"tag": NAME},
        json={"focus_x": 0.4, "focus_y": 0.3, "focus_size": 0.5},
    )
    assert res.status_code == 200, res.text
    assert (await _page(client))["focus"] == [0.4, 0.3, 0.5]
    bad = await client.patch(
        "/tags/character", params={"tag": NAME}, json={"focus_size": 0}
    )
    assert bad.status_code == 422


async def test_a_pin_sets_or_clears_the_framing(client, seed, character):
    seed("L1:a", tags=(NAME,), width=100, height=100)
    seed("L1:b", tags=(NAME,), width=100, height=100)
    res = await _pin(client, "L1:a", focus=[0.2, 0.3, 0.4])
    assert res.status_code == 200, res.text
    page = await _page(client)
    assert page["thumb_image_id"] == "L1:a" and page["focus"] == [0.2, 0.3, 0.4]

    # A new avatar image without a framing: the old one belonged to L1:a.
    assert (await _pin(client, "L1:b")).status_code == 200
    page = await _page(client)
    assert page["thumb_image_id"] == "L1:b" and page["focus"] is None

    # A bad framing leaves the pin where it was.
    assert (await _pin(client, "L1:a", focus=[0.2, 0.3, 2])).status_code == 422
    assert (await _pin(client, "L1:a", focus=[0.2])).status_code == 422
    assert (await _page(client))["thumb_image_id"] == "L1:b"


async def test_one_images_face_and_shape(client, seed, character):
    seed("L1:a", tags=(NAME,), width=300, height=200)
    res = await client.get("/ai/faces/image/L1:a")
    assert res.status_code == 200, res.text
    assert res.json() == {"face": None, "aspect": 1.5}
    assert (await client.get("/ai/faces/image/L1:nope")).status_code == 404


async def test_an_unpin_drops_the_framing_with_the_pin(client, seed, character):
    seed("L1:a", tags=(NAME,), width=100, height=100)
    seed("L1:b", tags=(NAME,), width=100, height=100)
    assert (await _pin(client, "L1:a", focus=[0.8, 0.2, 0.15])).status_code == 200
    assert (await client.delete(f"/tags/thumbnail/{NAME}")).status_code == 200
    # Not carried over to whichever image is picked next.
    assert (await _page(client))["focus"] is None


async def test_an_images_face_by_either_slash(client, seed, character):
    seed("L1:sub/a.png", tags=(NAME,), width=100, height=200)
    res = await client.get("/ai/faces/image/L1:sub%5Ca.png")
    assert res.status_code == 200, res.text
    assert res.json()["aspect"] == 0.5
