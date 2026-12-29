"""Merging one character's page into another's: a fold, so every image moves
to the target's page with no tag rewritten, and an unmerge undoes it."""

from __future__ import annotations

import pytest
import sqlalchemy as sa

from moire.database import db
from moire.database import schema as t
from moire.services.metadata import reproject
from moire.services.tags import index as tag_index

OLD = "ana_(series_a)"
NEW = "bea_(series_b)"
THIRD = "cara_(series_c)"


@pytest.fixture
def two_characters(monkeypatch):
    from moire.services.tags import categories as tag_categories

    from moire.services.ai import face_detect

    async def vocab():
        return tag_categories.vocab({OLD, NEW, THIRD}, set())

    async def not_ready():
        return False

    monkeypatch.setattr(tag_categories, "load", vocab)
    # The character list queues avatars for the face detector, which would
    # run where the model is downloaded (the cache dir isn't the test's own)
    # and outlive the test's event loop.
    monkeypatch.setattr(face_detect.model, "ready", not_ready)


def _raw(image_id, prompt):
    with db.sync_tx() as conn:
        conn.execute(
            sa.insert(t.image_gen_raw).values(
                _id=image_id,
                library_id="L1",
                workflow_sig=None,
                raw={"source": "a1111", "parameters": f"{prompt}\nSteps: 20"},
            )
        )


async def _tags(image_id):
    async with db.async_conn() as conn:
        return (
            await conn.execute(
                sa.select(t.images.c.tags).where(t.images.c._id == image_id)
            )
        ).scalar()


async def _merge(client, tag, into, **params):
    return await client.post(
        "/tags/characters/merge", json={"tag": tag, "into": into}, params=params
    )


async def _unmerge(client, tag):
    return await client.post("/tags/characters/unmerge", json={"tag": tag})


async def _pages(client):
    return {c["tag"]: c["count"] for c in (await client.get("/tags/characters")).json()}


async def test_every_kind_moves_and_unmerge_brings_it_back(
    client, seed, two_characters
):
    seed("L1:p", tags=())
    _raw("L1:p", f"{OLD}, smile")
    reproject.reproject_library("L1")
    seed("L1:m", tags=(f"manual:{OLD}",))
    seed("L1:ai", tags=(OLD,))
    seed("L1:new", tags=(NEW,))
    assert await _pages(client) == {NEW: 1, OLD: 3}

    dry = await _merge(client, OLD, NEW, dry_run=True)
    assert dry.status_code == 200, dry.text
    assert dry.json() == {"from": OLD, "into": NEW, "images": 3}
    assert await _pages(client) == {NEW: 1, OLD: 3}  # a dry run changes nothing

    res = await _merge(client, OLD, NEW)
    assert res.status_code == 200, res.text
    assert await _pages(client) == {NEW: 4}
    # No tag is rewritten.
    assert await _tags("L1:m") == [f"manual:{OLD}"]
    assert await _tags("L1:ai") == [OLD]
    page = (await client.get("/tags/character", params={"tag": OLD})).json()
    assert page["tag"] == NEW and page["count"] == 4
    assert OLD in page["aliases"] and page["merged"] == [OLD]
    # A reprojection keeps it.
    reproject.reproject_library("L1")
    assert await _pages(client) == {NEW: 4}

    res = await _unmerge(client, OLD)
    assert res.status_code == 200, res.text
    assert await _pages(client) == {NEW: 1, OLD: 3}
    assert (await _unmerge(client, OLD)).status_code == 422


