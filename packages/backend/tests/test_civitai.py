"""CivitAI: what shows of its answers, which version an installed file is, and
that nothing is asked while it is off. CivitAI is never called: ``client.fetch``
is replaced."""

from __future__ import annotations

import time

import pytest
import pytest_asyncio
import sqlalchemy as sa

from moire.database import schema as t
from moire.database.db import sync_tx
from moire.services.civitai import client as cc, links, recipe, shape
from moire.services.generate import lora_presets, lora_words
from moire.services.generate.sampler_names import comfy_sampler
from moire.services.metadata.model_names import saved_version
from moire.services.tags import sensitivity_filter

IMG = "https://image.civitai.com/x/{}/original=true/{}.jpeg"


def picture(n, level=1, w=800, h=1200, kind="image"):
    url = IMG.format(n, n)
    return {"url": url, "nsfwLevel": level, "width": w, "height": h, "type": kind}


def version(vid, name="v1", base="Illustrious", images=None, model=None, **more):
    return {
        "id": vid,
        "name": name,
        "baseModel": base,
        "images": [picture(vid)] if images is None else images,
        "files": [{"primary": True, "sizeKB": 1024, "name": "x.safetensors"}],
        "stats": {"downloadCount": 5, "thumbsUpCount": 2},
        **({"model": model, "modelId": model["id"]} if model else {}),
        **more,
    }


def model(mid, name="Harbour Light", kind="LORA", versions=None, **more):
    return {
        "id": mid,
        "name": name,
        "type": kind,
        "creator": {"username": "maker", "image": None},
        "stats": {"downloadCount": 1200, "thumbsUpCount": 30, "commentCount": 4},
        "modelVersions": versions or [version(mid * 10)],
        **more,
    }


@pytest.fixture
def site(monkeypatch):
    """CivitAI's answers by path (anything else a 404), and what was asked."""
    state = {"answers": {}, "asked": [], "status": 200}

    async def fetch(path, params):
        state["asked"].append((path, params))
        if state["status"] != 200:
            return state["status"], None
        body = state["answers"].get(path)
        if callable(body):
            body = body(params)
        return (200, body) if body is not None else (404, {"error": "none"})

    monkeypatch.setattr(cc, "fetch", fetch)
    monkeypatch.setattr(links, "_failed_at", 0.0)
    cc.forget()
    yield state
    cc.forget()


@pytest_asyncio.fixture
async def on(client, site):
    assert (await client.put("/civitai", json={"enabled": True})).json()["enabled"]
    return client


def installed(*models, meta=None):
    with sync_tx() as conn:
        conn.execute(
            sa.insert(t.comfy_models),
            [{"kind": k, "name": n, "stem": n.rsplit(".", 1)[0]} for k, n in models],
        )
        for (kind, name), m in (meta or {}).items():
            conn.execute(
                sa.insert(t.model_files).values(
                    kind=kind, name=name, meta=m, read_at=time.time()
                )
            )


async def settled(client):
    """The links once CivitAI was asked about every file."""
    await client.get("/civitai/links")
    if links._task:
        await links._task
    return (await client.get("/civitai/links")).json()["links"]


def test_the_levels_follow_the_filter():
    assert [shape.mask_for(n) for n in (0, 1, 2, None)] == [1, 3, 7, 31]


def test_a_saved_files_version():
    assert saved_version("styles/civitai_2066663_Ink.safetensors") == 2066663
    assert saved_version("civitai_style.safetensors") is None
    assert saved_version("my_civitai_12_x.safetensors") is None


def test_base_models_by_our_names():
    assert shape.base_of("SDXL 1.0") == "SDXL"
    assert shape.base_of("Flux.1 D") == "Flux.1"
    assert shape.base_of("Some New One") == "Some New One"
    assert shape.base_of(None) is None


def test_an_image_address_at_a_width():
    assert "/width=450/" in shape.sized(IMG.format(1, 1), 450)
    assert "/original=true/" not in shape.sized(IMG.format(1, 1), 450)
    plain = "https://image.civitai.com/x/abc/1.jpeg"
    assert shape.sized(plain, 96) == "https://image.civitai.com/x/abc/width=96/1.jpeg"
    # Its cached form may carry more than the width.
    more = "https://image.civitai.com/x/abc/width=450,anim=false/1.jpeg"
    assert shape.sized(more, 96) == "https://image.civitai.com/x/abc/width=96/1.jpeg"


