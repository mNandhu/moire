"""Integration-test harness.

SQLite removes the barrier that kept Moiré's tests pure-logic only: a temp-file
DB spins up with zero infrastructure, so router-level tests can run against a real
database. Each test gets its own DB file (full isolation) and an httpx client
wired to the ASGI app.
"""

from __future__ import annotations

import asyncio
import shutil
from pathlib import Path

import httpx
import pytest
import pytest_asyncio
import sqlalchemy as sa

from moire.core.config import settings
from moire.database import db
from moire.database import schema as t
from moire.services.ai import estimate as ai_estimate
from moire.services.tags import (
    danbooru,
    image_tags,
    sensitivity_filter,
    index as tag_index,
    kinds as tag_kinds,
    sensitivity as tag_sensitivity,
    views as tag_views,
)
from moire.services.generate import lora_words
from moire.services.library import watch
from moire.services.metadata import derive_worker

# Reprojection derives in-thread under test: tests patch `gen_metadata` in
# this process, which a worker process wouldn't see. The worker's own tests
# turn it back on (test_reproject_worker.py).
derive_worker.ENABLED = False


@pytest.fixture(scope="session", autouse=True)
def isolated_storage(tmp_path_factory):
    """Keep the whole run off the real DB and thumbnail folder.

    `temp_db` points the engines at a per-test file, but a test that writes
    without it (or code that builds an engine before it runs) used the
    configured paths, so fixture rows like `L1:a` ended up in the real
    gallery. Logs go with them, and so does the model folder: a checkout in
    use holds a downloaded Danbooru list there, whose aliases (mist is fog)
    change what the tests see. The LLM connection a `.env` names is left out
    for the same reason. The session DB gets the schema, since tests
    without `temp_db` read it; the engines are dropped again after, so none
    stays bound to this setup's event loop.

    A copy of that fresh DB is the template `temp_db` hands each test:
    building the schema costs ~0.3 s, copying the file under a millisecond.
    Disposing the engines checkpoints the WAL, so the one file is the whole DB."""
    global _template_db
    root = tmp_path_factory.mktemp("moire")
    settings.sqlite_path = str(root / "session.db")
    settings.thumb_root = str(root / "thumbs")
    settings.log_dir = str(root / "logs")
    settings.model_cache_dir = str(root / "models")
    # An empty folder would start the real download partway through the run.
    danbooru.ensure_fresh = lambda: None
    for name in ("provider", "base_url", "model", "api_key", "ca_bundle"):
        setattr(settings, f"llm_{name}", "")

    async def _setup():
        await db.reset_engines()
        await db.ensure_schema()
        await db.reset_engines()

    asyncio.run(_setup())
    _template_db = root / "template.db"
    shutil.copyfile(root / "session.db", _template_db)


_template_db: Path | None = None


@pytest.fixture(autouse=True)
def fresh_tag_index():
    """The tag index cache is module-global; drop it around every test so a
    cached aggregation can't leak across DB fixtures. So does lora_words'
    minute-long prompt total."""
    tag_index.reset_for_tests()
    tag_sensitivity.reset_for_tests()
    sensitivity_filter.reset_for_tests()
    tag_views.reset_for_tests()
    lora_words._last_total = None
    ai_estimate._rates = None
    yield
    tag_index.reset_for_tests()
    tag_sensitivity.reset_for_tests()
    sensitivity_filter.reset_for_tests()
    lora_words._last_total = None
    ai_estimate._rates = None


@pytest.fixture(autouse=True)
def plain_writer(monkeypatch):
    """The writer's extra model calls (the clash check) and random settings
    and looks left out, so a test's scripted replies line up with the calls it means.
    ``test_llm_clashes`` calls the real ones."""
    from moire.services.llm import clash, style

    async def no_clashes(*_args, **_kwargs):
        return []

    monkeypatch.setattr(clash, "clashes", no_clashes)
    monkeypatch.setattr(style, "sparks", lambda *_a, **_k: ["park", "library", "beach"])
    monkeypatch.setattr(
        style, "look_sparks", lambda *_a, **_k: ["white_hair", "ponytail", "coat"]
    )


@pytest.fixture(autouse=True)
def no_outline_model(monkeypatch):
    """The outline model not downloaded: the real one may be cached on this
    machine, and every check would then trace its findings with it."""
    from moire.services.ai import outline_model

    outline_model.reset_for_tests()
    monkeypatch.setattr(outline_model.model, "downloaded", lambda cache_dir: False)
    yield
    outline_model.reset_for_tests()


@pytest.fixture(autouse=True)
def no_likeness_model(monkeypatch):
    """The same for the character likeness model."""
    from moire.services.ai import likeness_model

    likeness_model.model.reset_for_tests()
    monkeypatch.setattr(likeness_model.model, "downloaded", lambda cache_dir: False)
    yield
    likeness_model.model.reset_for_tests()


