"""Base models: read from file names and metadata, what fits what, the
defaults kept for checkpoints, and a character's LoRA for each base model."""

import pytest
import sqlalchemy as sa

from moire.database import schema as t
from moire.database.db import async_conn, async_tx
from moire.services.generate import model_profiles
from moire.services.generate.comfy_client import ComfyError
from moire.services.metadata import base_models as bm


@pytest.mark.parametrize(
    "name, meta, base",
    [
        ("Illustrious_v7.safetensors", None, "Illustrious"),
        ("x/mistmixNoobaiXL_v10.safetensors", None, "NoobAI"),
        ("Rain_Style_IlluXL.safetensors", None, "Illustrious"),
        ("hazelAnimav1.safetensors", None, "Anima"),
        ("rain_anima.safetensors", None, "Anima"),
        ("animation_style.safetensors", None, None),
        ("ponytail_helper.safetensors", None, None),
        ("ponyDiffusionV6XL.safetensors", None, "Pony"),
        ("hazel_mix.safetensors", None, None),
        # The architecture is surer than a name that says another.
        ("anima_look.safetensors", {"ss_base_model_version": "sdxl_base_v1-0"}, "SDXL"),
        # ... and what it was trained on says which of its kind.
        (
            "hazel.safetensors",
            {
                "ss_base_model_version": "sdxl_base_v1-0",
                "ss_sd_model_name": "models/Illustrious-XL-v0.1.safetensors",
            },
            "Illustrious",
        ),
        ("h.safetensors", {"modelspec.architecture": "flux-1-dev/lora"}, "Flux.1"),
        ("h.safetensors", {"ss_base_model_version": 3}, None),
    ],
)
def test_guess(name, meta, base):
    assert bm.guess(name, meta) == base


def test_what_supports_a_base_model_supports_those_built_on_it():
    assert bm.fits(["SDXL"], "NoobAI")
    assert bm.fits(["Illustrious"], "NoobAI")
    assert not bm.fits(["NoobAI"], "Illustrious")
    assert not bm.fits(["Anima"], "Illustrious")
    assert bm.fits(["My base"], "My base")
    # Not known on either side: nothing says it doesn't.
    assert bm.fits([], "Anima")
    assert bm.fits(["Anima"], None)


async def _install(*models: tuple[str, str]):
    async with async_tx() as conn:
        await conn.execute(
            sa.insert(t.comfy_models),
            [{"kind": k, "name": n, "stem": n.rsplit(".", 1)[0]} for k, n in models],
        )


async def _put(client, kind, name, **patch):
    r = await client.put(
        "/generate/comfyui/profiles", json={"kind": kind, "name": name, "patch": patch}
    )
    return r


async def test_profiles_are_set_and_unset(client):
    await _install(
        ("checkpoint", "sub/hazel_mix.safetensors"), ("lora", "rain.safetensors")
    )
    r = await _put(
        client,
        "checkpoint",
        "sub/hazel_mix.safetensors",
        bases=["anima"],
        steps=28,
        cfg=4.5,
        prefix="p1",
    )
    assert r.status_code == 200
    assert r.json()["checkpoints"] == [
        {
            "name": "sub/hazel_mix.safetensors",
            "base": "Anima",
            "set": True,
            "defaults": {"prefix": "p1", "steps": 28, "cfg": 4.5},
        }
    ]
    await _put(client, "base", "My base", sampler="euler")
    got = (
        await _put(client, "lora", "rain.safetensors", bases=["Anima", "My base"])
    ).json()
    assert got["loras"] == [
        {"stem": "rain", "bases": ["Anima", "My base"], "set": True}
    ]
    assert got["bases"][-1] == {
        "name": "My base",
        "parent": None,
        "defaults": {"sampler": "euler"},
    }
    await _put(
        client, "checkpoint", "hazel_mix", bases=None, steps=None, cfg=None, prefix=None
    )
    async with async_conn() as conn:
        kinds = (await conn.execute(sa.select(t.model_profiles.c.kind))).scalars().all()
    assert sorted(kinds) == ["base", "lora"]


