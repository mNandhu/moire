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


def test_addresses():
    assert links.parse_url(
        "https://civitai.com/models/12/a-name?modelVersionId=34"
    ) == (
        12,
        34,
    )
    assert links.parse_url("civitai.red/models/12") == (12, None)
    assert links.parse_url("https://civitai.com/api/download/models/34?x=1") == (
        None,
        34,
    )
    assert links.parse_url("https://example.com/models/12") == (None, None)


def test_a_header_hash():
    full = "9676C4622AF2" + "0" * 52
    assert links.file_hash({"modelspec.hash_sha256": f"0x{full}"}) == "9676c4622af2"
    assert links.file_hash({"sshs_model_hash": "short"}) is None


@pytest.mark.asyncio
async def test_off_asks_nothing(client, site):
    installed(("lora", "civitai_70_ink.safetensors"))
    assert (await client.get("/civitai")).json() == {"enabled": False, "has_key": False}
    assert (await client.get("/civitai/links")).json() == {
        "links": [],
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
        "/models/7": model(7, "Ink", versions=[version(70), version(71)]),
    }

    async def put(**body):
        return await on.put(
            "/civitai/links", json={"kind": "lora", "name": "ink", **body}
        )

    r = await put(url="https://civitai.com/models/7?modelVersionId=70")
    assert [x["model_name"] for x in r.json()["links"]] == ["Ink"]
    assert (await put(version_id=80)).status_code == 400
    assert (await put(url="https://civitai.com/models/7")).status_code == 400
    assert (await put(url="https://example.com")).status_code == 400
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
