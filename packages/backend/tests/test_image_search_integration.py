"""Ctrl/Cmd+K image search: by file name, inside the library, hidden images out."""

from __future__ import annotations

import pytest

from moire.services.images import search as image_search
from moire.services.tags import sensitivity as tag_sensitivity


@pytest.fixture(autouse=True)
def shipped_levels():
    tag_sensitivity.ship_for_tests({"level_three_tag": 3})


async def _search(client, q, **params):
    resp = await client.get("/images/search", params={"q": q, **params})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def test_finds_by_name_with_underscores_as_spaces(client, seed):
    seed("L1:out/ComfyUI_00123_.png", mtime=1)
    seed("L1:out/ComfyUI_00456_.png", mtime=2)
    seed("L1:other/portrait.png", mtime=3)

    rows = await _search(client, "comfyui 00123")
    assert [r["_id"] for r in rows] == ["L1:out/ComfyUI_00123_.png"]
    assert rows[0]["name"] == "ComfyUI_00123_.png"
    assert rows[0]["folder"] == "out"
    assert rows[0]["thumb_url"].startswith("/api/v1/images/")
    assert "thumb_key" not in rows[0]

    # A typed underscore reads as a space; a `%` is literal, not a LIKE wildcard.
    assert {r["_id"] for r in await _search(client, "ComfyUI_")} == {
        "L1:out/ComfyUI_00123_.png",
        "L1:out/ComfyUI_00456_.png",
    }
    assert await _search(client, "%") == []


async def test_name_hits_rank_before_folder_hits(client, seed):
    # Newest first would put the folder-only hit on top.
    seed("L1:sunset/a.png", mtime=3)
    seed("L1:misc/sunset_beach.png", mtime=2)
    seed("L1:misc/beach_sunset.png", mtime=1)

    rows = await _search(client, "sunset")
    assert [r["_id"] for r in rows] == [
        "L1:misc/sunset_beach.png",
        "L1:misc/beach_sunset.png",
        "L1:sunset/a.png",
    ]


async def test_library_id_does_not_match(client, seed):
    seed("library42:x.png", library_id="library42")
    assert await _search(client, "library42") == []


async def test_hidden_images_are_left_out(client, seed):
    seed("L1:keep_general.png", tags=("1girl",), rating="general")
    seed("L1:keep_explicit.png", tags=("1girl", "prompt:level_three_tag"))
    seed("L1:keep_quarantined.png", tags=("1girl",), rating="general", quarantined=True)
    resp = await client.post("/sensitivity", json={"max_level": "sensitive"})
    assert resp.status_code == 200, resp.text

    assert [r["_id"] for r in await _search(client, "keep")] == ["L1:keep_general.png"]


async def test_limit_and_blank_query(client, seed):
    for i in range(5):
        seed(f"L1:img_{i}.png", mtime=i)
    assert len(await _search(client, "img", limit=2)) == 2
    assert await _search(client, "   ") == []
    assert (await client.get("/images/search", params={"q": ""})).status_code == 422


async def test_the_id_prefilter_changes_no_result(client, seed, monkeypatch):
    # The rough `_id` LIKE only skips rows; with it matching everything (the
    # old query) every search answers the same.
    paths = [
        ("L1", "out\\Sub_Dir/ComfyUI_00123_.png"),
        ("L1", "out/comfyui 00123 .png"),
        ("L1", "a%b^c_d.png"),
        ("L1", "Café/Été_1.png"),
        ("L1", "MiXeD/CaSe__Two.png"),
        ("lib_sunset", "x/plain.png"),
        ("lib_sunset", "sunset/a.png"),
        ("L2", "hidden_sunset.png"),
    ]
    for i, (lib, rel) in enumerate(paths):
        seed(f"{lib}:{rel}", library_id=lib, mtime=i, quarantined=lib == "L2")
    needles = [
        "comfyui 00123",
        "ComfyUI_",
        "sub dir/comfy",
        "out/sub",
        "out\\sub",
        "%",
        "a%b",
        "b^c",
        "c d",
        "café",
        "CAFÉ",
        "été 1",
        "mixed/case  two",
        "case two",
        "sunset",
        "lib sunset",
        "plain",
        "zzqx",
        "/",
        " ",
        "png",
    ]
    new = {n: await image_search.search(n, 50) for n in needles}
    monkeypatch.setattr(image_search, "_rough", lambda needle: "%")
    old = {n: await image_search.search(n, 50) for n in needles}
    assert new == old
    assert new["comfyui 00123"] and new["sunset"] and new["café"]


