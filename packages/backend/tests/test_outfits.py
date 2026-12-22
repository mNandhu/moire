"""Outfits: saved ones per character or shared, hidden per character, the
computed Default with its thumbnail, the save dialog's prefill, and an
outfit reaching ComfyUI right after its character (recorded as sent)."""

from __future__ import annotations

import asyncio
import re
from pathlib import Path

import pytest
import sqlalchemy as sa

from moire.database import schema as t
from moire.database.db import async_tx

from moire.services.characters import outfits
from moire.services.tags import categories as tag_categories
from moire.services.characters.outfits import OutfitError
from moire.services.tags.hash import hash_tag
from tests.test_characters import _chars
from tests.test_generate_integration import comfy, make_ready  # noqa: F401
from tests.test_recipes import _library

HU = "hu_tao_(genshin_impact)"


def test_the_frontend_takes_as_many_outfit_tags():
    # Like test_mirrored_vocab: read the TS constant by path.
    src = (
        Path(__file__).resolve().parents[2]
        / "frontend"
        / "src"
        / "features"
        / "characters"
        / "lib"
        / "outfit.ts"
    ).read_text(encoding="utf-8")
    found = re.search(r"export const MAX_OUTFIT_TAGS = (\d+);", src)
    assert found and int(found.group(1)) == outfits.MAX_TAGS


def test_clean_canonicalizes_and_limits():
    out = outfits.clean(
        {"name": " Funeral ", "tags": ["porkpie hat", "porkpie_hat", "long coat"]},
        new=True,
    )
    assert out == {"name": "Funeral", "tags": ["porkpie_hat", "long_coat"]}
    with pytest.raises(OutfitError):
        outfits.clean({"name": "x", "tags": []}, new=True)
    with pytest.raises(OutfitError):
        outfits.clean({"name": "", "tags": ["hat"]}, new=True)
    with pytest.raises(OutfitError):
        outfits.clean({"shared": "yes"}, new=False)
    assert outfits.clean({"image_id": ""}, new=False) == {"image_id": None}


def test_tag_info_marks_what_the_tagger_cant_check():
    info = outfits.tag_info(
        ["porkpie_hat", "plum_ornament"], frozenset({"porkpie_hat"})
    )
    assert [(i["tag"], i["checkable"]) for i in info] == [
        ("porkpie_hat", True),
        ("plum_ornament", False),
    ]
    # No vocabulary read yet: nothing is judged.
    assert outfits.tag_info(["x"], frozenset())[0]["checkable"] is True


def test_clean_tags_drops_source_prefixes_and_caps():
    assert outfits.clean_tags(["manual:hat", "prompt:red dress", "hat", " "]) == [
        "hat",
        "red_dress",
    ]
    assert len(outfits.clean_tags([f"t{i}" for i in range(60)])) == outfits.MAX_TAGS
    with pytest.raises(OutfitError):
        outfits.clean({"name": "x", "tags": [f"t{i}" for i in range(41)]}, new=True)