@pytest.fixture(autouse=True)
def fresh_locks(monkeypatch):
    """Locks made at import belong to the first event loop that waits on them,
    and each test runs its own."""
    from moire.services.llm import pictures

    monkeypatch.setattr(db, "_async_write_lock", asyncio.Lock())
    monkeypatch.setattr(pictures, "_files", asyncio.Lock())
    monkeypatch.setattr(pictures, "_held", {})


@pytest_asyncio.fixture
async def temp_db(tmp_path: Path):
    """Point the engines at a fresh temp-file DB holding the schema.

    Puts the session paths back afterwards, so a later test without this
    fixture lands on the session DB, not this test's leftovers."""
    saved = settings.sqlite_path, settings.thumb_root
    settings.sqlite_path = str(tmp_path / "test.db")
    settings.thumb_root = str(tmp_path / "thumbs")
    await db.reset_engines()
    shutil.copyfile(_template_db, settings.sqlite_path)
    yield
    # A folder still watched would write what it finds to the next test's DB.
    if watch._watches:
        await asyncio.to_thread(watch.stop_all)
    await db.reset_engines()
    settings.sqlite_path, settings.thumb_root = saved


@pytest_asyncio.fixture
async def client(temp_db):
    """An httpx client bound to the ASGI app (no network, no lifespan)."""
    from moire.main import API_PREFIX, app

    transport = httpx.ASGITransport(app=app)
    # Every route lives under API_PREFIX; httpx joins a leading-slash path onto
    # the base URL's path, so tests address routes as `/images`, `/tags`, ...
    async with httpx.AsyncClient(
        transport=transport, base_url=f"http://test{API_PREFIX}"
    ) as c:
        yield c


@pytest_asyncio.fixture
async def kit(client, seed):
    """Runs driven by hand against a fake ComfyUI (tests/runs_kit.py)."""
    from tests.runs_kit import ready_kit

    async with ready_kit(client, seed) as k:
        yield k


def _gen_cols(gen: dict | None) -> dict:
    g = gen or {}
    return {
        "gen": gen,
        "gen_model": g.get("model"),
        "gen_workflow_sig": g.get("workflow_sig"),
        "gen_group_id": g.get("group_id"),
        "gen_prompt": g.get("prompt"),
    }


@pytest.fixture
def seed(temp_db):
    """Insert image rows (with derived tag / prompt-term rows) straight into the DB.

    Mirrors what the scanner + reproject would persist, so feed/tag queries have
    realistic data to read.
    """

    def _seed(
        image_id: str,
        *,
        library_id: str = "L1",
        tags: tuple[str, ...] = (),
        gen: dict | None = None,
        width: int | None = None,
        height: int | None = None,
        quarantined: bool = False,
        score: float = 0,
        rating: str | None = None,
        rating_manual: bool = False,
        thumb_key: str | None = None,
        mtime: float | None = None,
        shuffle_key: float | None = None,
    ) -> None:
        tag_list = list(tags)
        flags = tag_kinds.recompute_flags(tag_list)
        with db.sync_tx() as conn:
            conn.execute(
                sa.insert(t.images).values(
                    _id=image_id,
                    library_id=library_id,
                    tags=tag_list,
                    width=width,
                    height=height,
                    quarantined=quarantined,
                    score=score,
                    rating=rating,
                    rating_manual=rating_manual,
                    tag_level=tag_sensitivity.tag_level(tag_list),
                    thumb_key=thumb_key,
                    mtime=mtime,
                    shuffle_key=shuffle_key,
                    **flags,
                    **_gen_cols(gen),
                )
            )
            rows = image_tags._tag_rows(image_id, tag_list)
            if rows:
                conn.execute(sa.insert(t.image_tags), rows)
            terms = list(dict.fromkeys((gen or {}).get("prompt_terms", [])))
            if terms:
                conn.execute(
                    sa.insert(t.image_gen_terms),
                    [
                        {
                            "image_id": image_id,
                            "term": term,
                            "weight": (gen.get("prompt_weights") or {}).get(term, 1.0),
                        }
                        for term in terms
                    ],
                )

    return _seed


@pytest.fixture(autouse=True)
def _no_brief_capture(request, monkeypatch):
    """Chat writes and edits also make the brief's own capture call. Tests
    that mock the chat answer for the write or edit keep it out, so their
    calls and answers are the edit's alone; test_llm_brief tests it."""
    if request.module.__name__.endswith("test_llm_brief"):
        return
    from unittest.mock import AsyncMock

    from moire.services.llm import brief_capture

    monkeypatch.setattr(brief_capture, "capture", AsyncMock(return_value={}))