@pytest.mark.parametrize(
    "kind, patch",
    [
        ("checkpoint", {"bases": ["SDXL", "Anima"]}),
        ("checkpoint", {"steps": 0}),
        ("checkpoint", {"cfg": "7"}),
        ("checkpoint", {"clip_skip": 1}),
        ("base", {"bases": ["SDXL"]}),
        ("lora", {"bases": [""]}),
    ],
)
async def test_a_bad_profile_is_refused(client, kind, patch):
    assert (await _put(client, kind, "x", **patch)).status_code == 400


class Files:
    def __init__(self, meta):
        self.meta, self.asked = meta, []

    async def model_metadata(self, folder, name):
        self.asked.append((folder, name))
        got = self.meta.get(name)
        if isinstance(got, Exception):
            raise got
        return got


async def test_files_are_read_once(client):
    await _install(
        ("checkpoint", "a.safetensors"),
        ("lora", "b.safetensors"),
        ("lora", "c.safetensors"),
        ("lora", "d.pt"),
    )
    files = Files(
        {
            "a.safetensors": {
                "modelspec.architecture": "stable-diffusion-xl-v1-base",
                "ss_tag_frequency": "{}",
            },
            "c.safetensors": ComfyError("HTTP 500", 500),
        }
    )
    await model_profiles.read_files(files)
    assert sorted(files.asked) == [
        ("checkpoints", "a.safetensors"),
        ("loras", "b.safetensors"),
        ("loras", "c.safetensors"),
    ]
    assert (await model_profiles.bases())[0] == {"a": "SDXL"}
    # The one that couldn't be read is tried again; the others aren't.
    files.asked.clear()
    await model_profiles.read_files(files)
    assert files.asked == [("loras", "c.safetensors")]


async def test_the_library_says_what_an_unnamed_lora_runs_on(client, seed):
    await _install(("lora", "rain.safetensors"), ("lora", "fog.safetensors"))
    models = ["Illustrious_v7", "Illustrious_v7", "x_illustrious", "hazel"]
    for i, model in enumerate(models):
        seed(f"L1:{i}.png", gen={"model": model})
    async with async_tx() as conn:
        await conn.execute(
            sa.insert(t.image_loras),
            [
                {"image_id": f"L1:{i}.png", "name": "rain", "strength": 1.0}
                for i in range(4)
            ],
        )
    assert (await model_profiles.bases())[1] == {"rain": ["SDXL"], "fog": []}


async def test_covers_are_the_best_image_of_each(client, seed):
    seed("L1:a.png", gen={"model": "x/Hazel.safetensors"}, score=2, mtime=1)
    seed("L1:b.png", gen={"model": "hazel"}, score=4, mtime=1)
    seed("L1:c.png", gen={"model": "hazel"}, score=5, mtime=1, quarantined=True)
    # Nothing but quarantined ones: no picture, and nothing to count.
    seed("L1:d.png", gen={"model": "rain"}, mtime=1, quarantined=True)
    got = (await client.get("/generate/comfyui/covers")).json()["checkpoints"]
    assert list(got) == ["hazel"] and got["hazel"]["images"] == 2
    assert "b.png" in got["hazel"]["thumb_url"]


async def test_an_image_the_sensitivity_filter_hides_counts_for_no_model(
    client, seed, monkeypatch
):
    from moire.services.tags import index as tag_index, sensitivity_filter

    seed("L1:a.png", gen={"model": "hazel"}, rating="general", mtime=1)
    seed("L1:b.png", gen={"model": "hazel"}, rating="questionable", mtime=2)
    monkeypatch.setattr(sensitivity_filter, "_max", 0)
    tag_index.invalidate()
    got = (await client.get("/generate/comfyui/covers")).json()["checkpoints"]
    assert got["hazel"]["images"] == 1 and "a.png" in got["hazel"]["thumb_url"]