def test_a_tile_shows_only_what_may():
    m = model(1, versions=[version(10, images=[picture(1, 8), picture(2, 1)])])
    assert "/2.jpeg" in shape.tile(m, 1, (), {})["cover"]["url"]
    m = model(1, versions=[version(10, images=[picture(1, 8), picture(2, 0)])])
    assert shape.tile(m, 7, (), {})["cover"] is None
    m = model(1, versions=[version(10, images=[picture(1, kind="video")])])
    assert shape.tile(m, 31, (), {})["cover"] is None


def test_a_tile_is_of_the_wanted_base():
    m = model(
        1,
        versions=[version(11, "pony", "Pony"), version(10, "il", "Illustrious")],
    )
    got = shape.tile(m, 31, ("Illustrious",), {11: "a.safetensors"})
    assert "/10.jpeg" in got["cover"]["url"]
    assert got["have"] == "pony"
    assert shape.tile(m, 31, ("Anima",), {}) is None


def test_a_description_keeps_no_html_of_its_own():
    got = shape.tree(
        '<h2 id="x">Use</h2><p><span style="color:red">Steps <strong>20</strong></span>'
        "</p><p>&nbsp;</p><script>alert(1)</script>"
        '<p><a href="javascript:alert(1)">bad</a> <a href="/models/3">in</a>'
        '<img src="https://x.test/a.png" onerror="alert(1)"></p>'
    )
    assert got == [
        {"tag": "h", "children": ["Use"]},
        {"tag": "p", "children": ["Steps ", {"tag": "strong", "children": ["20"]}]},
        {
            "tag": "p",
            "children": [
                "bad",
                " ",
                {
                    "tag": "a",
                    "href": "https://civitai.com/models/3",
                    "children": ["in"],
                },
            ],
        },
    ]
    assert shape.tree(None) == []


def test_what_an_image_was_made_with():
    by_id = {
        "civitaiResources": [
            {"type": "checkpoint", "modelVersionId": 7, "weight": 1},
            {"type": "lora", "modelVersionId": 8, "weight": 0.8},
        ],
        "resources": [{"name": "other", "type": "lora"}],
    }
    assert [
        (r["kind"], r["version_id"], r["weight"]) for r in shape.resources(by_id)
    ] == [
        ("checkpoint", 7, None),
        ("lora", 8, 0.8),
    ]
    by_name = {
        "Model": "harbour_v2",
        "resources": [{"name": "ink", "type": "lora", "weight": 0.6}],
    }
    assert [(r["kind"], r["name"]) for r in shape.resources(by_name)] == [
        ("checkpoint", "harbour_v2"),
        ("lora", "ink"),
    ]


def test_an_images_nested_settings():
    got = shape.image(
        {
            "id": 1,
            "url": IMG.format(1, 1),
            "browsingLevel": 1,
            "meta": {
                "id": 1,
                "meta": {"prompt": " fog ", "steps": "20", "cfgScale": 6.5},
            },
        },
        1,
        lambda text: [],
    )
    assert (got["prompt"], got["settings"]["steps"], got["settings"]["cfg"]) == (
        "fog",
        20,
        6.5,
    )
    assert (
        shape.image({"id": 1, "url": "u", "browsingLevel": 4}, 3, lambda t: []) is None
    )


def test_a_header_hash():
    full = "9676C4622AF2" + "0" * 52
    assert links.file_hash({"modelspec.hash_sha256": f"0x{full}"}) == "9676c4622af2"
    assert links.file_hash({"sshs_model_hash": "short"}) is None


@pytest.mark.asyncio
async def test_off_asks_nothing(client, site):
    installed(("lora", "civitai_70_ink.safetensors"))
    assert (await client.get("/civitai")).json() == {
        "enabled": False,
        "guess": False,
        "has_key": False,
    }
    assert (await client.get("/civitai/links")).json() == {
        "links": [],
        "unmatched": [],
        "matching": False,
    }
    for path in (
        "/models?kind=lora",
        "/models/1",
        "/images?version=1",
        "/versions?ids=1",
    ):
        assert (await client.get(f"/civitai{path}")).status_code == 409
    assert site["asked"] == []


