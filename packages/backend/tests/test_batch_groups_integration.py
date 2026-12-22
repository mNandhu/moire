"""What the grouped gallery folds together: one Generation batch, or, for an
image Moiré didn't queue, one workflow, prompt and checkpoint."""

from __future__ import annotations

import pytest
import pytest_asyncio
import sqlalchemy as sa

from moire.database import db
from moire.database import schema as t
from moire.services.generate import comfy_settings, image_batch
from moire.services.generate import jobs as generation_jobs
from moire.services.generate.jobs import get_generation_manager
from moire.services.library import scan_incremental, scanner
from moire.services.metadata import reproject
from moire.services.tags import migrations
from tests.fake_comfy import FakeComfy

LIB = "L1"


def _raw(model: str, prompt: str = "red dress") -> dict:
    """An A1111 file's raw metadata: a prompt and a checkpoint."""
    return {
        "source": "a1111",
        "parameters": f"{prompt}\nSteps: 20, Seed: 1, Model: {model}",
    }


def _doc(image_id: str) -> dict:
    library_id, path = image_id.split(":", 1)
    return scanner.image_upsert_values(
        {
            "_id": image_id, "library_id": library_id, "path": path, "mtime": 1.0,
            "size": 1, "width": 8, "height": 8, "thumb_key": path, "original_key": path,
            "blurhash": None,
        }
    )  # fmt: skip


def _gen_raw(image_id: str, model: str) -> dict:
    library_id = image_id.split(":", 1)[0]
    return {
        "_id": image_id, "library_id": library_id, "workflow_sig": None,
        "raw": _raw(model),
    }  # fmt: skip


def _scan(ids: list[str], model: str | None = "one") -> None:
    """What indexing these files does, as a library scan writes it."""
    raws = [] if model is None else [_gen_raw(i, model) for i in ids]
    scanner._commit_batch([_doc(i) for i in ids], raws)
    reproject.reproject_ids(ids)


def _batch(ids: list[str], *, test: bool = False) -> int:
    with db.sync_tx() as conn:
        bid = conn.execute(
            sa.insert(t.generation_batches).values(
                name="b", generator_id="builtin", created_at=1.0, state="done",
                inputs={"test": True} if test else {},
            )
        ).inserted_primary_key[0]  # fmt: skip
        rid = conn.execute(
            sa.insert(t.generation_requests).values(batch_id=bid, idx=0, state="done")
        ).inserted_primary_key[0]
        for i, image_id in enumerate(ids):
            conn.execute(
                sa.insert(t.generation_outputs).values(
                    request_id=rid, idx=i, filename=image_id, image_id=image_id
                )
            )
    return bid


def _groups() -> list[list[str]]:
    """The images, folded as the grouped view folds them."""
    with db.sync_conn() as conn:
        rows = conn.execute(sa.select(t.images.c._id, t.images.c.gen_group_id))
        by: dict[str, list[str]] = {}
        for image_id, group in rows:
            by.setdefault(group or image_id, []).append(image_id.split(":")[1])
    return sorted(sorted(g) for g in by.values())


def test_checkpoints_of_one_prompt_are_apart(temp_db):
    _scan(["L1:a", "L1:b"], "one")
    _scan(["L1:c"], "two")
    assert _groups() == [["a", "b"], ["c"]]


def test_each_queue_press_is_its_own_group(temp_db):
    # Same prompt, workflow and checkpoint, indexed after the batches ended.
    _batch(["L1:a", "L1:b"])
    _batch(["L1:c"])
    _scan(["L1:a", "L1:b", "L1:c", "L1:not-ours"])
    assert _groups() == [["a", "b"], ["c"], ["not-ours"]]


def test_one_batch_across_checkpoints_stays_together(temp_db):
    _batch(["L1:a", "L1:b"])
    _scan(["L1:a"], "one")
    _scan(["L1:b"], "two")
    assert _groups() == [["a", "b"]]


@pytest.mark.parametrize("watcher", [False, True])
def test_outputs_without_metadata_are_grouped(temp_db, watcher):
    _batch(["L1:a", "L1:b"])
    if watcher:
        scan_incremental._write_rows(LIB, [_doc("L1:a"), _doc("L1:b")], [])
    else:
        _scan(["L1:a", "L1:b"], None)
    scanner._commit_batch([_doc("L1:mine")], [])
    assert _groups() == [["a", "b"], ["mine"]]


def test_a_test_run_groups_by_its_metadata(temp_db):
    _batch(["L1:a"], test=True)
    _scan(["L1:a", "L1:b"])
    assert _groups() == [["a", "b"]]


@pytest_asyncio.fixture
async def comfy(temp_db):
    generation_jobs.reset_for_tests()
    fake = FakeComfy()
    m = get_generation_manager()
    m.transport = fake.transport()
    await comfy_settings.update_settings(
        {"address": "http://fake", "output_library_id": LIB}
    )
    await m.configure()
    yield fake
    await m.stop()
    generation_jobs.reset_for_tests()


