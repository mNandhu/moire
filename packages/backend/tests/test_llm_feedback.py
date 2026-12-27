import asyncio
from types import SimpleNamespace

import sqlalchemy as sa

from moire.database import db, schema as t
from moire.services.llm import feedback

#: A server of the user's own.
OWN = SimpleNamespace(provider="ollama")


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
    monkeypatch.setattr(feedback.client, "config", lambda: OWN)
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


def test_an_image_may_change_a_characters_look():
    look = ["blonde_hair", "blue_eyes", "very_long_hair", "ahoge", "large_breasts"]
    at = feedback.expected
    assert at(look, "miko, 1girl, blonde hair", "") == look
    # Another colour or length for once; what has no other stays.
    assert at(look, "miko, (red_hair:1.2), short hair", "") == [
        "blue_eyes",
        "ahoge",
        "large_breasts",
    ]
    assert at(look, "miko, flat chest", "blue eyes") == look[:1] + look[2:4]
    # Two colours asked for, one of them theirs.
    assert "blonde_hair" in at(look, "miko, blonde_hair, red_hair", "")


async def test_a_character_is_judged_by_their_look_or_not_at_all(seed, monkeypatch):
    seed(
        "L1:sub/a.png",
        tags=["prompt:miko", "prompt:stranger", "prompt:hat"],
        thumb_key="L1/a.webp",
        gen={"prompt": "1girl, miko, stranger, hat, red hair", "negative": ""},
    )
    asked = []

    async def judge(_cfg, _image, _mime, text):
        asked.append(text)
        return {
            "missed": [
                {"tag": x, "verdict": "tagger_missed", "note": "", "boxes": []}
                for x in ("miko", "stranger")
            ],
            "unwanted": [],
            "fixes": [],
            "summary": "",
        }

    async def looks(tags):
        known = {"miko": ["blonde_hair", "ahoge"], "stranger": []}
        return {x: known[x] for x in tags if x in known}

    async def probe(_cfg):
        return {"vision": True, "model": "m"}

    async def thumbnail(_key):
        return "1", b"webp"

    monkeypatch.setattr(feedback.client, "config", lambda: OWN)
    monkeypatch.setattr(feedback.client, "probe", probe)
    monkeypatch.setattr(feedback, "thumbnail_snapshot", thumbnail)
    monkeypatch.setattr(feedback, "fingerprint", lambda _doc, _version=None: "x")
    monkeypatch.setattr(feedback, "judge", judge)
    monkeypatch.setattr(feedback.recipes, "looks_of", looks)
    monkeypatch.setattr(feedback.outlines, "make_soon", lambda _r: None)
    out = await feedback.run("L1:sub/a.png")
    # Red hair was asked for: the blonde they usually have isn't.
    assert "- miko: ahoge\n" in asked[0]
    assert "stranger" not in asked[0].split("MISSED")[1]
    assert [m["tag"] for m in out["missed"]] == ["miko"]
    # Nothing to know them by: neither there nor missing.
    assert set(out["unchecked"]) == {"stranger", "hat"}


def _kit(monkeypatch, cast, known, answer):
    """A check with who was picked, their recipes and the model's answer."""
    asked = []

    async def judge(_cfg, _image, _mime, text):
        asked.append(text)
        return {"missed": [], "unwanted": [], "fixes": [], "summary": "", **answer}

    async def looks(tags):
        return {x: known[x] for x in tags if x in known}

    async def picked(_id):
        return cast

    async def probe(_cfg):
        return {"vision": True, "model": "m"}

    async def thumbnail(_key):
        return "1", b"webp"

    monkeypatch.setattr(feedback.client, "config", lambda: OWN)
    monkeypatch.setattr(feedback.client, "probe", probe)
    monkeypatch.setattr(feedback, "thumbnail_snapshot", thumbnail)
    monkeypatch.setattr(feedback, "fingerprint", lambda _doc, _version=None: "x")
    monkeypatch.setattr(feedback, "judge", judge)
    monkeypatch.setattr(feedback, "picked_for", picked)
    monkeypatch.setattr(feedback.recipes, "looks_of", looks)
    monkeypatch.setattr(feedback.outlines, "make_soon", lambda _r: None)
    return asked