async def test_outfits_end_to_end(client, comfy, seed, monkeypatch):  # noqa: F811
    monkeypatch.setattr(tag_categories, "load", _chars(HU, hu_tao="genshin_impact"))
    await asyncio.to_thread(_library, seed)
    seed("L1:wear", tags=(HU, "porkpie_hat", "manual:long_coat", "prompt:sandals"))
    # A tag saying nobody is dressed (outfits.UNDRESSED, by hash).
    monkeypatch.setattr(outfits, "UNDRESSED", frozenset({hash_tag("unclothed")}))
    seed("L1:bare", tags=(HU, "porkpie_hat", "unclothed"), score=5)

    d = (await client.get("/generate/outfits/default", params={"character": HU})).json()
    assert [x["tag"] for x in d["tags"]] == ["porkpie_hat"]
    # The best-scored image wearing it (one of nobody dressed never is).
    assert d["image_id"] == "L1:h0"

    assert d["cover_picked"] is False and d["edited"] is False
    # The cover picker's choices, most of the outfit first, with what they lack.
    choices = (
        await client.get(
            "/generate/outfits/covers", params={"character": HU, "outfit": "default"}
        )
    ).json()
    assert {k: choices[0][k] for k in ("image_id", "missing", "of")} == {
        "image_id": "L1:h0",
        "missing": [],
        "of": 1,
    }
    assert "/images/L1%3Ah0/thumb?v=" in choices[0]["thumb_url"]
    assert "L1:bare" not in {c["image_id"] for c in choices}
    # An outfit not saved yet, by its tags.
    loose = (
        await client.get(
            "/generate/outfits/covers",
            params={"character": HU, "tags": ["porkpie hat", "cape"]},
        )
    ).json()
    assert loose[0].pop("thumb_url")
    assert loose[0] == {"image_id": "L1:h0", "missing": ["cape"], "of": 2}
    put = lambda body: client.put(  # noqa: E731
        "/generate/outfits/default", params={"character": HU}, json=body
    )
    d = (await put({"image_id": "L1:h2"})).json()
    assert (d["image_id"], d["cover_picked"]) == ("L1:h2", True)
    # Renamed, a computed tag struck and one added: what it sends follows.
    d = (
        await put({"name": "Funeral", "dropped": ["porkpie_hat"], "added": ["coat"]})
    ).json()
    assert d["name"] == "Funeral" and d["edited"] is True
    assert [x["tag"] for x in d["tags"]] == ["coat"]
    assert [(c["tag"], c["dropped"], c["added"]) for c in d["chips"]] == [
        ("porkpie_hat", True, False),
        ("coat", False, True),
    ]
    # Reset clears the edits, not the cover; a null cover goes back too.
    d = (await put({"reset": True})).json()
    assert (d["name"], d["edited"], d["image_id"]) == ("Default", False, "L1:h2")
    d = (await put({"image_id": None})).json()
    assert (d["image_id"], d["cover_picked"]) == ("L1:h0", False)
    assert (
        await client.put(
            "/generate/outfits/default", params={"character": "x"}, json={}
        )
    ).status_code == 404

    p = (
        await client.get(
            "/generate/outfits/prefill", params={"image": "L1:wear", "character": HU}
        )
    ).json()
    # Seen, added by hand or prompted; the usual ones it lacks would follow.
    assert [(x["tag"], x["source"]) for x in p["tags"]] == [
        ("porkpie_hat", "image"),
        ("long_coat", "image"),
        ("sandals", "image"),
    ]

    r = await client.post(
        "/generate/outfits",
        json={
            "name": "Funeral director",
            "character": HU,
            "tags": ["porkpie hat", "long coat"],
            "image_id": "L1:wear",
        },
    )
    assert r.status_code == 200, r.text
    own = r.json()
    assert own["character"] == HU and own["shared"] is False
    assert own["image_id"] == "L1:wear" and own["batches"] == 0
    shared = (
        await client.post(
            "/generate/outfits",
            json={
                "name": "Swimsuit",
                "character": HU,
                "tags": ["swimsuit"],
                "shared": True,
            },
        )
    ).json()
    bad = await client.post(
        "/generate/outfits", json={"name": "x", "character": "nobody", "tags": ["hat"]}
    )
    assert bad.status_code == 400

    listed = (await client.get("/generate/outfits", params={"character": HU})).json()
    assert {o["name"] for o in listed} == {"Funeral director", "Swimsuit"}
    # Only a shared one can be hidden.
    no = await client.put(
        f"/generate/outfits/{own['_id']}/hidden", json={"character": HU, "hidden": True}
    )
    assert no.status_code == 400
    ok = await client.put(
        f"/generate/outfits/{shared['_id']}/hidden",
        json={"character": HU, "hidden": True},
    )
    assert ok.status_code == 200
    listed = (await client.get("/generate/outfits", params={"character": HU})).json()
    assert {o["name"]: o["hidden"] for o in listed} == {
        "Funeral director": False,
        "Swimsuit": True,
    }
    # Unsharing drops the hides: shared again, it shows again.
    await client.put(f"/generate/outfits/{shared['_id']}", json={"shared": False})
    await client.put(f"/generate/outfits/{shared['_id']}", json={"shared": True})
    listed = (await client.get("/generate/outfits", params={"character": HU})).json()
    assert not next(o for o in listed if o["name"] == "Swimsuit")["hidden"]

    await make_ready(client, comfy, seed)
    body = {
        "positive": [
            {"kind": "character"},
            {"kind": "text", "role": "prompt", "text": "night"},
        ],
        "characters": [
            {
                "tag": HU,
                "label": "Hu Tao",
                "tags": [HU, "red_eyes"],
                "outfit": {
                    "id": own["_id"],
                    "name": "Funeral director",
                    "tags": ["porkpie_hat", "manual:long coat"],
                },
            }
        ],
        "count": 1,
    }
    res = await client.post("/generate/batches", json=body)
    assert res.status_code == 200, res.text
    batch = res.json()
    assert batch["name"] == "Hu Tao, Funeral director"
    graph = comfy.prompts[comfy.order[-1]]
    texts = [
        n["inputs"]["text"]
        for n in graph.values()
        if n["class_type"] == "CLIPTextEncode"
    ]
    assert (
        "hu_tao_\\(genshin_impact\\), red_eyes, porkpie_hat, long_coat, night" in texts
    )

    # Editing the outfit later never changes what the batch recorded.
    await client.put(f"/generate/outfits/{own['_id']}", json={"tags": ["hat"]})
    got = (await client.get(f"/generate/batches/{batch['_id']}")).json()
    worn = got["inputs"]["characters"][0]["outfit"]
    assert worn["tags"] == ["porkpie_hat", "long_coat"]
    listed = (await client.get("/generate/outfits")).json()
    mine = next(o for o in listed if o["_id"] == own["_id"])
    assert (mine["batches"], mine["used_by"]) == (1, 1)

    # A character's list counts the batches it wore each in, once one made
    # an image (a batch cancelled before that doesn't count).
    async def worn():
        got = (await client.get("/generate/outfits", params={"character": HU})).json()
        return {o["name"]: o["worn"] for o in got}

    assert await worn() == {"Funeral director": 0, "Swimsuit": 0}
    async with async_tx() as conn:
        await conn.execute(
            sa.update(t.generation_requests)
            .where(t.generation_requests.c.batch_id == batch["_id"])
            .values(state="done")
        )
    assert await worn() == {"Funeral director": 1, "Swimsuit": 0}

    assert (await client.delete(f"/generate/outfits/{own['_id']}")).status_code == 200
    assert (await client.delete(f"/generate/outfits/{own['_id']}")).status_code == 404


