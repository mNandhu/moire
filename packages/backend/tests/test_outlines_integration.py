"""The outlines of what an AI check found: traced by an optional model, kept
apart from the check, and served only for the findings shown. The model itself
is never loaded here."""

import asyncio
from types import SimpleNamespace
import base64
import io

import numpy as np
import pytest
import sqlalchemy as sa
from PIL import Image

from moire.database import db
from moire.database import schema as t
from moire.services import activity
from moire.services.ai import outline_model, tagger_download
from moire.services.ai.settings import clean_settings_patch
from moire.services.library import storage_fs
from moire.services.llm import feedback, outlines

ID = "L1:a.png"
LAKE, BOAT, LOGO = [0.1, 0.2, 0.4, 0.5], [0.5, 0.5, 0.75, 0.9], [0.0, 0.0, 0.2, 0.1]
SHAPE = {"bounds": [0.1, 0.2, 0.4, 0.5], "mask": "data:image/png;base64,AA=="}


def _check(at=1.0, **over):
    found = {"verdict": "tagger_missed", "note": ""}
    return {
        "image_id": ID,
        "model": "local",
        "at": at,
        "summary": "",
        "missed": [
            {"tag": "lake", "regions": [LAKE, BOAT], **found},
            {"tag": "boat", "regions": [BOAT], **found},
        ],
        "unwanted": [{"what": "logo", "note": "", "regions": [LOGO]}],
        "fixes": [],
        **over,
    }


@pytest.fixture
def traced(seed, monkeypatch):
    """An image with a thumbnail, the model "downloaded", and a stand-in for
    it that finds every outline but the logo's. The boxes it was asked."""
    thumb = io.BytesIO()
    Image.new("RGB", (30, 40)).save(thumb, "WEBP")
    # Rated, so the sensitivity filter hides findings and not the image.
    key = storage_fs.put_thumb("L1", ID, thumb.getvalue())
    seed(ID, thumb_key=key, rating="general", rating_manual=True)
    asked: list[list[list[float]]] = []

    def trace(path, boxes, cache_dir):
        asked.append(boxes)
        return [None if b == LOGO else SHAPE for b in boxes]

    monkeypatch.setattr(outline_model, "downloaded", lambda cache_dir: True)
    monkeypatch.setattr(outline_model, "trace", trace)
    return asked


async def _keep(check):
    """A finished check, as if made of the image as it is now."""
    doc = await feedback.find_image(ID, feedback._FIELDS)
    check = {**check, "input": feedback.fingerprint(doc)}
    await feedback._save(check)
    return check


async def _get(client):
    resp = await client.get(f"/llm/outlines/{ID}")
    assert resp.status_code == 200, resp.text
    return resp.json()


def _boxes(got):
    return [o["box"] for o in got["outlines"]]


def _rows():
    with db.sync_conn() as conn:
        return conn.execute(sa.select(t.image_outlines)).mappings().all()


async def test_an_old_check_gets_its_outlines_on_the_first_look(client, traced):
    assert (await client.get(f"/llm/outlines/{ID}")).status_code == 404
    await _keep(_check())
    got = await _get(client)
    assert got["ready"] and _boxes(got) == [LAKE, BOAT, LOGO]
    # The one without a clean outline says so, beside those with one.
    assert [bool(o["mask"]) for o in got["outlines"]] == [True, True, False]
    assert await _get(client) == got
    assert traced == [[LAKE, BOAT, LOGO]]  # each box once, then remembered
    # The check itself never carries them (it goes into chat context).
    check = (await client.get(f"/llm/feedback/{ID}")).json()
    assert "mask" not in str(check) and "bounds" not in str(check)


async def test_looks_at_once_trace_once(client, traced):
    await _keep(_check())
    a, b = await asyncio.gather(_get(client), _get(client))
    assert a == b and len(traced) == 1