@pytest.mark.asyncio
async def test_files_are_matched_once(on, site):
    digest = "ab" * 32
    installed(
        ("lora", "styles/civitai_70_ink.safetensors"),
        ("checkpoint", "harbour.safetensors"),
        ("lora", "gone.safetensors"),
        ("lora", "silent.safetensors"),
        meta={
            ("checkpoint", "harbour.safetensors"): {"modelspec.hash_sha256": digest},
            ("lora", "gone.safetensors"): {"sshs_model_hash": "cd" * 32},
        },
    )
    site["answers"] = {
        "/model-versions/70": version(
            70, base="Anima", model={"id": 7, "name": "Ink", "type": "LORA"}
        ),
        f"/model-versions/by-hash/{digest[:12]}": version(
            80, "v2", model={"id": 8, "name": "Harbour", "type": "Checkpoint"}
        ),
    }
    got = {
        x["key"]: (x["model_name"], x["version_id"], x["by"]) for x in await settled(on)
    }
    assert got == {
        "civitai_70_ink": ("Ink", 70, "name"),
        "harbour": ("Harbour", 80, "hash"),
    }
    asked = len(site["asked"])
    assert asked == 3
    await settled(on)
    assert len(site["asked"]) == asked
    # Its base model is CivitAI's, until the user says another.
    view = (await on.get("/generate/comfyui/profiles")).json()
    assert view["checkpoints"][0]["base"] == "Illustrious"
    ink = next(x for x in view["loras"] if x["stem"] == "civitai_70_ink")
    assert ink["bases"] == ["Anima"]
    patch = {"kind": "checkpoint", "name": "harbour", "patch": {"bases": ["NoobAI"]}}
    view = (await on.put("/generate/comfyui/profiles", json=patch)).json()
    assert view["checkpoints"][0]["base"] == "NoobAI"


@pytest.mark.asyncio
async def test_a_hash_of_another_kind_is_no_match(on, site):
    digest = "ab" * 32
    name = ("lora", "ink.safetensors")
    installed(name, meta={name: {"sshs_model_hash": digest}})
    site["answers"][f"/model-versions/by-hash/{digest[:12]}"] = version(
        80, model={"id": 8, "name": "Harbour", "type": "Checkpoint"}
    )
    assert await settled(on) == []


@pytest.mark.asyncio
async def test_out_of_reach_is_not_an_answer(on, site, monkeypatch):
    installed(("lora", "civitai_70_ink.safetensors"))
    site["status"] = 500
    assert await settled(on) == []
    assert len(site["asked"]) == 1  # not on every look
    site["status"] = 200
    site["answers"]["/model-versions/70"] = version(
        70, model={"id": 7, "name": "Ink", "type": "LORA"}
    )
    monkeypatch.setattr(links, "_failed_at", 0.0)
    assert len(await settled(on)) == 1


@pytest.mark.asyncio
async def test_the_users_word_on_a_file(on, site):
    installed(("lora", "ink.safetensors"))
    site["answers"] = {
        "/model-versions/70": version(
            70, model={"id": 7, "name": "Ink", "type": "LORA"}
        ),
        "/model-versions/80": version(
            80, model={"id": 8, "name": "Harbour", "type": "Checkpoint"}
        ),
    }

    async def put(**body):
        return await on.put(
            "/civitai/links", json={"kind": "lora", "name": "ink", **body}
        )

    r = await put(version_id=70)
    assert [x["model_name"] for x in r.json()["links"]] == ["Ink"]
    assert (await put(version_id=80)).status_code == 400
    assert (await put()).json()["links"] == []
    assert await settled(on) == []


@pytest.mark.asyncio
async def test_the_catalogue_follows_the_filter(on, site):
    installed(("lora", "civitai_20_b.safetensors"))
    site["answers"]["/models"] = {
        "items": [
            model(1, versions=[version(10, images=[picture(1, 8)])]),
            model(2, versions=[version(20, images=[picture(2, 1)])]),
        ],
        "metadata": {},
    }
    try:
        await sensitivity_filter.set_max_level("general")
        got = (await on.get("/civitai/models?kind=lora&base=SDXL")).json()
        assert got["items"] == []  # neither is of that base model
        got = (await on.get("/civitai/models?kind=lora&base=Illustrious")).json()
        assert [(i["id"], i["have"]) for i in got["items"]] == [(2, "v1")]
        params = site["asked"][-1][1]
        assert params["nsfw"] == "false"
        assert params["baseModels"] == ["Illustrious"]
        # Looked for by name, one with nothing to show is still listed.
        got = (await on.get("/civitai/models?kind=lora&q=harbour")).json()
        assert [i["cover"] is None for i in got["items"]] == [True, False]
        await sensitivity_filter.set_max_level(None)
        got = (await on.get("/civitai/models?kind=lora")).json()
        assert [i["id"] for i in got["items"]] == [1, 2]
        assert site["asked"][-1][1]["nsfw"] == "true"
    finally:
        sensitivity_filter.reset_for_tests()


