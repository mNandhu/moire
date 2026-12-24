"""Integration tests for the gallery feed: every filter axis + cursor pagination,
exercised through the real ASGI app against a temp SQLite DB."""

import pytest
import sqlalchemy as sa

from moire.database import db
from moire.database import schema as t


async def _ids(client, **params):
    resp = await client.get("/images", params=params)
    assert resp.status_code == 200, resp.text
    return [it["_id"] for it in resp.json()]


async def test_default_feed_returns_all_non_quarantined_desc(client, seed):
    seed("L1:a")
    seed("L1:b")
    seed("L1:c", quarantined=True)
    # _id desc among equal (missing) mtimes, quarantined hidden by default.
    assert await _ids(client) == ["L1:b", "L1:a"]


async def test_feed_is_newest_first_across_libraries(client, seed):
    seed("L1:old", library_id="L1", mtime=100)
    seed("L2:new", library_id="L2", mtime=300)
    seed("L1:mid", library_id="L1", mtime=200)
    seed("L2:none", library_id="L2")  # no mtime: sorts last
    assert await _ids(client) == ["L2:new", "L1:mid", "L1:old", "L2:none"]
    assert await _ids(client, library_id="L1") == ["L1:mid", "L1:old"]


@pytest.mark.parametrize("cursor", ["L1:a", "nan|L1:a", "inf|L1:a", "1.0|"])
async def test_malformed_cursor_is_rejected(client, seed, cursor):
    resp = await client.get("/images", params={"cursor": cursor})
    assert resp.status_code == 422


async def test_cursor_comes_from_server_values_not_client_edits(client, seed):
    # Under "top", a client that rescored its last tile locally must not move
    # the page boundary: the server's cursor carries the score it sorted on.
    seed("L1:a", mtime=100, score=0)
    seed("L1:b", mtime=200, score=0)
    resp = await client.get("/images", params={"limit": 1, "sort": "top"})
    assert [it["_id"] for it in resp.json()] == ["L1:b"]
    assert resp.headers["X-Next-Cursor"] == "0.0|200.0|L1:b"
    nxt = await _ids(client, limit=1, sort="top", cursor=resp.headers["X-Next-Cursor"])
    assert nxt == ["L1:a"]


async def test_feed_items_do_not_carry_sort_columns(client, seed):
    seed("L1:a", mtime=1)
    (item,) = (await client.get("/images")).json()
    assert not any(k.startswith("sort_") for k in item)


async def test_quarantined_filter_shows_only_quarantined(client, seed):
    seed("L1:a")
    seed("L1:b", quarantined=True)
    assert await _ids(client, quarantined=1) == ["L1:b"]


async def test_tag_term(client, seed):
    seed("L1:a", tags=("cat", "dog"))
    seed("L1:b", tags=("dog",))
    assert await _ids(client, q="cat") == ["L1:a"]


async def test_tag_and_logic_requires_all(client, seed):
    seed("L1:a", tags=("cat", "dog"))
    seed("L1:b", tags=("cat",))
    assert await _ids(client, q="cat dog") == ["L1:a"]
    assert await _ids(client, q="cat AND dog") == ["L1:a"]


async def test_tag_or_logic_unions(client, seed):
    seed("L1:a", tags=("cat",))
    seed("L1:b", tags=("dog",))
    seed("L1:c", tags=("bird",))
    got = await _ids(client, q="cat or dog")
    assert set(got) == {"L1:a", "L1:b"}


async def test_a_bare_tag_is_any_source_and_a_prefix_one(client, seed):
    seed("L1:a", tags=("cat",))
    seed("L1:b", tags=("manual:cat",))
    seed("L1:c", tags=("prompt:cat",))
    seed("L1:d", tags=("dog",))
    assert set(await _ids(client, q="cat")) == {"L1:a", "L1:b", "L1:c"}
    assert await _ids(client, q="ai:cat") == ["L1:a"]
    assert await _ids(client, q="manual:cat") == ["L1:b"]
    assert await _ids(client, q="prompt:cat") == ["L1:c"]
    # Either spelling.
    seed("L1:e", tags=("blue_eyes",))
    assert await _ids(client, q='"blue eyes"') == ["L1:e"]


async def test_drawn_term_takes_the_tagger_or_an_llm_check(client, seed):
    """`drawn:x`: the tagger saw x, or an LLM check found it there; a prompt
    tag alone isn't enough."""
    seed("L1:ai", tags=("hat",))
    seed("L1:llm", tags=("prompt:hat",))
    seed("L1:prompt", tags=("prompt:hat",))
    with db.sync_tx() as conn:
        conn.execute(sa.insert(t.llm_seen).values(image_id="L1:llm", tag="hat"))
    assert set(await _ids(client, q="drawn:hat")) == {"L1:ai", "L1:llm"}
    assert await _ids(client, q="prompt:hat -drawn:hat") == ["L1:prompt"]
    assert await _ids(client, q='drawn:"prompt:hat"') == []