def test_new_character_outfit_setting_takes_known_values():
    from moire.services.generate.comfy_settings import clean_patch

    assert clean_patch({"new_character_outfit": "default"}, {}) == {
        "new_character_outfit": "default"
    }
    assert clean_patch({"new_character_outfit": "all"}, {}) == {}


def test_default_edits_strike_and_add():
    tags, chips = outfits.apply_default_edits(
        ["hat", "coat"], {"dropped": ["hat"], "added": ["coat", "scarf"]}
    )
    assert tags == ["coat", "scarf"]
    assert [(c["tag"], c["dropped"], c["added"]) for c in chips] == [
        ("hat", True, False),
        ("coat", False, False),
        ("scarf", False, True),
    ]
    assert outfits.clean_default_patch({"name": "Default"}) == {"name": None}


async def test_attire_groups_route(client):
    groups = (await client.get("/tags/attire")).json()
    assert groups["hair_flower"] == "accessories"
    assert "red_eyes" not in groups


async def test_tag_info_route(client, monkeypatch):
    async def vocab():
        return tag_categories.Vocab(general=frozenset({"jewelry", "midriff"}))

    monkeypatch.setattr(tag_categories, "load", vocab)
    got = (
        await client.get(
            "/generate/outfits/tag-info",
            params={"tags": ["jewelry", "midriff", "plum ornament"]},
        )
    ).json()
    assert [(x["tag"], x["group"], x["checkable"]) for x in got] == [
        ("jewelry", "accessories", True),
        ("midriff", "exposure", True),
        ("plum_ornament", None, False),
    ]


def test_exposure_is_a_list_not_a_pattern():
    from moire.services.characters import attire

    assert attire.group_of("midriff") == "exposure"
    for tag in ("armpits", "covering_face", "tan"):
        assert not attire.is_attire(tag)