async def test_a_look_struck_for_an_image_is_not_put_back(seed, monkeypatch):
    seed(
        "L1:sub/a.png",
        tags=["prompt:miko", "prompt:rin"],
        thumb_key="L1/a.webp",
        gen={"prompt": "miko, rin", "negative": "ahoge"},
    )
    cast = [
        feedback.Wearer("miko", [], "", ["hat"]),
        feedback.Wearer("rin", ["ahoge", "blue_eyes"], "", []),
    ]
    recipe = {"miko": ["blonde_hair"], "rin": ["ahoge", "blue_eyes"]}
    asked = _kit(monkeypatch, cast, recipe, {})
    out = await feedback.run("L1:sub/a.png")
    assert "blonde_hair" not in asked[0] and "miko" in out["unchecked"]
    # Kept out by this image's negative: in neither account of her.
    said = asked[0].split("CHARACTERS")[1]
    assert "- rin: blue_eyes\n" in said and "their look: blue_eyes\n" in said
    assert "ahoge" not in said


async def test_a_fix_of_what_the_character_brings_is_left_out(seed, monkeypatch):
    seed("L1:sub/a.png", thumb_key="L1/a.webp", gen={"prompt": "miko, hat"})
    fixes = [
        {"op": "weight_up", "tag": "hat", "where": "positive", "why": ""},
        {"op": "add", "tag": "hat", "where": "negative", "why": ""},
    ]
    cast = [feedback.Wearer("miko", [], "Beach\n- x: day", ["hat"])]
    asked = _kit(monkeypatch, cast, {}, {"fixes": fixes})

    async def known():
        g = await grounding()
        monkeypatch.setattr(
            type(g), "status", lambda _s, tag: {"status": "known", "tag": tag}
        )
        return g

    grounding = feedback.grounding
    monkeypatch.setattr(feedback, "grounding", known)
    out = await feedback.run("L1:sub/a.png")
    assert [f["where"] for f in out["fixes"]] == ["negative"]
    # A name of several lines stays on its own.
    assert "the outfit picked (Beach - x: day): hat\n" in asked[0]


async def test_a_check_is_outdated_once_what_it_read_beside_changes(seed, monkeypatch):
    seed(
        "L1:sub/a.png",
        tags=["prompt:miko"],
        thumb_key="L1/a.webp",
        gen={"prompt": "miko"},
    )
    _kit(monkeypatch, [], {"miko": ["blonde_hair"]}, {})
    edits = [1]

    async def edits_of(tags):
        assert tags == ["miko"]
        return [*edits]

    monkeypatch.setattr(feedback.recipes, "edits_of", edits_of)
    await feedback.run("L1:sub/a.png")
    assert await feedback.cached("L1:sub/a.png")
    edits.append(2)
    assert await feedback.cached("L1:sub/a.png") is None
    late = await feedback.cached("L1:sub/a.png", outdated=True)
    assert late["outdated"]


def test_an_image_without_characters_is_asked_about_as_before():
    assert feedback.characters_text({}) == ""
    assert feedback.picked_text([]) == ""


async def test_a_check_knows_the_character_and_outfit_picked(seed):
    seed("L1:sub/a.png")
    seed("L1:sub/b.png")
    outfit = {"id": "o1", "name": "Beach day", "tags": ["sun_hat", "sandals"]}
    who = {"tag": "miko", "label": "Miko", "tags": ["miko", "blue eyes"]}
    with db.sync_tx() as conn:
        batch = conn.execute(
            sa.insert(t.generation_batches).values(
                name="b",
                generator_id="builtin",
                inputs={"characters": [{**who, "outfit": outfit}]},
                state="done",
                created_at=1.0,
            )
        ).inserted_primary_key[0]
        request = conn.execute(
            sa.insert(t.generation_requests).values(
                batch_id=batch, idx=0, seed=1, state="done"
            )
        ).inserted_primary_key[0]
        conn.execute(
            sa.insert(t.generation_outputs).values(
                request_id=request, idx=0, filename="a", image_id="L1:sub/a.png"
            )
        )
    text = feedback.picked_text(await feedback.picked_for("L1:sub/a.png"))
    assert "- miko, their look: blue_eyes\n" in text
    assert "- miko, the outfit picked (Beach day): sun_hat, sandals\n" in text
    # Not one of Moiré's own: nothing was picked for it.
    assert await feedback.picked_for("L1:sub/b.png") == []


def test_a_bald_character_is_not_judged_by_their_hair():
    look = ["blonde_hair", "ahoge", "twintails", "facial_hair", "blue_eyes"]
    assert feedback.expected(look, "bald, smile", "") == ["facial_hair", "blue_eyes"]
    assert feedback.expected(look, "bald, ahoge", "") == [
        "ahoge",
        "facial_hair",
        "blue_eyes",
    ]