async def test_a_cover_is_upright_while_there_is_one(client, seed):
    wide, tall = {"width": 1600, "height": 900}, {"width": 900, "height": 1600}
    seed("L1:a.png", gen={"model": "x/Hazel.safetensors"}, score=5, mtime=2, **wide)
    seed("L1:b.png", gen={"model": "hazel"}, mtime=1, **tall)
    seed("L1:c.png", gen={"model": "rain"}, mtime=1, **wide)
    seed("L1:d.png", gen={"model": "rain"}, score=3, mtime=1, **wide)
    got = (await client.get("/generate/comfyui/covers")).json()["checkpoints"]
    assert "b.png" in got["hazel"]["thumb_url"]
    # Only landscape ones: the best of those.
    assert "d.png" in got["rain"]["thumb_url"]


def test_no_two_models_share_a_cover_while_there_is_another():
    from moire.services.generate.resource_covers import distinct

    assert distinct({"a": ["1", "2"], "b": ["1"], "c": [], "d": ["1"]}) == {
        "a": "2",
        "b": "1",
        "d": "1",
    }


def test_a_copy_of_an_image_in_another_folder_is_the_same_cover():
    from moire.services.generate.resource_covers import distinct

    looks = {"1": "x", "1copy": "x", "2": "y", "3": None}
    assert distinct({"a": ["1"], "b": ["1copy", "2"]}, looks) == {"a": "1", "b": "2"}
    assert distinct({"a": ["3"], "b": ["3", "2"]}, looks) == {"a": "3", "b": "2"}


async def test_a_quarantined_image_is_no_workflow_picture(client, seed):
    seed("L1:a.png", gen={"workflow_sig": "s"}, mtime=1)
    seed("L1:z.png", gen={"workflow_sig": "s"}, mtime=2, quarantined=True)
    seed("L1:y.png", gen={"workflow_sig": "q"}, mtime=2, quarantined=True)
    rows = (await client.get("/rules/signatures")).json()
    urls = {r["workflow_sig"]: r["sample_thumb_url"] for r in rows}
    assert "a.png" in urls["s"] and urls["q"] is None
    more = {r["workflow_sig"]: len(r["sample_thumb_urls"]) for r in rows}
    assert more == {"s": 1, "q": 0}


async def test_a_checkpoints_own_text_is_a_preset_of_its_own(client):
    await _install(("checkpoint", "x/hazel_mix.safetensors"))
    url = "/generate/presets"

    async def own():
        rows = (await client.get(url)).json()
        return [(p["name"], p["kind"], p["text"]) for p in rows if p["model"]]

    async def put(**patch):
        got = (
            await _put(client, "checkpoint", "x/hazel_mix.safetensors", **patch)
        ).json()
        return got["checkpoints"][0]["defaults"]

    first = (await put(prefix_text=" soft light ", steps=30))["prefix"]
    assert await own() == [("hazel_mix", "positive", "soft light")]
    # Written again it is the same preset, whatever it is called by then.
    await client.put(f"{url}/{first}", json={"name": "Soft"})
    assert (await put(prefix_text="hard light"))["prefix"] == first
    assert await own() == [("Soft", "positive", "hard light")]
    # Another preset picked: its own is still there to go back to.
    assert (await put(prefix="other"))["prefix"] == "other"
    assert len(await own()) == 1
    assert "prefix" not in await put(prefix_text="") and await own() == []
    long = await client.put(
        "/generate/comfyui/profiles",
        json={
            "kind": "checkpoint",
            "name": "hazel_mix",
            "patch": {"prefix_text": "x" * 5000},
        },
    )
    assert long.status_code == 400


async def test_a_deleted_preset_is_no_models_default(client):
    """Kept, it would hide what the base model starts on."""
    preset = (
        await client.post(
            "/generate/presets",
            json={"name": "Soft", "kind": "positive", "text": "soft light"},
        )
    ).json()["_id"]
    await _put(client, "checkpoint", "rain", prefix=preset, steps=30)
    await _put(client, "checkpoint", "fog", prefix=preset)
    await _put(client, "base", "Anima", prefix="other")
    r = await client.delete(f"/generate/presets/{preset}")
    assert r.status_code == 200
    async with async_conn() as conn:
        c = t.model_profiles.c
        rows = (await conn.execute(sa.select(c.key, c.prefix, c.steps))).all()
    assert {tuple(r) for r in rows} == {("rain", None, 30), ("Anima", "other", None)}
