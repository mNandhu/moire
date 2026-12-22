import asyncio

import sqlalchemy as sa

from moire.database import db, schema as t
from moire.services.llm import feedback


def test_text_the_prompt_did_not_ask_for_is_unwanted():
    base = {"missed": [], "unwanted": [], "fixes": [], "summary": ""}
    out = feedback.text_marks(
        base, ["1girl", "signature", "text"], "1girl, text", "lowres"
    )
    assert out["unwanted"] == [
        {"what": "signature", "note": "Text drawn into the image, not asked for"}
    ]
    assert out["fixes"] == [
        {
            "op": "add",
            "tag": "signature",
            "where": "negative",
            "why": "Keeps the signature out",
        }
    ]
    # Said already, or already in the negative: not twice.
    said = {**base, "unwanted": [{"what": "Artist signature top left", "note": ""}]}
    out = feedback.text_marks(said, ["signature"], "", "signature")
    assert len(out["unwanted"]) == 1 and out["fixes"] == []


def test_a_malformed_reply_is_held_to_the_schema():
    out = feedback.shaped(
        {
            "missed": [
                {"tag": "hat", "verdict": "absent", "note": "No hat"},
                {"tag": "hat2", "verdict": "absent", "note": "Not asked about"},
                {"tag": "scarf", "verdict": "maybe", "note": "Off the list"},
                "junk",
            ],
            "unwanted": None,
            "fixes": [
                {"op": "add", "tag": "hat", "where": "positive", "why": "Missing"},
                {"op": "add", "tag": "", "where": "positive", "why": "No tag"},
                {"op": "boost", "tag": "hat", "where": "positive", "why": "Bad op"},
            ],
            "summary": None,
        },
        ["hat", "scarf"],
    )
    assert out == {
        "missed": [{"tag": "hat", "verdict": "absent", "note": "No hat"}],
        "unwanted": [],
        "fixes": [{"op": "add", "tag": "hat", "where": "positive", "why": "Missing"}],
        "summary": "",
    }


async def test_one_check_per_image_at_a_time(seed, monkeypatch):
    seed("L1:sub/a.png")
    calls = []
    gate = asyncio.Event()

    async def run(image_id):
        calls.append(image_id)
        await gate.wait()
        return {"summary": image_id}

    monkeypatch.setattr(feedback, "_run", run)
    monkeypatch.setattr(feedback.client, "config", lambda: object())
    first = asyncio.create_task(feedback.run("L1:sub/a.png"))
    # The other slash spelling of the same image joins the same check.
    second = asyncio.create_task(feedback.run("L1:sub/a.png".replace("/", "\\")))
    await asyncio.sleep(0.05)
    assert feedback.running("L1:sub/a.png")
    # A caller that goes away doesn't cancel it for the other.
    first.cancel()
    gate.set()
    assert await second == {"summary": "L1:sub/a.png"}
    assert calls == ["L1:sub/a.png"]
    assert not feedback.running("L1:sub/a.png")
    assert await feedback.run("L1:none.png") is None


async def test_a_check_of_an_image_deleted_meanwhile_is_not_kept(temp_db):
    await feedback._save(
        {
            "image_id": "L1:gone.png",
            "model": "local",
            "at": 1.0,
            "missed": [{"tag": "hat", "verdict": "tagger_missed", "note": ""}],
        }
    )
    with db.sync_conn() as conn:
        assert conn.execute(sa.select(t.llm_feedback)).fetchall() == []
        assert conn.execute(sa.select(t.llm_seen)).fetchall() == []


def test_locations_are_optional_and_independently_validated():
    old = {"tag": "lake", "verdict": "partial", "note": ""}
    assert feedback.shaped({"missed": [old]}, ["lake"])["missed"] == [old]
    boxes = [
        None,
        [1],
        [0, 0, True, 900],
        ["0", 10, 120, 500],
        [800, 0, 400, 40],
        [10, 10, 11, 800],
        [0, 0, 990, 990],
        [0, float("nan"), 300, 700],
        [-5, 400, 500, 1200],
        [300, 100, 450, 250],
    ]
    absent = {"tag": "boat", "verdict": "absent", "note": ""}
    out = feedback.shaped(
        {
            "missed": [{**old, "boxes": boxes}, {**absent, "boxes": boxes}],
            "unwanted": [{"what": "logo", "note": "", "boxes": boxes}],
        },
        ["lake", "boat"],
    )
    expected = [[0.4, 0, 1, 0.5], [0.1, 0.3, 0.25, 0.45]]
    assert out["missed"] == [{**old, "regions": expected}, absent]
    assert out["unwanted"][0]["regions"] == expected