async def test_a_finding_the_filter_hides_has_no_outline(client, traced):
    await _keep(_check())
    assert len((await _get(client))["outlines"]) == 3
    await client.post("/sensitivity/tags", json={"tag": "lake", "level": "explicit"})
    await client.post("/sensitivity", json={"max_level": "general"})
    # Kept, but not served; the box the shown finding shares still is.
    assert len(_rows()[0]["outlines"]) == 3
    assert _boxes(await _get(client)) == [BOAT, LOGO]


async def test_a_filter_turned_on_while_tracing_counts(client, traced, monkeypatch):
    await _keep(_check())
    real = outline_model.trace_image

    async def slow(path, boxes):
        found = await real(path, boxes)
        await client.post(
            "/sensitivity/tags", json={"tag": "lake", "level": "explicit"}
        )
        await client.post("/sensitivity", json={"max_level": "general"})
        return found

    monkeypatch.setattr(outline_model, "trace_image", slow)
    assert _boxes(await _get(client)) == [BOAT, LOGO]


async def test_without_the_model_nothing_is_kept(client, traced, monkeypatch):
    await _keep(_check())
    monkeypatch.setattr(outline_model, "downloaded", lambda cache_dir: False)
    assert await _get(client) == {"ready": False, "outlines": []}
    assert not traced and not _rows()
    monkeypatch.setattr(outline_model, "downloaded", lambda cache_dir: True)
    assert (await _get(client))["ready"]


async def test_switched_off_neither_traces_nor_serves(client, traced):
    await _keep(_check())
    await _get(client)
    saved = await client.post("/ai/settings", json={"insight_outlines": False})
    assert saved.json()["insight_outlines"] is False
    assert await _get(client) == {"ready": False, "outlines": []}
    await _keep(_check(at=2.0))
    outlines.make_soon(_check(at=2.0))
    await outlines.idle()
    assert len(traced) == 1


async def test_switched_off_while_waiting_its_turn(client, traced):
    await _keep(_check())
    async with outline_model.busy():
        look = asyncio.create_task(_get(client))
        await asyncio.sleep(0.05)
        await client.post("/ai/settings", json={"insight_outlines": False})
    assert await look == {"ready": False, "outlines": []}
    assert not traced


async def test_a_failure_is_not_remembered_as_no_outline(client, traced, monkeypatch):
    await _keep(_check())
    good = outline_model.trace

    def broken(*args):
        raise RuntimeError("bad model file")

    monkeypatch.setattr(outline_model, "trace", broken)
    got = await _get(client)
    assert got["ready"] and not any(o["mask"] for o in got["outlines"])
    assert not _rows()
    monkeypatch.setattr(outline_model, "trace", good)
    assert any(o["mask"] for o in (await _get(client))["outlines"])


async def test_a_missing_thumbnail_is_a_failure_too(client, traced):
    outlined = await outlines.of_check(_check(image_id="L1:gone.png"))
    assert not any(o["mask"] for o in outlined["outlines"])
    assert not traced and not _rows()


async def test_an_older_checks_outlines_never_replace_a_newer_ones(client, traced):
    new, old = _check(at=2.0), _check(at=1.0, unwanted=[])
    await outlines.of_check(await _keep(new))
    await outlines.of_check(await _keep(old))
    (row,) = _rows()
    assert row["at"] == 2.0 and len(row["outlines"]) == 3
    newest = _check(at=3.0, missed=[])
    await outlines.of_check(await _keep(newest))
    (row,) = _rows()
    assert row["at"] == 3.0 and [o["box"] for o in row["outlines"]] == [LOGO]


async def test_a_check_makes_its_outlines_without_waiting(client, traced, monkeypatch):
    async def judge(*args):
        return {
            "missed": [],
            "unwanted": [{"what": "logo", "note": "", "boxes": [[0, 0, 100, 200]]}],
            "fixes": [],
            "summary": "",
        }

    async def probe(cfg):
        return {"vision": True, "model": "local"}

    monkeypatch.setattr(feedback, "judge", judge)
    monkeypatch.setattr(
        feedback.client, "config", lambda: SimpleNamespace(provider="custom")
    )
    monkeypatch.setattr(feedback.client, "probe", probe)
    async with outline_model.busy():  # another picture is being traced
        assert (await feedback.run(ID))["unwanted"][0]["regions"] == [LOGO]
        assert not traced
    await outlines.idle()
    assert traced == [[LOGO]] and len(_rows()) == 1