@pytest.mark.asyncio
async def test_a_short_page_is_topped_up(on, site):
    def page(params):
        n = int(params.get("cursor") or 0)
        return {"items": [model(n + 1)], "metadata": {"nextCursor": n + 1}}

    site["answers"]["/models"] = page
    got = (await on.get("/civitai/models?kind=lora")).json()
    assert [i["id"] for i in got["items"]] == [1, 2, 3]
    assert got["cursor"] == "3"


@pytest.mark.asyncio
async def test_a_model_and_its_images(on, site):
    installed(("lora", "civitai_10_a.safetensors"))
    site["answers"] = {
        "/models/1": model(1, description="<p>Good for <b>fog</b></p>"),
        "/model-versions/10": version(
            10, model={"id": 1, "name": "Harbour Light", "type": "LORA"}
        ),
        "/images": {
            "items": [
                {"id": 5, "url": IMG.format(5, 5), "browsingLevel": 1, "meta": None}
            ],
            "metadata": {"nextCursor": "feed:1"},
        },
    }
    got = (await on.get("/civitai/models/1")).json()
    assert got["versions"][0]["file"] == "civitai_10_a.safetensors"
    assert got["description"][0]["tag"] == "p"
    got = (await on.get("/civitai/images?version=10")).json()
    assert (got["items"][0]["id"], got["cursor"]) == (5, "feed:1")
    await on.get("/civitai/images?version=10&by=lamp_maker")
    assert site["asked"][-1][1]["username"] == "lamp_maker"
    got = (await on.get("/civitai/versions?ids=10&ids=11")).json()
    assert list(got) == ["10"]
    assert got["10"]["file"] == "civitai_10_a.safetensors"
    assert (await on.get("/civitai/models/9")).status_code == 404
    site["status"] = 503
    assert (await on.get("/civitai/models/2")).status_code == 502


# -- An image as Generate starts from it ---------------------------------------


@pytest.mark.parametrize(
    "said, expected",
    [
        ("Euler a", ("euler_ancestral", None)),
        ("DPM++ 2M Karras", ("dpmpp_2m", "karras")),
        ("DPM++ 2M SDE SGM Uniform", ("dpmpp_2m_sde", "sgm_uniform")),
        ("euler_ancestral_normal", ("euler_ancestral", "normal")),
        ("dpmpp_2m", ("dpmpp_2m", None)),
    ],
)
def test_samplers_by_comfyuis_names(said, expected):
    assert comfy_sampler(said) == expected


def test_the_size_of_a_first_pass():
    assert recipe.base_size((832, 1216), 1664, 2432) == (832, 1216)
    assert recipe.base_size(None, 832, 1216) == (832, 1216)
    w, h = recipe.base_size(None, 1664, 2432)
    assert (w % 64, h % 64) == (0, 0) and w * h < 1_200_000
    assert recipe.base_size(None, None, None) is None


def test_an_embeddings_word_as_comfyui_loads_it():
    write = recipe.with_embedding
    file = "civitai_9_lazy_neg.safetensors"
    name = "embedding:civitai_9_lazy_neg"
    assert write("lowres, lazyneg, bad", ["lazyneg"], file) == f"lowres, {name}, bad"
    assert write("(embedding:lazyneg:1.2)", ["lazyneg"], file) == f"({name}:1.2)"
    assert write("lazynegative", ["lazyneg"], file) == "lazynegative"


def an_image(**more):
    return {
        "prompt": "1girl, harbour <lora:x:0.8>",
        "negative": "lowres",
        "width": 832,
        "height": 1216,
        "settings": {"sampler": "DPM++ 2M Karras", "steps": 24, "cfg": 5},
        "resources": [],
        **more,
    }