async def test_an_image_scanned_before_its_batch_ends_joins_it(client, comfy):
    # The watcher can index a file before ComfyUI's history names it.
    await client.post("/generate/generators/builtin/test", json={})
    _scan([f"L1:{p}" for p in comfy.finish(comfy.order[-1], images=1)])
    await get_generation_manager().tick()
    made: list[int] = []
    for _ in range(2):
        r = await client.post("/generate/batches", json={"base": "x", "count": 1})
        assert r.status_code == 200, r.text
        made.append(r.json()["_id"])
        _scan([f"L1:{p}" for p in comfy.finish(comfy.order[-1], images=2)])
        await get_generation_manager().tick()
    groups = (await client.get("/images/groups")).json()
    assert {(g["group_id"], g["group_count"]) for g in groups} >= {
        (f"batch:{made[0]}", 2),
        (f"batch:{made[1]}", 2),
    }
    # The tile's key opens exactly that batch.
    ids = (await client.get("/images", params={"group_id": f"batch:{made[0]}"})).json()
    assert len(ids) == 2


def test_an_existing_library_is_regrouped_once_at_startup(temp_db, monkeypatch):
    _scan(["L1:a", "L1:b"], "one")
    _scan(["L1:c"], "two")
    _scan(["L1:x", "L1:y"], None)
    _batch(["L1:x", "L1:y"])
    # As an older version stored them: one group for the prompt, none without.
    with db.sync_tx() as conn:
        for image_id in ("L1:a", "L1:b", "L1:c"):
            gen = conn.execute(
                sa.select(t.images.c.gen).where(t.images.c._id == image_id)
            ).scalar_one()
            conn.execute(
                sa.update(t.images)
                .where(t.images.c._id == image_id)
                .values(gen={**gen, "group_id": "old"}, gen_group_id="old")
            )
    assert _groups() == [["a", "b", "c"], ["x"], ["y"]]
    migrations.run_pending()
    assert _groups() == [["a", "b"], ["c"], ["x", "y"]]
    assert "batch_groups" in migrations._done()


def test_grouping_leaves_images_moire_did_not_make(temp_db):
    _scan(["L1:a"])
    before = _groups()
    with db.sync_tx() as conn:
        conn.execute(image_batch.group_outputs(["L1:a"]))
        conn.execute(image_batch.group_all_outputs())
    assert _groups() == before


def _outputs(ids: list[str], batch_id: int, idx: int) -> int:
    """Another request of the batch, which returned ``ids``."""
    with db.sync_tx() as conn:
        rid = conn.execute(
            sa.insert(t.generation_requests).values(
                batch_id=batch_id, idx=idx, state="failed"
            )
        ).inserted_primary_key[0]
        for i, image_id in enumerate(ids):
            conn.execute(
                sa.insert(t.generation_outputs).values(
                    request_id=rid, idx=i, filename=image_id, image_id=image_id
                )
            )
    return rid


def _group_ids() -> dict[str, str | None]:
    with db.sync_conn() as conn:
        rows = conn.execute(sa.select(t.images.c._id, t.images.c.gen_group_id))
        return {r._id: r.gen_group_id for r in rows}


async def test_a_retry_regroups_the_images_it_drops(client, comfy):
    # "shared" came back from an older batch too; "bare" has no metadata.
    older = _batch(["L1:shared"])
    newer = _batch(["L1:kept"])
    failed = _outputs(["L1:shared", "L1:plain", "L1:bare"], newer, 1)
    _scan(["L1:shared", "L1:kept", "L1:plain", "L1:other"])
    _scan(["L1:bare"], None)
    assert _group_ids()["L1:shared"] == f"batch:{newer}"
    r = await client.post(f"/generate/batches/{newer}/requests/{failed}/retry", json={})
    assert r.status_code == 200, r.text
    got = _group_ids()
    assert got["L1:kept"] == f"batch:{newer}"
    assert got["L1:shared"] == f"batch:{older}"
    # The group its metadata gives it, as an image Moiré didn't make.
    assert got["L1:plain"] == got["L1:other"] is not None
    assert got["L1:bare"] is None


async def test_a_deleted_batch_leaves_no_group_behind(client, comfy):
    # A request retried one image at a time keeps its images, hidden; with
    # the rest cleared, the batch goes and takes the links along.
    batch = _batch([])
    rid = _outputs(["L1:a"], batch, 1)
    with db.sync_tx() as conn:
        r = t.generation_requests.c
        conn.execute(
            sa.update(t.generation_requests)
            .where(r.batch_id == batch)
            .values(state=sa.case((r._id == rid, "replaced"), else_="failed"))
        )
    _scan(["L1:a", "L1:b"])
    assert _groups() == [["a"], ["b"]]
    assert await get_generation_manager().clear_failed(batch)
    assert _groups() == [["a", "b"]]


async def test_a_request_finalized_again_regroups_what_it_no_longer_lists(comfy):
    batch = _batch([])
    rid = _outputs(["L1:a"], batch, 1)
    _scan(["L1:a", "L1:b"])
    assert _groups() == [["a"], ["b"]]
    await get_generation_manager()._finalize(rid, "p", {"outputs": {}, "status": {}})
    assert _groups() == [["a", "b"]]


async def test_an_image_two_batches_returned_is_in_the_later_ones_group(client):
    older = _batch(["L1:a", "L1:shared"])
    newer = _batch(["L1:shared", "L1:b"])
    _scan(["L1:a", "L1:shared", "L1:b"])

    async def ids(**params) -> set[str]:
        rows = (await client.get("/images", params=params)).json()
        return {r["_id"].split(":")[1] for r in rows}

    # The viewer's strip reads the group; the batch's own page, all it returned.
    assert await ids(group_id=f"batch:{older}") == {"a"}
    assert await ids(group_id=f"batch:{newer}") == {"shared", "b"}
    assert await ids(gen_batch=older) == {"a", "shared"}
