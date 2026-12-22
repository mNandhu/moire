"""Integration tests for the single-image scalar mutations (rating / score /
quarantine), the writes that now pass through image_tags' scalar setters so the
documented single-owner rule holds. Exercised through the real ASGI app."""

import sqlalchemy as sa

from moire.database import db
from moire.database import schema as t


async def _row(image_id):
    async with db.async_conn() as conn:
        return (
            await conn.execute(sa.select(t.images).where(t.images.c._id == image_id))
        ).first()


async def test_set_rating_persists(client, seed):
    seed("L1:a")
    resp = await client.post("/images/L1:a/rating", json={"rating": "general"})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"_id": "L1:a", "rating": "general"}
    assert (await _row("L1:a")).rating == "general"


async def test_set_rating_rejects_unknown_value(client, seed):
    seed("L1:a")
    resp = await client.post("/images/L1:a/rating", json={"rating": "spicy"})
    assert resp.status_code == 422


async def test_set_rating_404_on_unknown_image(client):
    resp = await client.post("/images/L1:ghost/rating", json={"rating": "general"})
    assert resp.status_code == 404


async def test_set_score_persists_and_validates_range(client, seed):
    seed("L1:a")
    assert (
        await client.post("/images/L1:a/score", json={"score": 4})
    ).status_code == 200
    assert (await _row("L1:a")).score == 4
    assert (
        await client.post("/images/L1:a/score", json={"score": 9})
    ).status_code == 422


async def test_set_quarantine_toggles_and_hides_from_feed(client, seed):
    seed("L1:a")
    resp = await client.post("/images/L1:a/quarantine", json={"quarantined": True})
    assert resp.status_code == 200
    assert (await _row("L1:a")).quarantined is True
    # Quarantined images leave the default feed.
    feed = await client.get("/images")
    assert "L1:a" not in [it["_id"] for it in feed.json()]


async def test_a_write_says_what_it_replaced_and_holds_to_what_it_expects(client, seed):
    seed("L1:a")
    url = "/images/L1:a/score"
    assert (await client.post(url, json={"score": 3})).json()["previous"] == 0
    assert (await client.post(url, json={"score": 5})).json()["previous"] == 3
    # Another value there by now: refused, and left as it is.
    stale = await client.post(url, json={"score": 0, "expected": 3})
    assert stale.status_code == 409
    assert (await _row("L1:a")).score == 5
    back = await client.post(url, json={"score": 3, "expected": 5})
    assert back.json() == {"_id": "L1:a", "score": 3, "previous": 5}

    url = "/images/L1:a/quarantine"
    first = await client.post(url, json={"quarantined": True, "expected": False})
    assert first.json()["previous"] is False
    again = await client.post(url, json={"quarantined": True})
    assert again.json()["previous"] is True
    stale = await client.post(url, json={"quarantined": True, "expected": False})
    assert stale.status_code == 409
    gone = await client.post(
        "/images/L1:ghost/quarantine", json={"quarantined": False, "expected": True}
    )
    assert gone.status_code == 404


async def test_a_never_scored_image_expects_as_zero(client, seed):
    seed("L1:a")
    async with db.async_tx() as conn:
        await conn.execute(sa.update(t.images).values(score=None, quarantined=None))
    resp = await client.post("/images/L1:a/score", json={"score": 2, "expected": 0})
    assert resp.json()["previous"] == 0
    resp = await client.post(
        "/images/L1:a/quarantine", json={"quarantined": True, "expected": False}
    )
    assert resp.json()["previous"] is False


async def test_mutation_resolves_slash_variant(client, seed):
    # Stored with a backslash; request comes in with a forward slash.
    seed("L1:sub\\img.png")
    resp = await client.post(
        "/images/L1:sub/img.png/rating", json={"rating": "general"}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["_id"] == "L1:sub\\img.png"
    assert (await _row("L1:sub\\img.png")).rating == "general"