async def test_an_images_recipe(on, site):
    installed(
        ("checkpoint", "harbour_v8.safetensors"),
        ("sampler", "dpmpp_2m"),
        ("scheduler", "karras"),
    )
    lora = {"id": 2, "name": "Ink Wash", "type": "LORA"}
    site["answers"]["/model-versions/40"] = version(40, base="Anima", model=lora)
    body = an_image(
        resources=[
            {"kind": "checkpoint", "name": "harbour_v8"},
            {"kind": "lora", "version_id": 40, "weight": 0.8},
            {"kind": "lora", "name": "never_heard_of"},
        ]
    )
    doc = (await on.post("/civitai/recipe", json=body)).json()
    assert doc["prompt"] == "1girl, harbour"
    assert doc["checkpoint"] == "harbour_v8.safetensors"
    file = "civitai_40_x.safetensors"
    assert doc["loras"] == [{"name": file, "strength": 0.8}]
    assert doc["lost"] == ["never_heard_of"]
    assert (doc["width"], doc["height"]) == (832, 1216)
    want = {"sampler": "dpmpp_2m", "scheduler": "karras", "steps": 24, "cfg": 5.0}
    assert doc["sampling"] == want
    # Known by name and base model before it is downloaded.
    links_ = (await on.get("/civitai/links")).json()["links"]
    assert [(x["key"], x["model_name"]) for x in links_] == [
        ("civitai_40_x", "Ink Wash")
    ]
    profiles = (await on.get("/generate/comfyui/profiles")).json()
    assert {"stem": "civitai_40_x", "bases": ["Anima"], "set": False} in profiles[
        "loras"
    ]


async def test_an_image_that_doesnt_name_the_model_it_is_listed_under(on, site):
    about = {"id": 1, "name": "Harbour Light", "type": "Checkpoint"}
    site["answers"]["/model-versions/10"] = version(10, model=about)
    body = an_image(version=10, resources=[{"kind": "checkpoint", "name": "merge_7"}])
    doc = (await on.post("/civitai/recipe", json=body)).json()
    assert doc["checkpoint"] == "civitai_10_x.safetensors"
    assert doc["lost"] == []


async def test_a_pick_already_installed_goes_by_its_file(on, site):
    installed(("lora", "ink.safetensors"))
    about = {"id": 2, "name": "Ink Wash", "type": "LORA"}
    site["answers"]["/model-versions/40"] = version(40, model=about)
    link = {"kind": "lora", "name": "ink.safetensors", "version_id": 40}
    await on.put("/civitai/links", json=link)
    body = an_image(resources=[{"kind": "lora", "version_id": 40}])
    doc = (await on.post("/civitai/recipe", json=body)).json()
    assert doc["loras"] == [{"name": "ink.safetensors", "strength": 1.0}]


@pytest.mark.asyncio
async def test_names_the_filter_hides(on, site, monkeypatch):
    monkeypatch.setattr(
        sensitivity_filter, "text_allowed", lambda s: "fog" not in (s or "").lower()
    )
    v = version(
        10,
        name="Fog v2",
        trainedWords=["lamp", "fog"],
        model={"id": 1, "name": "Fog Light", "type": "LORA"},
    )
    meta = {"resources": [{"type": "lora", "name": "fog_light"}]}
    site["answers"] = {
        "/models/1": model(1, name="Fog Light", modelVersions=[v]),
        "/model-versions/10": v,
        "/images": {
            "items": [
                {"id": 5, "url": IMG.format(5, 5), "browsingLevel": 1, "meta": meta}
            ],
            "metadata": {},
        },
    }
    got = (await on.get("/civitai/models/1")).json()
    (shown,) = got["versions"]
    assert (got["name"], shown["name"], shown["words"]) == (
        "Hidden",
        "Hidden",
        ["lamp"],
    )
    got = (await on.get("/civitai/versions?ids=10")).json()["10"]
    assert (got["name"], got["version"], got["words"]) == ("Hidden", "Hidden", ["lamp"])
    (image,) = (await on.get("/civitai/images?version=10")).json()["items"]
    assert image["resources"][0]["name"] == "Hidden"


# -- Trigger words as presets ----------------------------------------------------