async def test_no_ai_tags_filter(client, seed):
    seed("L1:a", tags=("1girl",))  # AI tag
    seed("L1:b", tags=("manual:fav",))  # manual only -> no AI tags
    assert await _ids(client, no_ai_tags=1) == ["L1:b"]


async def test_ai_tagged_filter(client, seed):
    seed("L1:a", tags=("1girl",))  # AI tag
    seed("L1:b", tags=("manual:fav",))  # manual only
    seed("L1:c", tags=("prompt:1girl", "smile"))  # prompt + AI
    assert set(await _ids(client, ai_tagged=1)) == {"L1:a", "L1:c"}
    assert await _ids(client, ai_tagged=1, q="smile") == ["L1:c"]
    r = await client.get("/images", params={"ai_tagged": 1, "no_ai_tags": 1})
    assert r.status_code == 422


async def test_no_tags_filter(client, seed):
    seed("L1:a", tags=("1girl",))
    seed("L1:b", tags=())  # untagged
    seed("L1:c", tags=("prompt:x",))  # prompt-only stays "untagged" for curation
    assert set(await _ids(client, no_tags=1)) == {"L1:b", "L1:c"}
    # The query runs inside Untagged: a prompt-only image can match.
    assert await _ids(client, no_tags=1, q="prompt:x") == ["L1:c"]
    # An AI or manual tag every match needs can't be on an untagged image.
    for q in ("ai:x", "manual:x", "a ai:x"):
        r = await client.get("/images", params={"no_tags": 1, "q": q})
        assert r.status_code == 422
        assert r.json()["detail"] == "search query: untagged_has_tag"
    assert (
        await client.get("/images", params={"no_tags": 1, "q": "ai:x or y"})
    ).status_code == 200


async def test_dimension_ranges(client, seed):
    seed("L1:small", width=100, height=100)
    seed("L1:big", width=2000, height=2000)
    assert await _ids(client, min_w=500) == ["L1:big"]
    assert await _ids(client, max_w=500) == ["L1:small"]


async def test_shape_filter_matches_by_ratio_not_size(client, seed):
    seed("L1:base", width=832, height=1216)
    seed("L1:upscaled", width=1152, height=1680)  # 768x1120 at 1.5x: still 2:3
    seed("L1:tall", width=768, height=1344)
    seed("L1:square", width=1024, height=1024)
    seed("L1:nosize")
    assert set(await _ids(client, shape="2:3")) == {"L1:base", "L1:upscaled"}
    # Several shapes: any of them.
    assert set(await _ids(client, shape=["2:3", "1:1"])) == {
        "L1:base",
        "L1:upscaled",
        "L1:square",
    }
    # Shape and a size range together: both.
    assert await _ids(client, shape="2:3", min_w=1000) == ["L1:upscaled"]
    assert await _ids(client, shape="nope") == []


async def test_sizes_counts_every_preset(client, seed):
    seed("L1:a", width=832, height=1216)
    seed("L1:b", width=1152, height=1680)
    seed("L1:c", width=1344, height=768)
    seed("L1:q", width=1024, height=1024, quarantined=True)
    resp = await client.get("/images/sizes")
    assert resp.status_code == 200
    rows = resp.json()
    counts = {r["shape"]: r["count"] for r in rows}
    assert counts["2:3"] == 2 and counts["16:9"] == 1 and counts["1:1"] == 0
    # Portrait to landscape, every preset listed.
    assert (
        rows[0]["orientation"] == "portrait" and rows[-1]["orientation"] == "landscape"
    )
    assert len(rows) == 15


async def test_facet_counts_leave_quarantined_images_out(client, seed):
    """Model, LoRA and embedding counts match their gallery link, which hides
    quarantined images by default (as the Size counts already do)."""
    gen = {"model": "sdxl", "workflow_sig": "s"}
    seed("L1:a", gen=gen)
    seed("L1:b", gen=gen)
    seed("L1:q", gen=gen, quarantined=True)
    with db.sync_tx() as conn:
        for iid in ("L1:a", "L1:b", "L1:q"):
            conn.execute(
                sa.insert(t.image_loras).values(
                    image_id=iid, name="style", strength=0.5
                )
            )
            for negative in (False, True):
                conn.execute(
                    sa.insert(t.image_embeddings).values(
                        image_id=iid, name="neg", negative=negative
                    )
                )
    for path, key, name in (
        ("/images/models", "model", "sdxl"),
        ("/images/loras", "name", "style"),
        ("/images/embeddings", "name", "neg"),
    ):
        for params in ({}, {"library_id": "L1"}):
            rows = (await client.get(path, params=params)).json()
            assert {r[key]: r["count"] for r in rows} == {name: 2}, (path, params)


