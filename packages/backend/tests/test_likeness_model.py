"""The optional model that says how alike two characters are, and the ties it
breaks in an experiment towards a reference."""

from __future__ import annotations

import asyncio
import hashlib
import io

import httpx
import numpy as np
import pytest
from PIL import Image

from moire.services import activity
from moire.services.ai import likeness_model, tagger_download
from moire.services.ai.settings import clean_settings_patch
from moire.services.llm import matching


def picture(color: str) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (30, 50), color).save(buf, "PNG")
    return buf.getvalue()


class Session:
    """Features are a picture's mean colour, distances how far those are."""

    def __init__(self, run):
        self._run = run

    def get_inputs(self):
        return [type("I", (), {"name": "input"})()]

    def run(self, _, feed):
        return [self._run(feed["input"])]


@pytest.fixture
def model(monkeypatch):
    def features(x):
        assert x.shape == (1, 3, 384, 384) and x.dtype == np.float32
        return x.mean((2, 3))

    def metric(x):
        return np.abs(x[:, None] - x[None]).mean(2)

    monkeypatch.setattr(
        likeness_model, "_load", lambda c: (Session(features), Session(metric))
    )
    monkeypatch.setattr(likeness_model, "downloaded", lambda c: True)


def test_an_image_is_measured_against_every_reference(model):
    red, blue = picture("red"), picture("blue")
    assert likeness_model.measure([red], [red, blue], "") == pytest.approx(
        [0, likeness_model.measure([blue], [red], "")[0]], abs=1e-5
    )
    both = likeness_model.measure([red, blue], [red], "")[0]
    assert both == pytest.approx(likeness_model.measure([blue], [red], "")[0] / 2)


async def test_it_breaks_a_tie_only_for_a_character_it_knows(client, monkeypatch):
    far: list = []

    async def distances(references, images):
        return far

    monkeypatch.setattr(likeness_model, "distances", distances)

    async def says(*d: float) -> int | None:
        far[:] = d
        return await matching.nearer([b""], b"", b"")

    assert await says(0.1, 0.05) is None  # not downloaded
    monkeypatch.setattr(likeness_model, "downloaded", lambda c: True)
    assert await says(0.1, 0.05) == 1
    assert await says(0.05, 0.3) == -1
    assert await says(0.1, 0.095) == 0
    assert await says(0.3, 0.2) is None
    assert await says(0.1) is None  # it failed: the tagger is asked
    await client.post("/ai/settings", json={"character_likeness": False})
    assert await says(0.1, 0.05) is None


async def test_it_is_dropped_once_idle(client, model, monkeypatch):
    dropped, loop = asyncio.Event(), asyncio.get_running_loop()
    monkeypatch.setattr(likeness_model, "IDLE_SECONDS", 0.01)
    monkeypatch.setattr(
        likeness_model, "unload", lambda: loop.call_soon_threadsafe(dropped.set)
    )
    await likeness_model.distances([picture("red")], [picture("blue")])
    await asyncio.wait_for(dropped.wait(), 5)


async def test_status_and_download(client, monkeypatch, tmp_path):
    manager = tagger_download.ModelDownloadManager()
    monkeypatch.setattr(likeness_model, "get_download_manager", lambda: manager)
    going = asyncio.Event()

    async def fetch(st):
        st.files = [
            tagger_download.DownloadFileState("a", "u", "p", downloaded=5, total=10)
        ]
        await going.wait()

    monkeypatch.setattr(manager, "_download_all", fetch)

    async def cache():
        return str(tmp_path)

    monkeypatch.setattr(likeness_model, "model_cache_dir", cache)
    monkeypatch.setattr(
        likeness_model, "resolved_model_target", lambda s: ("", str(tmp_path))
    )
    status = (await client.get("/ai/likeness")).json()
    assert (status["enabled"], status["downloaded"]) == (True, False)
    before = activity.ended().get("likeness_download", 0)
    started = (await client.post("/ai/likeness/download")).json()
    assert started["download"]["status"] == "downloading"
    await asyncio.sleep(0)
    (item,) = likeness_model.activity_items(str(tmp_path))
    assert (item["kind"], item["done"], item["total"]) == ("likeness_download", 5, 10)
    assert (await client.post("/ai/likeness/download-cancel")).json()["ok"] is True
    with pytest.raises(asyncio.CancelledError):
        await manager.wait(model_repo=likeness_model.MODEL, cache_dir=str(tmp_path))
    assert activity.ended()["likeness_download"] == before + 1


async def test_only_the_file_expected_is_kept(monkeypatch, tmp_path):
    body = b"a model"
    served = [b"<html>sign in</html>", body]

    def answer(_request):
        return httpx.Response(200, content=served.pop(0))

    real = httpx.AsyncClient
    monkeypatch.setattr(
        tagger_download.httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(answer), **kw),
    )
    f = tagger_download.RemoteFile(
        "m.onnx", "https://x/m", str(tmp_path / "m.onnx"), len(body),
        hashlib.sha256(body).hexdigest(),
    )  # fmt: skip
    manager = tagger_download.ModelDownloadManager()

    async def fetch() -> str:
        await manager.start(
            model_repo="r", cache_dir="c", files=[f], kind="likeness_download"
        )
        await manager.wait(model_repo="r", cache_dir="c")
        return manager.get_state(model_repo="r", cache_dir="c").status

    assert await fetch() == "error" and not (tmp_path / "m.onnx").exists()
    # One cut short on disk is fetched again.
    (tmp_path / "m.onnx").write_bytes(b"a mo")
    assert not f.there()
    assert await fetch() == "done" and f.there()


def test_the_setting_is_a_switch():
    patch = {"character_likeness": 0}
    assert clean_settings_patch(patch) == {"character_likeness": False}