@pytest.mark.parametrize(
    ("words", "made"),
    [
        ([], []),
        (["glow_a", " soft glow,"], [("Trigger words", "glow_a, soft glow")]),
        (["elf (series: x), elf"], [("Trigger words", "elf \\(series: x\\), elf")]),
        (
            ["(soft:1.2), <lora:x:1>, a \\(b\\)"],
            [("Trigger words", "(soft:1.2), a \\(b\\)")],
        ),
        (
            ["grey hair, long hair", "Winter, coat, long hair", "or", "Winter, x"],
            [
                ("Trigger words", "grey hair, long hair"),
                ("Winter", "grey hair, long hair, Winter, coat"),
            ],
        ),
    ],
)
def test_presets_of_trigger_words(words, made):
    assert lora_presets.from_words(words) == made


async def presets(client):
    rows = (await client.get("/generate/lora-presets")).json()
    return {(p["stem"], p["name"]): p for p in rows}


async def test_a_lora_starts_with_its_trigger_words(on, site):
    installed(
        ("lora", "civitai_10_x.safetensors"), ("lora", "civitai_20_Own.safetensors")
    )
    await on.post(
        "/generate/lora-presets",
        json={"lora": "civitai_20_Own", "name": "Mine", "text": "x"},
    )
    lora = {"id": 1, "name": "Ink", "type": "LORA"}
    for vid in (10, 20):
        site["answers"][f"/model-versions/{vid}"] = version(
            vid, model=lora, trainedWords=["ink_wash, wet", "Night, moon"]
        )
    await settled(on)
    made = await presets(on)
    assert set(made) == {
        ("civitai_10_x", "Trigger words"),
        ("civitai_10_x", "Night"),
        ("civitai_20_Own", "Mine"),
    }
    first = max(
        (p for k, p in made.items() if k[0] == "civitai_10_x"),
        key=lambda p: p["updated_at"],
    )
    assert first["text"] == "ink_wash, wet"
    # Deleted, they stay so, picked again or not.
    for (stem, _), p in made.items():
        if stem == "civitai_10_x":
            await on.delete(f"/generate/lora-presets/{p['_id']}")
    await on.post("/civitai/picks", json={"version_id": 10})
    await settled(on)
    assert set(await presets(on)) == {("civitai_20_Own", "Mine")}


async def test_a_lora_linked_before_its_words_were_kept(on, site):
    installed(("lora", "a.safetensors"), ("lora", "gone.safetensors"))
    with sync_tx() as conn:
        for key, vid in (("a", 10), ("gone", 11)):
            conn.execute(
                sa.insert(t.civitai_links).values(
                    kind="lora",
                    key=key,
                    version_id=vid,
                    model_id=1,
                    by="user",
                    checked_at=0,
                )
            )
    lora = {"id": 1, "name": "Ink", "type": "LORA"}
    site["answers"]["/model-versions/10"] = version(
        10, model=lora, trainedWords=["ink"]
    )
    # One CivitAI no longer has keeps the user's link, and is asked about once.
    assert len(await settled(on)) == 2
    assert set(await presets(on)) == {("a", "Trigger words")}
    asked = len(site["asked"])
    await settled(on)
    assert len(site["asked"]) == asked


async def test_words_the_filter_hides_are_left_out_while_it_does(on, site, monkeypatch):
    installed(("lora", "civitai_10_x.safetensors"))
    lora = {"id": 1, "name": "Ink", "type": "LORA"}
    site["answers"]["/model-versions/10"] = version(
        10, model=lora, trainedWords=["secret, ink", "secret coat, wet"]
    )
    with monkeypatch.context() as m:
        m.setattr(
            sensitivity_filter, "text_allowed", lambda s: "secret" not in (s or "")
        )
        await settled(on)
        (p,) = (await presets(on)).values()
        assert p["text"] == "ink"
        # Saved as it is shown, it keeps the rest.
        body = {"name": p["name"], "text": "ink", "strength": 0.5}
        r = await on.put(f"/generate/lora-presets/{p['_id']}", json=body)
        assert (r.json()["text"], r.json()["strength"]) == ("ink", 0.5)
    assert {k[1]: p["text"] for k, p in (await presets(on)).items()} == {
        "Trigger words": "secret, ink",
        "secret coat": "secret, ink, secret coat, wet",
    }