async def test_facet_counts_follow_the_quarantined_view(client, seed):
    """Asked for the Quarantined view (``quarantined=1``, the feed's own
    param), facets count only quarantined images, so a model, LoRA, embedding
    or size used only there still shows up in its dropdown."""
    seed("L1:a", gen={"model": "sdxl", "workflow_sig": "s"}, width=832, height=1216)
    seed(
        "L1:q",
        gen={"model": "pony", "workflow_sig": "s"},
        width=1344,
        height=768,
        quarantined=True,
    )
    with db.sync_tx() as conn:
        for iid, name in (("L1:a", "shown"), ("L1:q", "hidden")):
            conn.execute(
                sa.insert(t.image_loras).values(image_id=iid, name=name, strength=1)
            )
            conn.execute(
                sa.insert(t.image_embeddings).values(
                    image_id=iid, name=name, negative=False
                )
            )
    q = {"quarantined": 1}
    models = (await client.get("/images/models", params=q)).json()
    assert models == [{"model": "pony", "count": 1}]
    for path in ("/images/loras", "/images/embeddings"):
        assert (await client.get(path, params=q)).json() == [
            {"name": "hidden", "count": 1}
        ], path
    sizes = {
        r["shape"]: r["count"]
        for r in (await client.get("/images/sizes", params=q)).json()
    }
    assert sizes["16:9"] == 1 and sizes["2:3"] == 0
    # The default view is unchanged.
    models = (await client.get("/images/models")).json()
    assert models == [{"model": "sdxl", "count": 1}]


async def test_workflow_counts_follow_the_view(client, seed):
    """Each workflow version's images as the gallery shows them: a
    quarantined image counts only in the Quarantined view."""
    seed("L1:a", gen={"workflow_sig": "s1"})
    seed("L1:b", gen={"workflow_sig": "s1"})
    seed("L1:c", gen={"workflow_sig": "s2"})
    seed("L1:q", gen={"workflow_sig": "s2"}, quarantined=True)
    seed("L1:n")
    rows = (await client.get("/images/workflows")).json()
    assert rows == [
        {"workflow_sig": "s1", "count": 2},
        {"workflow_sig": "s2", "count": 1},
    ]
    rows = (await client.get("/images/workflows", params={"quarantined": 1})).json()
    assert rows == [{"workflow_sig": "s2", "count": 1}]


async def test_model_filter(client, seed):
    seed("L1:a", gen={"model": "sdxl", "workflow_sig": "s"})
    seed("L1:b", gen={"model": "pony", "workflow_sig": "s"})
    assert await _ids(client, model="sdxl") == ["L1:a"]


async def test_pterms_all_vs_in(client, seed):
    seed("L1:a", gen={"prompt_terms": ["masterpiece", "1girl"]})
    seed("L1:b", gen={"prompt_terms": ["masterpiece"]})
    # $all (and): must carry every term.
    assert await _ids(client, pterms=["masterpiece", "1girl"], plogic="and") == ["L1:a"]
    # $in (or): any term.
    assert set(await _ids(client, pterms=["masterpiece", "1girl"], plogic="or")) == {
        "L1:a",
        "L1:b",
    }