async def test_settings_stay_and_outfits_go_and_come_back(client, seed, two_characters):
    seed("L1:old", tags=(OLD,))
    seed("L1:new", tags=(NEW,))
    await client.patch("/tags/character", params={"tag": OLD}, json={"name": "Ana"})
    await client.patch("/tags/character", params={"tag": NEW}, json={"name": "Bea"})
    async with db.async_tx() as conn:
        await conn.execute(
            sa.insert(t.outfits).values(
                [
                    {
                        "_id": "o1",
                        "name": "Coat",
                        "character": OLD,
                        "tags": ["coat"],
                        "shared": False,
                    },
                    {
                        "_id": "o2",
                        "name": "Cape",
                        "character": OLD,
                        "tags": ["cape"],
                        "shared": True,
                    },
                ]
            )
        )

    assert (await _merge(client, OLD, NEW)).status_code == 200
    page = (await client.get("/tags/character", params={"tag": NEW})).json()
    assert page["name"] == "Bea"

    async def owners():
        async with db.async_conn() as conn:
            return dict(
                (
                    await conn.execute(
                        sa.select(t.outfits.c._id, t.outfits.c.character)
                    )
                ).all()
            )

    # Its own outfit moves; a shared one is everyone's already.
    assert await owners() == {"o1": NEW, "o2": OLD}
    assert (await _unmerge(client, OLD)).status_code == 200
    assert await owners() == {"o1": OLD, "o2": OLD}
    page = (await client.get("/tags/character", params={"tag": OLD})).json()
    assert page["tag"] == OLD and page["name"] == "Ana"


async def test_a_merged_target_takes_its_merges_along(client, seed, two_characters):
    seed("L1:a", tags=(OLD,))
    seed("L1:b", tags=(NEW,))
    seed("L1:c", tags=(THIRD,))
    assert (await _merge(client, OLD, NEW)).status_code == 200
    assert (await _merge(client, NEW, THIRD)).status_code == 200
    assert await _pages(client) == {THIRD: 3}
    # Merging by a merged name means its page.
    assert (await _merge(client, OLD, THIRD)).status_code == 422
    assert (await _unmerge(client, NEW)).status_code == 200
    assert await _pages(client) == {NEW: 2, THIRD: 1}


async def test_a_merge_onto_a_page_gone_since_is_passed_over(
    client, seed, two_characters
):
    seed("L1:a", tags=(OLD,))
    seed("L1:b", tags=(NEW,))
    assert (await _merge(client, OLD, NEW)).status_code == 200
    await client.patch("/tags/character", params={"tag": NEW}, json={"kind": "general"})
    assert await _pages(client) == {OLD: 1}


async def test_the_bare_alias_comes_along(client, seed, two_characters):
    # The series backs the bare name, so ana is an alias of OLD's page.
    seed("L1:a", tags=("manual:ana", "series_a"))
    seed("L1:k", tags=(OLD,))
    seed("L1:new", tags=(NEW,))
    # Spaces canonicalize like every other tag route; a bare name means its page.
    dry = await _merge(client, "ana", "bea (series b)", dry_run=True)
    assert dry.json() == {"from": OLD, "into": NEW, "images": 2}, dry.text
    assert (await _merge(client, "ana", NEW)).status_code == 200
    page = (await client.get("/tags/characters")).json()
    assert [(c["tag"], sorted(c["aliases"])) for c in page] == [
        (NEW, sorted([OLD, "ana"]))
    ]


async def test_refused_merges(client, seed, two_characters):
    seed("L1:old", tags=(OLD,))
    seed("L1:new", tags=(NEW,))
    seed("L1:g", tags=("smile",))
    assert (await _merge(client, OLD, OLD)).status_code == 422
    assert (await _merge(client, OLD, "smile")).status_code == 422
    assert (await _merge(client, "smile", NEW)).status_code == 422
    # A character made by hand no image has yet: nothing to show its page on.
    async with db.async_tx() as conn:
        await conn.execute(sa.insert(t.characters).values(tag="fern", kind="character"))
    assert (await _merge(client, OLD, "fern")).status_code == 422


