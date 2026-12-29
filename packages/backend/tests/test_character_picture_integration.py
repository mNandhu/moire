"""The picture a new character was made from: their avatar while they have no
image, under the sensitivity filter, and gone with them."""

from __future__ import annotations

import asyncio
from io import BytesIO

import pytest
from PIL import Image

from moire.services.ai import face_detect, tagger as ai_tagger
from moire.services.characters import picture as character_picture
from moire.services.library import storage_fs
from moire.services.tags import index as tag_index, sensitivity_filter

OC = "my_oc"


def _png(size=(1200, 1600)) -> bytes:
    buf = BytesIO()
    Image.new("RGB", size, (200, 40, 40)).save(buf, format="PNG")
    return buf.getvalue()


@pytest.fixture
def tagged(client, monkeypatch):
    """Tags a picture as the dialog does; returns the id it is held under."""
    rating = {"general": 0.9}

    async def fake_predict(**_):
        return {
            "general_tags": [("long_hair", 0.9)],
            "character_tags": [],
            "rating": rating,
        }

    async def not_ready():
        return False

    monkeypatch.setattr(ai_tagger.get_tagger_manager(), "predict_image", fake_predict)
    monkeypatch.setattr(face_detect.model, "ready", not_ready)

    async def go(label="general"):
        rating.clear()
        rating[label] = 0.9
        r = await client.post("/ai/tag-image", content=_png())
        assert r.status_code == 200, r.text
        return r.json()["picture"]

    return go


async def _make(client, picture):
    await client.post("/tags/characters", json={"tag": OC})
    return await client.put(
        "/tags/character/picture", params={"tag": OC}, json={"picture": picture}
    )


async def _listed(client):
    rows = (await client.get("/tags/characters")).json()
    return next(c for c in rows if c["tag"] == OC)


async def _page(client):
    return (await client.get("/tags/character", params={"tag": OC})).json()


async def test_it_is_their_avatar_until_they_have_an_image(client, seed, tagged):
    assert (await _make(client, await tagged())).status_code == 200
    row, page = await _listed(client), await _page(client)
    assert row["thumb_url"] == page["thumb_url"] and row["thumb_image_id"] is None
    assert row["aspect"] == page["aspect"] == 0.75

    path = row["thumb_url"].removeprefix("/api/v1")
    got = await client.get(path)
    assert got.headers["content-type"] == "image/webp"
    assert "immutable" in got.headers["cache-control"]
    assert max(Image.open(BytesIO(got.content)).size) == 768
    assert (await client.head(path)).status_code == 200

    await asyncio.to_thread(seed, "L1:a", tags=(OC,))
    tag_index.invalidate()
    page = await _page(client)
    assert page["cover"] == "L1:a"
    assert "character-pictures" not in (page["thumb_url"] or "")


async def test_a_new_picture_replaces_it_and_deleting_them_deletes_it(client, tagged):
    first, second = await tagged(), await tagged()
    await _make(client, first)
    await _make(client, second)
    assert storage_fs.character_picture_path(first) is None
    assert (await _listed(client))["thumb_url"].endswith(second)

    r = await client.delete("/tags/character", params={"tag": OC})
    assert r.status_code == 200
    assert storage_fs.character_picture_path(second) is None


async def test_the_sensitivity_filter_hides_it(client, tagged):
    await _make(client, await tagged("questionable"))
    await sensitivity_filter.set_max_level("general")
    assert (await _listed(client))["thumb_url"] is None
    assert (await _page(client))["thumb_url"] is None
    await sensitivity_filter.set_max_level("questionable")
    assert (await _listed(client))["thumb_url"]


async def test_one_no_longer_held_is_refused(client, tagged):
    assert (await _make(client, "nope")).status_code == 404
    assert (await client.get("/tags/character-pictures/nope")).status_code == 404
    first = await tagged()
    for _ in range(character_picture._HELD_MAX):
        await tagged()
    assert (await _make(client, first)).status_code == 404


async def test_the_face_found_in_it_frames_it(client, tagged, monkeypatch):
    on = True

    async def ready():
        return on

    async def cache_dir():
        return "x"

    held = await tagged()
    monkeypatch.setattr(face_detect.model, "ready", ready)
    monkeypatch.setattr(face_detect.model, "cache_dir", cache_dir)
    monkeypatch.setattr(face_detect, "detect", lambda *_: (0.5, 0.3, 0.2, 0.2, 0.9))
    await _make(client, held)
    assert (await _listed(client))["face"] == [0.5, 0.3, 0.2, 0.2]
    on = False
    assert (await _listed(client))["face"] is None
    assert (await _page(client))["face"] is None
