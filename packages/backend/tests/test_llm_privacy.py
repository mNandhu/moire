"""What may leave for a hosted model: nothing of a private turn, no picture or
taste the user hasn't allowed, whichever door it would go through."""

from unittest.mock import AsyncMock, Mock

import pytest
import sqlalchemy as sa

from moire.database import db, schema as t
from moire.services.generate import batches, image_batch
from moire.services.library import scanner
from moire.services.llm import auto, client as llm, feedback, library, memory, writer
from tests.test_generate_integration import OUT, comfy, make_ready, scanned, tick  # noqa: F401

HOSTED = llm.LlmConfig(provider="openai", model="m", api_key="k")
OWN = llm.LlmConfig(provider="ollama", model="m", base_url="http://127.0.0.1:1")


def use(monkeypatch, cfg):
    monkeypatch.setattr(llm, "config", Mock(return_value=cfg))


def mark(image_id: str, table=t.private_images):
    with db.sync_tx() as conn:
        conn.execute(sa.insert(table).values(image_id=image_id, at=2e9))


async def is_private(image_id: str) -> bool:
    async with db.async_conn() as conn:
        return await batches.private_image(conn, image_id)


@pytest.mark.parametrize("cfg", [HOSTED, OWN])
async def test_the_library_search_never_tells_of_a_private_image(
    temp_db, seed, monkeypatch, cfg
):
    use(monkeypatch, cfg)
    seed("L1:open.png", tags=("hat",), score=4, gen={"prompt": "hat"})
    seed("L1:own.png", tags=("hat",), score=5, gen={"prompt": "hat, secret"})
    mark("L1:own.png")
    out = await library.find_images({"query": "hat", "sort": "best"})
    assert [im["id"] for im in out["images"]] == ["L1:open.png"]


async def test_a_hosted_model_gets_scores_only_with_taste_sharing_on(
    temp_db, seed, monkeypatch
):
    use(monkeypatch, HOSTED)
    for i in range(3):
        seed(f"L1:best{i}.png", tags=("hat", "rain"), score=5)
        seed(f"L1:rest{i}.png", tags=("hat",), score=2)
    asked = {"query": "hat", "sort": "best"}
    out = await library.find_images(asked)
    assert out["images"] and "patterns" not in out
    assert not any("score" in im for im in out["images"])
    assert library.outcome(out) == "6 images"
    await auto.put_settings({"use_taste": True})
    out = await library.find_images(asked)
    assert out["patterns"] and out["images"][0]["score"] == 5
    use(monkeypatch, OWN)
    assert "patterns" in await library.find_images(asked)


async def test_describe_shows_an_image_only_where_images_may_go(
    temp_db, seed, monkeypatch
):
    monkeypatch.setattr(writer, "_reference", AsyncMock(return_value=(["img"], "p")))
    seed("L1:a.png")
    with pytest.raises(llm.CannotAttach, match="is off"):
        await writer.visual_context(HOSTED, "L1:a.png", True)
    # Pause is about memory, not a picture the user works from.
    await memory.put_settings({"paused": True})
    assert (await writer.visual_context(OWN, "L1:a.png", True))[0] == "img"
    await memory.put_settings({"pixels_hosted": True})
    assert (await writer.visual_context(HOSTED, "L1:a.png", True))[0] == "img"
    mark("L1:a.png")
    with pytest.raises(llm.CannotAttach, match="private"):
        await writer.visual_context(HOSTED, "L1:a.png", True)
    assert await writer.visual_context(OWN, "L1:a.png", True)


async def test_a_private_image_is_never_checked_by_a_hosted_model(
    temp_db, seed, monkeypatch
):
    seed("L1:a.png")
    mark("L1:a.png")
    use(monkeypatch, HOSTED)
    monkeypatch.setattr(auto, "_kick", lambda: None)
    monkeypatch.setattr(llm, "probe", AsyncMock(return_value={"vision": True}))
    judge = AsyncMock()
    monkeypatch.setattr(feedback, "judge", judge)
    with pytest.raises(llm.LlmError, match="private"):
        await feedback.run("L1:a.png")
    judge.assert_not_called()

    async def waiting() -> int:
        async with db.async_conn() as conn:
            q = sa.select(sa.func.count()).select_from(t.llm_checks)
            return (await conn.execute(q)).scalar()

    await auto.put_settings({"check_generated": True, "check_all": True})
    await auto.queue(["L1:a.png"], private=True)
    assert await waiting() == 0
    use(monkeypatch, OWN)
    await auto.queue(["L1:a.png"], private=True)
    assert await waiting() == 1


async def test_pausing_memory_leaves_pictures_the_user_adds(temp_db, seed):
    seed("L1:a.png")
    await memory.put_settings({"paused": True})
    own = memory.Context(hosted=False)
    assert await memory.attachable(["L1:a.png"], own) == ["L1:a.png"]
    assert await memory.attachable(["L1:a.png"], memory.Context(hosted=True)) == []


async def test_a_private_image_says_so_itself_when_its_request_is_lost(
    client,
    comfy,  # noqa: F811 (the fixture, imported)
    seed,
):
    await make_ready(client, comfy, seed)

    async def lost(**body):
        r = await client.post("/generate/batches", json={"base": "x", **body})
        assert r.status_code == 200, r.text
        pid = comfy.order[-1]
        (path,) = comfy.finish(pid, images=1)
        comfy.history.clear()  # ComfyUI restarted before it was asked
        await tick()
        chunk = (comfy.extras.get(pid) or {}).get("extra_pnginfo", {}).get("moire")
        raw = {"_id": f"{OUT}:{path}", "library_id": OUT, "workflow_sig": None}
        scanned(seed, [path])
        with db.sync_tx() as conn:
            scanner.write_gen_raws(conn, [{**raw, "raw": {"moire": chunk}}])
        return await is_private(raw["_id"])

    assert await lost(private=True)
    assert not await lost()


def test_only_a_marked_file_is_marked(temp_db):
    raws = [
        {"_id": "L1:a", "raw": {"moire": {"run": True}}},
        {"_id": "L1:b", "raw": {"moire": "private"}},
        {"_id": "L1:c", "raw": {"moire": {"private": "yes", "family": "f"}}},
        {"_id": "L1:d", "raw": {}},
    ]
    with db.sync_tx() as conn:
        image_batch.mark_scanned(conn, raws)
        runs = conn.execute(sa.select(t.run_images.c.image_id)).scalars().all()
        own = conn.execute(sa.select(t.private_images.c.image_id)).scalars().all()
    assert runs == ["L1:a"] and own == []