def test_groups_folds_follow_chains_and_skip_loops():
    from moire.services.characters import pages
    from moire.services.tags import categories as tag_categories

    v = tag_categories.vocab(set(), set())
    chars = ["a", "b", "c", "d", "e"]
    found = pages.groups(chars, v, {"a": "b", "b": "c"})
    assert found.keys() == {"c", "d", "e"}
    assert found["c"][0] == "c" and sorted(found["c"]) == ["a", "b", "c"]
    # A loop, and one onto a page that isn't there: each stays put.
    assert pages.groups(chars, v, {"d": "e", "e": "d", "a": "gone"}) == {
        x: [x] for x in chars
    }


async def test_make_main_turns_a_merge_round(client, seed, two_characters):
    seed("L1:a", tags=(OLD,))
    seed("L1:a2", tags=(OLD,))
    seed("L1:b", tags=(NEW,))
    seed("L1:c", tags=(THIRD,))
    async with db.async_tx() as conn:
        await conn.execute(
            sa.insert(t.outfits).values(
                [
                    {
                        "_id": "oa",
                        "name": "Coat",
                        "character": OLD,
                        "tags": ["coat"],
                        "shared": False,
                    },
                    {
                        "_id": "ob",
                        "name": "Cape",
                        "character": NEW,
                        "tags": ["cape"],
                        "shared": False,
                    },
                ]
            )
        )
    assert (await _merge(client, OLD, NEW)).status_code == 200
    assert (await _merge(client, THIRD, NEW)).status_code == 200

    res = await client.post("/tags/characters/make-main", json={"tag": OLD})
    assert res.status_code == 200, res.text
    assert res.json() == {"from": NEW, "into": OLD, "images": 2}
    assert await _pages(client) == {OLD: 4}
    async with db.async_conn() as conn:
        owners = dict(
            (
                await conn.execute(sa.select(t.outfits.c._id, t.outfits.c.character))
            ).all()
        )
    assert owners == {"oa": OLD, "ob": OLD}
    # THIRD still went into NEW, which now goes into OLD: listed here.
    page = (await client.get("/tags/character", params={"tag": OLD})).json()
    assert page["merged"] == [NEW, THIRD]
    assert (
        await client.post("/tags/characters/make-main", json={"tag": OLD})
    ).status_code == 422


async def test_the_preview_counts_only_images_new_to_the_target(
    client, seed, two_characters
):
    seed("L1:a", tags=(OLD,))
    seed("L1:both", tags=(OLD, NEW))
    seed("L1:b", tags=(NEW,))
    dry = await _merge(client, OLD, NEW, dry_run=True)
    assert dry.json()["images"] == 1, dry.text


async def test_an_unmerge_after_a_merge_of_its_target_takes_its_outfits_back(
    client, seed, two_characters
):
    seed("L1:a", tags=(OLD,))
    seed("L1:b", tags=(NEW,))
    seed("L1:c", tags=(THIRD,))
    async with db.async_tx() as conn:
        await conn.execute(
            sa.insert(t.outfits).values(
                _id="oa", name="Coat", character=OLD, tags=["coat"], shared=False
            )
        )
    assert (await _merge(client, OLD, NEW)).status_code == 200
    assert (await _merge(client, NEW, THIRD)).status_code == 200
    assert (await _unmerge(client, OLD)).status_code == 200
    async with db.async_conn() as conn:
        owner = (
            await conn.execute(
                sa.select(t.outfits.c.character).where(t.outfits.c._id == "oa")
            )
        ).scalar()
    assert owner == OLD
    assert await _pages(client) == {OLD: 1, THIRD: 2}


async def test_a_merged_bare_name_stays_merged_once_its_full_name_turns_up(
    client, seed, two_characters
):
    seed("L1:a", tags=("manual:ana", "series_a"))
    seed("L1:new", tags=(NEW,))
    assert (await _merge(client, "ana", NEW)).status_code == 200
    assert await _pages(client) == {NEW: 2}
    # ana's page is OLD's from now on, and still merged.
    seed("L1:k", tags=(OLD,))
    tag_index.invalidate()  # seeded behind the cached views
    assert await _pages(client) == {NEW: 3}
    page = (await client.get("/tags/character", params={"tag": NEW})).json()
    assert page["merged"] == ["ana"]
    assert (await _unmerge(client, "ana")).status_code == 200
    assert await _pages(client) == {OLD: 2, NEW: 1}