def test_normalize():
    assert image_search.normalize("  A__B\\c  ") == "a b/c"


# --- Prompt text -------------------------------------------------------------


async def _prompts(client, q, **params):
    resp = await client.get("/images/prompt-search", params={"q": q, **params})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def test_prompt_search_finds_text_with_the_part_around_it(client, seed):
    seed("L1:a", mtime=1, gen={"prompt": "a quiet lake at dawn, soft light"})
    seed("L1:b", mtime=2, gen={"prompt": "Mountain_lake, morning"})
    seed("L1:c", mtime=3, gen={"prompt": "forest path"})
    seed("L1:d", mtime=4)
    rows = await _prompts(client, "lake")
    # Newest first, each with its prompt around the match.
    assert [r["_id"] for r in rows] == ["L1:b", "L1:a"]
    assert rows[1]["snippet"] == "a quiet lake at dawn, soft light"
    # An underscore is a space, either side; case doesn't matter.
    assert [r["_id"] for r in await _prompts(client, "MOUNTAIN LAKE")] == ["L1:b"]
    assert [r["_id"] for r in await _prompts(client, "quiet_lake")] == ["L1:a"]
    assert await _prompts(client, "%") == []
    assert [r["_id"] for r in await _prompts(client, "lake", limit=1)] == ["L1:b"]


async def test_prompt_search_leaves_hidden_images_out(client, seed):
    seed("L1:general", tags=("1girl",), rating="general", gen={"prompt": "lake"})
    seed("L1:three", tags=("level_three_tag",), gen={"prompt": "lake"})
    seed(
        "L1:quarantined",
        tags=("1girl",),
        rating="general",
        quarantined=True,
        gen={"prompt": "lake"},
    )
    resp = await client.post("/sensitivity", json={"max_level": "sensitive"})
    assert resp.status_code == 200, resp.text
    assert [r["_id"] for r in await _prompts(client, "lake")] == ["L1:general"]


async def test_the_ptext_filter_matches_what_the_prompt_search_finds(client, seed):
    seed("L1:a", gen={"prompt": "a quiet lake at dawn"})
    seed("L1:b", gen={"prompt": "quiet forest"})
    seed("L1:c", tags=("lake",))

    async def ids(**params):
        resp = await client.get("/images", params=params)
        assert resp.status_code == 200, resp.text
        return {r["_id"] for r in resp.json()}

    assert await ids(q='in-prompt:"quiet lake"') == {"L1:a"}
    # Each must hold, or any one under Match any (beside a tag, too).
    assert await ids(q="in-prompt:quiet in-prompt:forest") == {"L1:b"}
    assert await ids(q="in-prompt:forest or lake") == {"L1:b", "L1:c"}
    assert (
        await client.get("/images", params={"q": 'in-prompt:"  "'})
    ).status_code == 422


def test_snippet_cuts_at_word_gaps():
    prompt = (
        "masterpiece, best quality, " * 3
        + "a quiet lake at dawn, "
        + "soft light, " * 6
    )
    out = image_search.snippet(prompt, "quiet lake")
    assert out.startswith("…") and out.endswith("…")
    assert "a quiet lake at dawn" in out
    assert len(out) <= 30 + len("quiet lake") + 50 + 2


async def test_prompt_search_folds_case_as_sqlite_does_and_spacing(client, seed):
    """ASCII case either way; any other letter as typed (SQLite's lower and
    LIKE fold ASCII only, so both sides agree). A line break or a run of
    spaces in the prompt reads as one space."""
    seed("L1:a", gen={"prompt": "Ève au lac"})
    seed("L1:b", gen={"prompt": "quiet\n  lake,\tsoft"})
    assert [r["_id"] for r in await _prompts(client, "ève AU")] == []
    assert [r["_id"] for r in await _prompts(client, "Ève AU")] == ["L1:a"]
    rows = await _prompts(client, "quiet lake, soft")
    assert [r["_id"] for r in rows] == ["L1:b"]
    assert rows[0]["snippet"] == "quiet lake, soft"


async def test_prompt_search_follows_the_quarantined_view(client, seed):
    seed("L1:shown", gen={"prompt": "lake"})
    seed("L1:quarantined", quarantined=True, gen={"prompt": "lake"})
    assert [r["_id"] for r in await _prompts(client, "lake")] == ["L1:shown"]
    rows = await _prompts(client, "lake", quarantined=1)
    assert [r["_id"] for r in rows] == ["L1:quarantined"]


async def test_an_underscore_only_ptext_is_422(client, seed):
    assert (
        await client.get("/images", params={"q": "in-prompt:__"})
    ).status_code == 422