async def test_gallery_outfit_filter(client, seed, monkeypatch):
    monkeypatch.setattr(tag_categories, "load", _chars(HU, hu_tao="genshin_impact"))
    await asyncio.to_thread(_library, seed)
    seed("L1:all", tags=(HU, "porkpie_hat", "long_coat", "prompt:black_shorts"))
    seed("L1:two", tags=(f"prompt:{HU}", "porkpie_hat", "manual:long_coat"))
    seed("L1:one", tags=("long_coat",))
    # Somebody else in the same clothes.
    seed("L1:other", tags=("bea_(series_b)", "porkpie_hat", "long_coat"))
    o = (
        await client.post(
            "/generate/outfits",
            json={
                "name": "Funeral",
                "character": HU,
                "tags": ["porkpie hat", "long coat", "black shorts"],
            },
        )
    ).json()

    def ids(r):
        return {i["_id"] for i in r.json()}

    # Wears most of it (2 of 3), from any tag source.
    got = ids(await client.get("/images", params={"q": f"outfit:{o['_id']}"}))
    assert got == {"L1:all", "L1:two"}
    # With the character too.
    got = ids(await client.get("/images", params={"q": f"outfit:{o['_id']} ai:{HU}"}))
    assert got == {"L1:all"}
    # An unknown outfit is refused (under a NOT it would match everything);
    # Default by character works.
    assert (await client.get("/images", params={"q": "outfit:nope"})).status_code == 422
    got = ids(await client.get("/images", params={"q": f"outfit:default:{HU}"}))
    assert {"L1:h0", "L1:two"} <= got and "L1:other" not in got
    got = ids(await client.get("/images", params={"q": f"-outfit:default:{HU}"}))
    assert "L1:other" in got and "L1:h0" not in got
    # Its thumbnail wears it, even carrying less than most of its tags.
    await client.put(f"/generate/outfits/{o['_id']}", json={"image_id": "L1:one"})
    got = ids(await client.get("/images", params={"q": f"outfit:{o['_id']}"}))
    assert got == {"L1:all", "L1:two", "L1:one"}
    # Shared, anybody can wear it.
    await client.put(f"/generate/outfits/{o['_id']}", json={"shared": True})
    got = ids(await client.get("/images", params={"q": f"outfit:{o['_id']}"}))
    assert got == {"L1:all", "L1:two", "L1:one", "L1:other"}


async def test_an_own_outfit_is_worn_under_any_of_the_characters_names(
    client, seed, monkeypatch
):
    ana, bea, cara = "ana_(series_a)", "bea_(series_b)", "cara_(series_c)"

    async def vocab():
        return tag_categories.vocab({ana, bea, cara}, set())

    monkeypatch.setattr(tag_categories, "load", vocab)
    for who, tag in (("a", ana), ("b", bea), ("c", cara)):
        seed(f"L1:{who}", tags=(tag, "hat", "scarf"))
    o = (
        await client.post(
            "/generate/outfits",
            json={"name": "Winter", "character": bea, "tags": ["hat", "scarf"]},
        )
    ).json()

    async def found():
        r = await client.get("/images", params={"q": f"outfit:{o['_id']}"})
        return {i["_id"] for i in r.json()}

    async def worn(image, who):
        r = await client.get(
            "/generate/outfits/worn", params={"image": image, "characters": [who]}
        )
        return o["_id"] in {w["_id"] for w in r.json()}

    assert await found() == {"L1:b"}
    assert await worn("L1:b", bea) and not await worn("L1:c", bea)
    merged = await client.post("/tags/characters/merge", json={"tag": ana, "into": bea})
    assert merged.status_code == 200, merged.text
    assert await found() == {"L1:a", "L1:b"}
    assert await worn("L1:a", ana)


async def test_outfits_worn_by_an_image(client, seed, monkeypatch):
    monkeypatch.setattr(tag_categories, "load", _chars(HU, hu_tao="genshin_impact"))
    await asyncio.to_thread(_library, seed)
    seed("L1:all", tags=(HU, "porkpie_hat", "long_coat", "prompt:black_shorts"))
    seed("L1:one", tags=(HU, "long_coat"))
    o = (
        await client.post(
            "/generate/outfits",
            json={
                "name": "Funeral",
                "character": HU,
                "tags": ["porkpie hat", "long coat", "black shorts"],
                "image_id": "L1:one",
                "shared": True,
            },
        )
    ).json()

    async def worn(image):
        r = await client.get(
            "/generate/outfits/worn", params={"image": image, "characters": [HU, HU]}
        )
        return r

    got = (await worn("L1:all")).json()
    funeral = [w for w in got if w["_id"] == o["_id"]]
    assert len(funeral) == 1
    assert funeral[0]["carried"] == 3 and funeral[0]["of"] == 3
    assert not funeral[0]["thumbnail"]
    # Its thumbnail wears it with one tag of three, and comes first.
    got = (await worn("L1:one")).json()
    assert got[0]["_id"] == o["_id"] and got[0]["thumbnail"]
    assert (await worn("L1:nope")).status_code == 404