async def test_deleting_the_image_deletes_its_outlines(client, traced):
    await outlines.of_check(await _keep(_check()))
    with db.sync_tx() as conn:
        conn.execute(sa.delete(t.images))
    assert not _rows()


async def test_the_model_is_dropped_once_idle(traced, monkeypatch):
    dropped = asyncio.Event()
    loop = asyncio.get_running_loop()
    monkeypatch.setattr(outline_model, "IDLE_SECONDS", 0.01)
    monkeypatch.setattr(
        outline_model, "unload", lambda: loop.call_soon_threadsafe(dropped.set)
    )
    await outline_model.trace_image("x", [LAKE])
    await asyncio.wait_for(dropped.wait(), 5)


async def test_status_and_download(client, monkeypatch, tmp_path):
    manager = tagger_download.ModelDownloadManager()
    monkeypatch.setattr(outline_model, "get_download_manager", lambda: manager)
    going = asyncio.Event()

    async def fetch(st):
        st.files = [
            tagger_download.DownloadFileState("a", "u", "p", downloaded=5, total=10)
        ]
        await going.wait()

    monkeypatch.setattr(manager, "_download_all", fetch)

    async def cache():
        return str(tmp_path)

    monkeypatch.setattr(outline_model, "model_cache_dir", cache)
    monkeypatch.setattr(
        outline_model, "resolved_model_target", lambda s: ("", str(tmp_path))
    )
    status = (await client.get("/ai/outlines")).json()
    assert (status["enabled"], status["downloaded"]) == (True, False)
    before = activity.ended().get("outline_download", 0)
    started = (await client.post("/ai/outlines/download")).json()
    assert started["download"]["status"] == "downloading"
    await asyncio.sleep(0)
    items = outline_model.activity_items(str(tmp_path))
    assert items == [
        {
            "key": "outline-download",
            "kind": "outline_download",
            "unit": "bytes",
            "done": 5,
            "total": 10,
        }
    ]
    assert (await client.post("/ai/outlines/download-cancel")).json()["ok"] is True
    with pytest.raises(asyncio.CancelledError):
        await manager.wait(model_repo=outline_model.MODEL, cache_dir=str(tmp_path))
    assert activity.ended()["outline_download"] == before + 1
    assert outline_model.activity_items(str(tmp_path)) == []


def test_the_setting_is_a_switch():
    assert clean_settings_patch({"insight_outlines": 0}) == {"insight_outlines": False}


def test_every_region_counts_once():
    assert outlines.boxes_of(_check()) == [LAKE, BOAT, LOGO]
    assert outlines.boxes_of({"missed": None}) == []


def test_large_parts_keeps_all_but_the_specks():
    mask = np.zeros((20, 20), bool)
    mask[2:12, 2:12] = True
    mask[14:18, 14:18] = True  # 16 of 100: a second part
    mask[12, 12] = True  # joined through a corner
    mask[0, 19] = True  # a speck
    got = outline_model.large_parts(mask, 0.12)
    mask[0, 19] = False
    assert (got == mask).all()
    assert not outline_model.large_parts(np.zeros((4, 4), bool), 0.1).any()


def test_large_parts_joins_what_meets_further_down():
    mask = np.zeros((6, 9), bool)
    mask[:, [0, 8]] = mask[5] = True  # a U: two runs a row, one part
    mask[0:2, 4] = True  # a stub inside it
    got = outline_model.large_parts(mask, 0.5)
    assert got[:, [0, 8]].all() and not got[0:2, 4].any()