async def test_suggested_words_leave_the_lora_itself_out(on, site):
    installed(("lora", "civitai_10_x.safetensors"))
    lora = {"id": 1, "name": "Ink", "type": "LORA"}
    site["answers"]["/model-versions/10"] = version(
        10, model=lora, trainedWords=["<lora:x:0.8>, ink style", "ink style, wet"]
    )
    await settled(on)
    assert await lora_words._civitai("civitai_10_x") == ["ink style", "wet"]


async def test_an_answer_that_comes_late_undoes_no_link(on, site):
    v = version(12, model={"id": 1, "name": "Ink", "type": "LORA"})
    await links._write("lora", "ink", links._values(v, "guess"), over_user=True)
    await links._write("lora", "ink", {**links._UNKNOWN, "by": "hash", "checked_at": 1})
    assert (await links._rows())[("lora", "ink")]["version_id"] == 12


# -- Finding a file's version by its name ------------------------------------------


def named(vid, *files):
    return version(vid, files=[{"name": n, "sizeKB": 1} for n in files])


async def test_a_file_is_found_by_its_name(on, site):
    installed(("checkpoint", "sub/harbourLight_v31.safetensors"))
    right = named(12, "harbourLight_v31.safetensors")
    site["answers"]["/models"] = {
        "items": [
            model(
                1,
                kind="Checkpoint",
                versions=[named(11, "harbourLight_v30.safetensors"), right],
            ),
            model(2, kind="LORA", versions=[named(21, "harbourLight_v31.safetensors")]),
        ]
    }
    site["answers"]["/model-versions/12"] = {
        **right,
        "modelId": 1,
        "model": {"id": 1, "name": "Harbour Light", "type": "Checkpoint"},
    }
    body = {"kind": "checkpoint", "name": "sub/harbourLight_v31.safetensors"}
    r = (await on.post("/civitai/links/find", json=body)).json()
    assert r["found"]
    assert [(x["version_id"], x["by"]) for x in r["links"]] == [(12, "guess")]
    assert dict(site["asked"])["/models"]["query"] == "harbour Light"


def test_a_file_by_the_name_the_site_gives_it():
    m = model(
        1,
        name="Harbour XL (Light)",
        versions=[version(1, name="IL v8.0"), version(2, name="IL v8.1")],
    )
    assert links.same_file([m], "lora", "harbourXLLight_ilV81.safetensors")["id"] == 2
    assert links.same_file([m], "lora", "harbourXLLight_ilV82.safetensors") is None
    assert links.same_file([m], "checkpoint", "harbourXLLight_ilV81") is None


def test_what_a_file_is_looked_for_by():
    assert links.searches("harbourXLIllustrious_v22") == [
        "harbour XL Illustrious",
        "harbour",
    ]
    assert links.searches("ink_wash-fp16") == ["ink wash"]
    assert links.searches("illustrious_v1") == ["illustrious"]


async def test_two_of_a_name_are_no_answer(on, site):
    installed(("checkpoint", "same.safetensors"))
    site["answers"]["/models"] = {
        "items": [
            model(n, kind="Checkpoint", versions=[named(n * 10, "same.safetensors")])
            for n in (1, 2)
        ]
    }
    r = (
        await on.post(
            "/civitai/links/find",
            json={"kind": "checkpoint", "name": "same.safetensors"},
        )
    ).json()
    assert not r["found"] and not r["links"]


async def test_the_catalogues_order_and_narrowing(on, site):
    site["answers"]["/models"] = {"items": [model(1)]}
    await on.get(
        "/civitai/models", params={"kind": "lora", "q": "ink", "sort": "match"}
    )
    assert "sort" not in site["asked"][-1][1]
    await on.get(
        "/civitai/models",
        params={"kind": "lora", "sort": "match", "tag": "Style ", "period": "week"},
    )
    asked = site["asked"][-1][1]
    assert (asked["sort"], asked["tag"], asked["period"]) == (
        "Most Downloaded",
        "style",
        "Week",
    )