async def test_cursor_pagination_walks_every_row_once_in_order(client, seed):
    ids = [f"L1:{i:03d}" for i in range(25)]
    # Ties on mtime (pairs share one) must still page by _id without gaps.
    mtimes = {i: 1000.5 + n // 2 for n, i in enumerate(ids)}
    for i in ids:
        seed(i, mtime=mtimes[i])
    expected = sorted(ids, key=lambda i: (mtimes[i], i), reverse=True)

    seen = []
    cursor = None
    while True:
        params = {"limit": 10}
        if cursor:
            params["cursor"] = cursor
        resp = await client.get("/images", params=params)
        page = resp.json()
        if not page:
            break
        seen.extend(it["_id"] for it in page)
        cursor = resp.headers.get("X-Next-Cursor")
        if cursor is None:  # a short page is the last
            assert len(page) < 10
            break

    assert seen == expected  # each row once, stable desc order across pages


async def test_workflow_filters_by_family_and_version(client, seed):
    import sqlalchemy as sa

    from moire.database import db
    from moire.database import schema as t

    # Family W has two versions (s1, s2); s3 belongs to another family.
    seed("L1:a", gen={"workflow_sig": "s1"})
    seed("L1:b", gen={"workflow_sig": "s1"})
    seed("L1:c", gen={"workflow_sig": "s2"})
    seed("L1:d", gen={"workflow_sig": "s3"})
    seed("L1:e")
    with db.sync_tx() as conn:
        for image_id, sig, wid in [
            ("L1:b", "s1", "W"),  # s1's sample (newest id)
            ("L1:c", "s2", "W"),
            ("L1:d", "s3", "X"),
        ]:
            conn.execute(
                sa.insert(t.image_gen_raw).values(
                    _id=image_id,
                    library_id="L1",
                    workflow_sig=sig,
                    raw={"workflow": {"id": wid, "nodes": []}},
                )
            )

    assert await _ids(client, workflow="W") == ["L1:c", "L1:b", "L1:a"]
    assert await _ids(client, workflow="X") == ["L1:d"]
    assert await _ids(client, workflow="nope") == []
    assert await _ids(client, workflow_sig="s1") == ["L1:b", "L1:a"]
    groups = (await client.get("/images/groups", params={"workflow": "W"})).json()
    assert {g["_id"] for g in groups} == {"L1:a", "L1:b", "L1:c"}
    # "Select all" answers with the same images, the family expanded too
    got = (await client.get("/images/ids", params={"workflow": "W"})).json()
    assert got == {"ids": ["L1:c", "L1:b", "L1:a"], "truncated": False}


async def test_select_all_follows_the_feed_filter(client, seed, monkeypatch):
    from moire.api import images

    seed("L1:a", tags=("cat",), gen={"group_id": "g1"})
    seed("L1:b", tags=("cat",), gen={"group_id": "g1"})
    seed("L1:c", tags=("cat",), quarantined=True)
    seed("L1:d", tags=("dog",))

    async def ids(**params):
        return (await client.get("/images/ids", params=params)).json()

    # batches don't matter: images, not batch representatives
    assert sorted((await ids(q="cat"))["ids"]) == ["L1:a", "L1:b"]
    assert (await ids(q="cat", quarantined=1))["ids"] == ["L1:c"]
    assert (await client.get("/images/ids", params={"q": "(bogus"})).status_code == 422
    monkeypatch.setattr(images, "SELECT_ALL_CAP", 1)
    capped = await ids(q="cat")
    assert len(capped["ids"]) == 1 and capped["truncated"] is True


@pytest.mark.parametrize(
    "sort,expected",
    [
        ("newest", ["L1:c", "L1:b", "L1:a", "L1:d"]),
        ("oldest", ["L1:d", "L1:a", "L1:b", "L1:c"]),
        # Best score first; equal scores newest first; unscored last.
        ("top", ["L1:a", "L1:c", "L1:b", "L1:d"]),
    ],
)
async def test_sorts_page_without_gaps(client, seed, sort, expected):
    seed("L1:a", mtime=100, score=5)
    seed("L1:b", mtime=200, score=3)
    seed("L1:c", mtime=300, score=3)
    seed("L1:d")  # no mtime, no score

    seen, cursor = [], None
    while True:
        params = {"limit": 1, "sort": sort}
        if cursor:
            params["cursor"] = cursor
        resp = await client.get("/images", params=params)
        page = resp.json()
        if not page:
            assert "X-Next-Cursor" not in resp.headers
            break
        seen.extend(it["_id"] for it in page)
        cursor = resp.headers["X-Next-Cursor"]
    assert seen == expected

    groups = (await client.get("/images/groups", params={"sort": sort})).json()
    assert [g["_id"] for g in groups] == expected


async def test_unknown_sort_is_rejected(client):
    assert (await client.get("/images", params={"sort": "random"})).status_code == 422


async def test_rare_filter_by_ids_matches_the_full_walk(client, seed, monkeypatch):
    """A rare tag group or prompt term drives the query by id
    (`_drive_by_rarest`); it must return exactly what the plain walk does,
    page by page, whatever else the filter holds."""
    from moire.services.images import feed as image_feed

    for i in range(12):
        tags = (
            ["common"] + (["rare"] if i % 4 == 0 else []) + (["mid"] if i % 2 else [])
        )
        seed(
            f"L1:{i:02d}",
            tags=tuple(tags),
            mtime=1000 + (i % 5),
            score=i % 3,
            gen={"prompt_terms": ["sky"] + (["rareterm"] if i % 3 == 0 else [])},
        )
    seed("L1:q", tags=("rare",), quarantined=True)

    async def walk(**params):
        out, cursor = [], None
        while True:
            q = {**params, "limit": 2, **({"cursor": cursor} if cursor else {})}
            resp = await client.get("/images", params=q)
            assert resp.status_code == 200, resp.text
            page = [it["_id"] for it in resp.json()]
            if not page:
                return out
            out += page
            cursor = resp.headers.get("X-Next-Cursor")
            if not cursor:
                return out

    filters = [
        {"tags": ["rare"]},
        {"tags": ["rare", "common"]},
        {"tags": ["rare", "mid"], "logic": "or"},
        {"tags": ["any:rare"]},
        {"pterms": ["rareterm"]},
        {"pterms": ["rareterm", "sky"], "tags": ["mid"]},
        {"tags": ["rare"], "sort": "top"},
        {"tags": ["rare"], "sort": "oldest"},
    ]

    async def all_ids(**params):
        return (await client.get("/images/ids", params=params)).json()["ids"]

    driven = [await walk(**f) for f in filters]
    driven_ids = [await all_ids(**f) for f in filters]
    monkeypatch.setattr(
        image_feed, "_rare_cap", lambda *a, **k: -1
    )  # never drive by id
    walked = [await walk(**f) for f in filters]
    walked_ids = [await all_ids(**f) for f in filters]
    assert driven == walked
    assert driven_ids == walked_ids
    assert all(driven_ids[:6])
    assert all(driven[:6])  # every filter matched something


def test_rare_cap_scales_with_the_library():
    from moire.services.images.feed import _rare_cap

    assert _rare_cap(0, all_rows=False) == 300
    assert _rare_cap(3_900, all_rows=False) == 437
    # 30k: past the old fixed 300, short of where the walk wins (~1700)
    assert 301 < _rare_cap(30_000, all_rows=False) < 1700
    # a full id list reads every match: the id path holds far longer
    assert _rare_cap(30_000, all_rows=True) == 10_000
    assert _rare_cap(30_000, all_rows=True) > _rare_cap(30_000, all_rows=False)


def _gen_batch(
    conn, outputs: list[str], *, test: bool = False, generator: str = "builtin"
) -> int:
    """A Generation batch whose one request returned ``outputs``."""
    bid = conn.execute(
        sa.insert(t.generation_batches).values(
            name="b",
            generator_id=generator,
            inputs={"test": {"generator": "x"}} if test else {},
            state="done",
        )
    ).inserted_primary_key[0]
    rid = conn.execute(
        sa.insert(t.generation_requests).values(batch_id=bid, idx=0, state="done")
    ).inserted_primary_key[0]
    for i, image_id in enumerate(outputs):
        conn.execute(
            sa.insert(t.generation_outputs).values(
                request_id=rid, idx=i, filename=image_id, image_id=image_id
            )
        )
    return bid


async def test_gen_batch_is_one_queue_press_not_the_prompt_group(client, seed):
    # Two presses of Queue the grouped view holds as one group (as stored
    # here): each batch is only its own images.
    gen = {"prompt": "1girl", "workflow_sig": "s", "group_id": "g"}
    seed("OUT:a.png", gen={**gen, "model": "one"}, mtime=1)
    seed("OUT:b.png", gen={**gen, "model": "one"}, mtime=2)
    seed("OUT:c.png", gen={**gen, "model": "two"}, mtime=3)
    with db.sync_tx() as conn:
        first = _gen_batch(conn, ["OUT:a.png", "OUT:b.png"])
        second = _gen_batch(conn, ["OUT:c.png", "OUT:not-scanned-yet.png"])
    assert await _ids(client, group_id="g") == ["OUT:c.png", "OUT:b.png", "OUT:a.png"]
    assert await _ids(client, gen_batch=first) == ["OUT:b.png", "OUT:a.png"]
    assert await _ids(client, gen_batch=second) == ["OUT:c.png"]
    assert await _ids(client, gen_batch=second + 1) == []
    # Every route that takes the gallery filter honours it.
    got = (await client.get("/images/ids", params={"gen_batch": first})).json()
    assert sorted(got["ids"]) == ["OUT:a.png", "OUT:b.png"]
    assert (await client.get("/images", params={"gen_batch": "x"})).status_code == 422
    # The image's own doc names its batch, for the viewer's strip.
    detail = lambda i: client.get(f"/images/{i}")  # noqa: E731
    assert (await detail("OUT:c.png")).json()["gen_batch"] == second
    assert (await detail("OUT:a.png")).json()["gen_batch"] == first
    seed("L1:mine.png", gen=gen)
    assert (await detail("L1:mine.png")).json()["gen_batch"] is None
    # With other filters too: the batch drives, they still narrow it.
    seed("OUT:d.png", tags=("cat",), gen=gen, mtime=4)
    seed("OUT:e.png", gen=gen, mtime=5)
    with db.sync_tx() as conn:
        third = _gen_batch(conn, ["OUT:d.png", "OUT:e.png"])
    assert await _ids(client, gen_batch=third, q="cat") == ["OUT:d.png"]
    groups = (await client.get("/images/groups", params={"gen_batch": third})).json()
    assert [(g["_id"], g["group_count"]) for g in groups] == [("OUT:e.png", 2)]


async def test_generator_filter_matches_a_tags_workflow_counts(client, seed):
    # One signature, three makers: two Generators and something outside Moiré.
    gen = {"prompt": "x", "workflow_sig": "s"}
    for name in ("a", "b", "c", "again"):
        seed(f"OUT:{name}.png", tags=("cat",), gen=gen)
    seed("L1:mine.png", tags=("cat",), gen=gen)
    with db.sync_tx() as conn:
        _gen_batch(conn, ["OUT:a.png", "OUT:b.png", "OUT:again.png"], generator="one")
        # A path returned again belongs to the newest request alone.
        _gen_batch(conn, ["OUT:c.png", "OUT:again.png"], generator="two")
    rows = (await client.get("/tags/detail", params={"tag": "any:cat"})).json()
    counts = {r["generator"]: r["count"] for r in rows["workflows"]}
    assert counts == {"one": 2, "two": 2, None: 1}
    assert set(await _ids(client, generator="one")) == {"OUT:a.png", "OUT:b.png"}
    assert set(await _ids(client, generator="two")) == {"OUT:c.png", "OUT:again.png"}
    assert await _ids(client, generator="gone") == []


async def test_a_test_run_is_no_batch(client, seed):
    # Hidden from the Generations page, so neither strip nor filter shows it.
    seed("OUT:t.png", gen={"prompt": "x", "group_id": "g"})
    with db.sync_tx() as conn:
        bid = _gen_batch(conn, ["OUT:t.png"], test=True)
    assert (await client.get("/images/OUT:t.png")).json()["gen_batch"] is None
    assert await _ids(client, gen_batch=bid) == []


async def test_score_filter(client, seed):
    seed("L1:none", score=0)
    seed("L1:null", score=None)
    seed("L1:three", score=3)
    seed("L1:five", score=5)

    async def ids(**params):
        resp = await client.get("/images", params=params)
        assert resp.status_code == 200, resp.text
        return {r["_id"] for r in resp.json()}

    assert await ids(min_score=4) == {"L1:five"}
    assert await ids(min_score=3) == {"L1:three", "L1:five"}
    assert await ids(unscored=1) == {"L1:none", "L1:null"}
    for bad in ({"min_score": 0}, {"min_score": 6}, {"min_score": 4, "unscored": 1}):
        assert (await client.get("/images", params=bad)).status_code == 422


async def test_name_filter_matches_the_path_inside_the_library(client, seed):
    seed("L1:out/ComfyUI_00123_.png", library_id="L1")
    seed("L1:out/other.png", library_id="L1")
    seed("L1:keep/comfyui_00999_.png", library_id="L1")
    # `_` and space are one, case is ignored, every term must match.
    assert set(await _ids(client, q='file:"comfyui 001"')) == {
        "L1:out/ComfyUI_00123_.png"
    }
    assert set(await _ids(client, q="file:comfyui")) == {
        "L1:out/ComfyUI_00123_.png",
        "L1:keep/comfyui_00999_.png",
    }
    assert await _ids(client, q="file:comfyui file:keep/") == [
        "L1:keep/comfyui_00999_.png"
    ]
    # The library id itself is not part of the name.
    assert await _ids(client, q="file:L1") == []


async def test_tag_match_finds_tags_holding_the_text_from_any_source(client, seed):
    seed("L1:a", tags=("cherry_blossom",))
    seed("L1:b", tags=("manual:cherry_pie",))
    seed("L1:c", tags=("prompt:blossom_tree",))
    seed("L1:d", tags=("dog",))
    assert set(await _ids(client, q="*cherry*")) == {"L1:a", "L1:b"}
    assert set(await _ids(client, q="*blossom*")) == {"L1:a", "L1:c"}
    # `*` anchors: a prefix only, spaces spelled as underscores.
    assert set(await _ids(client, q="blossom*")) == {"L1:c"}
    assert set(await _ids(client, q="*y_blossom")) == {"L1:a"}
    # Each pattern is its own term; a pattern matching nothing, nothing.
    assert await _ids(client, q="*cherry* *blossom*") == ["L1:a"]
    assert await _ids(client, q="*zzz*") == []
    # A quoted star is a literal tag, not a pattern.
    assert await _ids(client, q='"*cherry*"') == []


async def test_tag_match_needs_two_letters(client, seed):
    resp = await client.get("/images", params={"q": "*a*"})
    assert resp.status_code == 422


async def test_character_filter_matches_any_of_its_names(client, seed, monkeypatch):
    from moire.services.characters import pages

    async def names_of(base):
        if base in ("hero_(series)", "hero"):
            return "hero_(series)", ["hero_(series)", "hero"], True
        return base, [base], False

    monkeypatch.setattr(pages, "names_of", names_of)
    seed("L1:a", tags=("hero_(series)",))
    seed("L1:b", tags=("manual:hero",))
    seed("L1:c", tags=("dog",))
    seed("L1:d", tags=("hero", "dog"))
    assert set(await _ids(client, q="char:hero_(series)")) == {
        "L1:a",
        "L1:b",
        "L1:d",
    }
    # Beside a tag, both must hold.
    assert await _ids(client, q="char:hero dog") == ["L1:d"]
    # Not a character: just that name.
    assert set(await _ids(client, q="char:dog")) == {"L1:c", "L1:d"}
    # NOT a character is none of its names: the canonical tag and the alias.
    assert await _ids(client, q="-char:hero_(series)") == ["L1:c"]


async def test_character_filter_ignores_case(client, seed):
    seed("L1:a", tags=("hu_tao",))
    assert await _ids(client, q='char:"Hu Tao"') == ["L1:a"]


@pytest.mark.parametrize("path", ["/images", "/images/ids", "/images/random"])
async def test_bad_search_terms_are_422_on_every_feed_route(client, seed, path):
    for params in ({"q": "file:__"}, {"q": "a*"}, {"q": "(a"}, {"q": "outfit:nope"}):
        resp = await client.get(path, params=params)
        assert resp.status_code == 422, (path, params, resp.text)


def _lora(image_id: str, name: str) -> None:
    with db.sync_tx() as conn:
        conn.execute(
            sa.insert(t.image_loras).values(image_id=image_id, name=name, strength=1)
        )


async def test_or_spans_every_kind_of_search_term(client, seed):
    """Under OR an image matching any one term shows: a tag, a pattern or a
    lora alike. The tag is rare, so it would drive the query by its ids if
    it were ANDed in; it isn't, so the lora's image stays."""
    seed("L1:tag", tags=("lake",))
    seed("L1:pattern", tags=("cherry_blossom",))
    seed("L1:lora")
    seed("L1:none", tags=("forest",))
    _lora("L1:lora", "style")
    assert set(await _ids(client, q="lake or *blossom* or lora:style")) == {
        "L1:tag",
        "L1:pattern",
        "L1:lora",
    }
    # AND needs every one: no image has them all.
    assert await _ids(client, q="lake *blossom* lora:style") == []


async def test_or_keeps_the_rest_of_the_filter(client, seed):
    """The library and the other filters still narrow an OR search."""
    seed("L1:tag", tags=("lake",))
    seed("L2:tag", library_id="L2", tags=("lake",))
    seed("L2:lora", library_id="L2")
    _lora("L2:lora", "style")
    q = "lake or lora:style"
    assert set(await _ids(client, q=q)) == {"L1:tag", "L2:tag", "L2:lora"}
    assert set(await _ids(client, q=q, library_id="L2")) == {"L2:tag", "L2:lora"}


async def test_brackets_and_not(client, seed):
    seed("L1:a", tags=("furina", "black_tuxedo"))
    seed("L1:b", tags=("furina", "suit", "hat"))
    seed("L1:c", tags=("furina", "suit"))
    seed("L1:d", tags=("suit",))
    assert await _ids(
        client, q="furina (black_tuxedo or suit) -hat", sort="oldest"
    ) == [
        "L1:a",
        "L1:c",
    ]
    # AND binds tighter than OR.
    assert set(await _ids(client, q="furina black_tuxedo or suit")) == {
        "L1:a",
        "L1:b",
        "L1:c",
        "L1:d",
    }
    # NOT alone: everything without it.
    assert set(await _ids(client, q="-furina")) == {"L1:d"}
    assert set(await _ids(client, q="-(suit or hat)")) == {"L1:a"}


async def test_not_keeps_images_a_term_cannot_be_read_on(client, seed):
    """A prompt test on an image with no prompt is NULL in SQL; under NOT it
    must read as "doesn't hold", so the image stays."""
    seed("L1:lake", gen={"prompt": "a lake at dawn"})
    seed("L1:other", gen={"prompt": "a forest"})
    seed("L1:none")
    assert set(await _ids(client, q="-in-prompt:lake")) == {"L1:other", "L1:none"}
    assert await _ids(client, q="in-prompt:lake") == ["L1:lake"]


async def test_a_term_under_or_or_not_never_drives(client, seed, monkeypatch):
    """Only a term every match carries may drive the query by its ids."""
    from moire.services.images import feed as image_feed

    monkeypatch.setattr(image_feed, "_rare_cap", lambda n, all_rows: 10_000)
    seed("L1:rare_a", tags=("rare", "a"))
    seed("L1:rare", tags=("rare",))
    seed("L1:b", tags=("b",))
    seed("L1:none")
    assert set(await _ids(client, q="rare (a or -b)")) == {"L1:rare_a", "L1:rare"}
    assert set(await _ids(client, q="(rare a) or -b")) == {
        "L1:rare_a",
        "L1:rare",
        "L1:none",
    }


async def test_the_driver_backs_off_near_the_bind_limit(client, seed, monkeypatch):
    """The id list counts against SQLite's bound-value limit beside the
    query's own values; past the budget the query walks instead, same rows."""
    from moire.services.images import feed as image_feed

    seed("L1:a", tags=("rare", "x"))
    seed("L1:b", tags=("rare",))
    monkeypatch.setattr(image_feed, "_rare_cap", lambda n, all_rows: 10_000)
    f = image_feed.FeedFilter(q="rare x")
    async with db.async_conn() as conn:
        assert (await image_feed._resolved(conn, f)).driver_ids is not None
        monkeypatch.setattr(image_feed, "_BIND_BUDGET", 1)
        assert (await image_feed._resolved(conn, f)).driver_ids is None
    assert await _ids(client, q="rare x") == ["L1:a"]


async def test_the_grouped_view_counts_the_id_list_twice(seed, monkeypatch):
    """The grouped view renders the WHERE twice (`_group_head`), the id list
    with it, so its driver backs off at half the budget."""
    from moire.services.images import feed as image_feed

    seed("L1:a", tags=("rare", "x"))
    seed("L1:b", tags=("rare", "x"))
    monkeypatch.setattr(image_feed, "_rare_cap", lambda n, all_rows: 10_000)
    # "rare x" renders 6 tag ids (12 counted): 26 leaves 14 ids for the
    # feed, 1 for the grouped view (each group has 2).
    monkeypatch.setattr(image_feed, "_BIND_BUDGET", 26)
    f = image_feed.FeedFilter(q="rare x")
    async with db.async_conn() as conn:
        assert (await image_feed._resolved(conn, f)).driver_ids is not None
        assert (await image_feed._resolved(conn, f, grouped=True)).driver_ids is None


async def test_a_quoted_value_is_a_name_not_a_tag_id(client, seed):
    """`ai:"prompt:x"` is an AI tag spelled `prompt:x`, not the prompt tag."""
    seed("L1:p", tags=("prompt:blue_hair",))
    seed("L1:m", tags=("manual:blue_hair",))
    assert await _ids(client, q='ai:"prompt:blue_hair"') == []
    assert await _ids(client, q='"manual:blue_hair"') == []
    assert await _ids(client, q="manual:blue_hair") == ["L1:m"]
    assert set(await _ids(client, q="blue_hair")) == {"L1:p", "L1:m"}


async def test_library_and_model_are_not_query_terms(client, seed):
    for q in ("library:L1", "cat or model:x", "-workflow:y"):
        assert (await client.get("/images", params={"q": q})).status_code == 422


async def test_match_all_still_drives_by_a_rare_tag(client, seed):
    """Match all across kinds: the tag and the lora both hold."""
    seed("L1:both", tags=("lake",))
    seed("L1:tag", tags=("lake",))
    seed("L1:lora")
    _lora("L1:both", "style")
    _lora("L1:lora", "style")
    assert await _ids(client, q="lake lora:style") == ["L1:both"]


async def test_level_term_matches_the_level_the_filter_reads(client, seed, monkeypatch):
    """`level:` tests the image's level: a rating picked by hand settles it,
    else the AI's; `unknown` is an image with none yet. It combines like any
    term, and the sensitivity filter still caps what shows."""
    from moire.services.tags import sensitivity_filter

    seed("L1:g", rating="general")
    seed("L1:s", rating="sensitive")
    seed("L1:q", rating="questionable", rating_manual=True)
    seed("L1:none")
    assert await _ids(client, q="level:sensitive") == ["L1:s"]
    assert await _ids(client, q="level:Questionable") == ["L1:q"]
    assert await _ids(client, q="level:unknown") == ["L1:none"]
    assert set(await _ids(client, q="level:general or level:sensitive")) == {
        "L1:g",
        "L1:s",
    }
    # NOT keeps the unknown image: it has no level to be general.
    assert set(await _ids(client, q="-level:general")) == {
        "L1:s",
        "L1:q",
        "L1:none",
    }
    monkeypatch.setattr(sensitivity_filter, "_max", 1)
    assert set(await _ids(client, q="-level:general")) == {"L1:s"}
    assert await _ids(client, q="level:questionable") == []


async def test_a_level_term_names_a_level(client, seed):
    resp = await client.get("/images", params={"q": "level:spicy"})
    assert resp.status_code == 422
    assert "bad_level" in resp.text