def test_a_shape_is_solid_inside_and_soft_at_the_edge():
    mask = np.zeros((200, 200), bool)
    mask[50:150, 50:150] = True
    mask[100, 100] = False  # a pinhole
    mask[70:90, 70:90] = False  # a real gap
    alpha = outline_model.soft_shape(mask)
    assert alpha[100, 100] == 1 and alpha[80, 80] == 0 and alpha[0, 0] == 0
    assert 0 < alpha[100, 50] < 1


def test_silhouette_is_cropped_to_the_shape():
    alpha = np.zeros((40, 20))
    alpha[10:20, 5:15] = 1
    got = outline_model.silhouette(alpha)
    assert got["bounds"] == [0.25, 0.25, 0.75, 0.5]
    png = base64.b64decode(got["mask"].split(",")[1])
    with Image.open(io.BytesIO(png)) as img:
        assert img.size == (10, 10) and img.getpixel((5, 5)) == (255, 255)
    assert outline_model.silhouette(np.zeros((4, 4))) is None


def test_trace_asks_for_each_box_and_drops_the_unsure(monkeypatch, tmp_path):
    path = tmp_path / "a.webp"
    Image.new("RGB", (300, 400)).save(path)
    boxes = []

    class Encoder:
        def run(self, _, feed):
            assert feed["input_image"].shape == (1024, 768, 3)
            return (np.zeros((1, 256, 64, 64), np.float32),)

    class Decoder:
        def run(self, _, feed):
            boxes.append(feed["point_coords"].tolist())
            masks = np.full((1, 4, 1024, 768), -9.0, np.float32)
            masks[0, 2, 256:512, 192:384] = 9
            sure = 0.95 if len(boxes) == 1 else 0.85
            return masks, np.array([[0.1, 0.2, sure, 0.3]]), None

    monkeypatch.setattr(outline_model, "_load", lambda c: (Encoder(), Decoder()))
    first, second = outline_model.trace(str(path), [[0.25, 0.25, 0.5, 0.5], LAKE], "")
    assert boxes[0] == [[[192, 256], [384, 512]]]
    assert np.allclose(first["bounds"], [0.25, 0.25, 0.5, 0.5], atol=0.01)
    assert second is None


def _replace_thumbnail():
    thumb = io.BytesIO()
    Image.new("RGB", (31, 41), "white").save(thumb, "WEBP")
    storage_fs.put_thumb("L1", ID, thumb.getvalue())


async def test_a_thumbnail_replaced_during_a_check_leaves_it_outdated(
    traced, monkeypatch
):
    async def judge(*args):
        _replace_thumbnail()
        return {"unwanted": [{"what": "logo", "boxes": [[0, 0, 100, 200]]}]}

    monkeypatch.setattr(feedback, "judge", judge)
    monkeypatch.setattr(
        feedback.client, "config", lambda: SimpleNamespace(provider="custom")
    )

    async def probe(cfg):
        return {"vision": True, "model": "local"}

    monkeypatch.setattr(feedback.client, "probe", probe)
    assert (await feedback.run(ID))["outdated"]
    assert (await feedback.cached(ID, outdated=True))["outdated"]
    await outlines.idle()
    assert not traced and not _rows()


async def test_an_outline_waiting_to_trace_rechecks_the_thumbnail(traced):
    check = await _keep(_check())
    _replace_thumbnail()
    result = await outlines.of_check(check)
    assert not any(o["mask"] for o in result["outlines"])
    assert not traced and not _rows()


async def test_an_identical_box_in_a_new_check_uses_its_own_mask(
    client, traced, monkeypatch
):
    await _keep(_check(at=1))
    real = outlines.of_check

    async def changed(check):
        result = await real(check)
        if check["at"] == 1:
            await _keep(_check(at=2))
        else:
            for entry in result["outlines"]:
                entry["mask"] = "new mask"
        return result

    monkeypatch.setattr(outlines, "of_check", changed)
    result = await _get(client)
    assert result["outlines"] and all(
        o["mask"] == "new mask" for o in result["outlines"]
    )