async def test_a_make_main_that_fails_leaves_the_merge_as_it_was(
    client, seed, two_characters, monkeypatch
):
    from moire.services.characters import merge

    seed("L1:a", tags=(OLD,))
    seed("L1:b", tags=(NEW,))
    assert (await _merge(client, OLD, NEW)).status_code == 200
    real = merge.merge

    async def swap_fails(tag, into):
        if tag == NEW:
            raise merge.MergeError("No image has it as a character")
        return await real(tag, into)

    monkeypatch.setattr(merge, "merge", swap_fails)
    res = await client.post("/tags/characters/make-main", json={"tag": OLD})
    assert res.status_code == 422
    assert await _pages(client) == {NEW: 2}


async def _make(client, tag, *also):
    return await client.post("/tags/characters", json={"tag": tag, "also": also})


async def test_a_new_character_takes_its_other_tags_along(client, seed, two_characters):
    # OLD has images, THIRD none yet, and the new one none either.
    seed("L1:a", tags=(OLD,))
    assert (await _make(client, NEW, OLD, THIRD, NEW)).status_code == 200
    assert await _pages(client) == {NEW: 1}
    listed = (await client.get("/tags/characters")).json()
    assert listed[0]["thumb_image_id"] == "L1:a"
    page = (await client.get("/tags/character", params={"tag": OLD})).json()
    assert (page["tag"], page["count"]) == (NEW, 1)
    assert page["merged"] == [OLD, THIRD]
    # Its images are the merged page's: not one to delete.
    gone = await client.delete("/tags/character", params={"tag": NEW})
    assert gone.status_code == 409
    # Once either has images they are the character's too.
    seed("L1:b", tags=(NEW,))
    seed("L1:c", tags=(THIRD,))
    tag_index.invalidate()
    assert await _pages(client) == {NEW: 3}
    assert (await _unmerge(client, OLD)).status_code == 200
    assert await _pages(client) == {NEW: 2, OLD: 1}


async def test_another_tag_of_one_with_no_images_is_that_character(
    client, two_characters
):
    assert (await _make(client, NEW, OLD)).status_code == 200
    assert await _pages(client) == {NEW: 0}
    page = (await client.get("/tags/character", params={"tag": NEW})).json()
    assert page["made"] is True and page["merged"] == [OLD]
    got = await client.post(
        "/generate/prompt-characters", json={"prompt": "ana \\(series a\\), smile"}
    )
    assert got.json() == {"characters": [NEW], "prompt": "smile"}
    # Deleted, it leaves nothing merged into it.
    assert (
        await client.delete("/tags/character", params={"tag": NEW})
    ).status_code == 200
    assert (await _make(client, OLD)).status_code == 200


async def test_only_characters_are_taken_along(client, two_characters):
    assert (await _make(client, NEW, "smile")).status_code == 422
    assert await _pages(client) == {}


async def test_make_main_with_no_images_on_one_side(client, seed, two_characters):
    seed("L1:a", tags=(OLD,))
    assert (await _make(client, NEW, OLD, THIRD)).status_code == 200

    async def swap(tag):
        return await client.post("/tags/characters/make-main", json={"tag": tag})

    # Nothing to show THIRD's page on: refused, and still merged.
    assert (await swap(THIRD)).status_code == 422
    page = (await client.get("/tags/character", params={"tag": NEW})).json()
    assert page["merged"] == [OLD, THIRD]
    assert (await swap(OLD)).status_code == 200
    assert await _pages(client) == {OLD: 1}


async def test_one_made_by_hand_goes_into_another(client, two_characters):
    assert (await _make(client, "my_oc_(spring)")).status_code == 200
    assert (await _make(client, "my_oc", "my_oc_(spring)")).status_code == 200
    assert await _pages(client) == {"my_oc": 0}