async def test_the_catalogues_filters(on, site):
    installed(("checkpoint", "civitai_20_b.safetensors"))
    later = {"paidAccess": {"endsAt": "2999-01-01T00:00:00.000Z"}}
    past = {"paidAccess": {"endsAt": "2020-01-01T00:00:00.000Z"}}
    of = {"kind": "Checkpoint"}
    site["answers"]["/models"] = {
        "items": [
            model(1, versions=[version(10, **later)], **of),
            model(2, versions=[version(20)], **of),
            model(3, versions=[version(30, base="Anima", **past)], **of),
        ]
    }

    async def listed(**params):
        r = await on.get("/civitai/models", params={"kind": "checkpoint", **params})
        return [m["id"] for m in r.json()["items"]]

    assert await listed(base=["Illustrious", "Anima"]) == [1, 2, 3]
    assert site["asked"][-1][1]["baseModels"] == ["Illustrious", "Anima"]
    assert await listed(hide="early") == [2, 3]
    assert await listed(hide=["early", "installed"]) == [3]
    await listed(made="merge", format="gguf", by="lamp_maker", sort="liked")
    asked = site["asked"][-1][1]
    assert (asked["checkpointType"], asked["username"]) == ("Merge", "lamp_maker")
    assert (asked["fileFormats"], asked["sort"]) == (["GGUF", "GGUF"], "Most Liked")
    # Nobody by that name is no match, not an error.
    del site["answers"]["/models"]
    assert await listed(by="nobody") == []


async def test_files_are_guessed_at_once_turned_on(on, site):
    installed(("lora", "harbourLight_v2.safetensors"), ("lora", "mine.safetensors"))
    v = version(12, name="v2", trainedWords=["harbour, dusk"])
    site["answers"]["/models"] = lambda p: {
        "items": [model(1, versions=[v])] if "harbour" in p["query"] else []
    }
    site["answers"]["/model-versions/12"] = {
        **v,
        "modelId": 1,
        "model": {"id": 1, "name": "Harbour Light", "type": "LORA"},
    }
    assert await settled(on) == [] and site["asked"] == []
    r = (await on.put("/civitai", json={"guess": True})).json()
    assert r["guess"] and r["enabled"]
    (link,) = await settled(on)
    assert (link["key"], link["version_id"], link["by"]) == (
        "harbourLight_v2",
        12,
        "guess",
    )
    # Each is asked about once.
    asked = len(site["asked"])
    await settled(on)
    assert len(site["asked"]) == asked
    # A wrong guess goes with the preset it made; one of the user's stays.
    assert set(await presets(on)) == {("harbourLight_v2", "Trigger words")}
    body = {"kind": "lora", "name": "harbourLight_v2"}
    await on.put("/civitai/links", json=body)
    assert await presets(on) == {}
    assert await settled(on) == []


async def test_a_hash_civitai_doesnt_know_is_guessed_at(on, site):
    name = "harbourLight_v2.safetensors"
    installed(
        ("checkpoint", name),
        meta={("checkpoint", name): {"sshs_model_hash": "0x" + "a" * 64}},
    )
    assert await settled(on) == []
    v = version(
        12, name="v2", model={"id": 1, "name": "Harbour Light", "type": "Checkpoint"}
    )
    site["answers"] |= {
        # Asked with its words apart, which the key has lost.
        "/models": lambda p: {
            "items": [model(1, kind="Checkpoint", versions=[v])]
            if p["query"] == "harbour Light"
            else []
        },
        "/model-versions/12": v,
    }
    await on.put("/civitai", json={"guess": True})
    assert [x["by"] for x in await settled(on)] == ["guess"]


async def test_completions(on, site):
    site["answers"]["/models"] = {
        "items": [
            model(1, name="Flat Ink", tags=["flat color", "style", "a flat look"]),
            model(2, name="Flat Two", tags=["Flat Color", "flat", "inflated"]),
        ]
    }
    r = (await on.get("/civitai/suggest", params={"kind": "lora", "q": "flat"})).json()
    assert r["words"] == ["flat color", "a flat look"]
    assert [m["name"] for m in r["models"]] == ["Flat Ink", "Flat Two"]


async def test_a_guess_in_vain_is_told(on, site):
    installed(("checkpoint", "harbour_v3.safetensors"))
    site["answers"]["/models"] = {"items": []}
    await on.put("/civitai", json={"guess": True})
    assert await settled(on) == []
    r = (await on.get("/civitai/links")).json()
    assert r["unmatched"] == [{"kind": "checkpoint", "key": "harbour_v3"}]
    # Not once the user has said it isn't there.
    r = await on.put(
        "/civitai/links", json={"kind": "checkpoint", "name": "harbour_v3.safetensors"}
    )
    assert r.json()["unmatched"] == []
