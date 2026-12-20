"""Checking Generate's outputs as they arrive, when the setting is on.

A finished run knows its images' ids before the scan has read them and the
tagger has tagged them, so each id waits here until its image has a
thumbnail and AI tags (or gives up after ``WAIT_SECONDS``), then gets one
feedback run. One at a time: the LLM server is shared with the user's own
checks.
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from .. import app_settings
from ..ai import settings as ai_settings
from ..library import storage_fs
from ..tags.image_tags import find_image
from . import client, feedback

log = logging.getLogger(__name__)

ROW = "llm"
DEFAULTS: dict[str, Any] = {
    "check_generated": False,
    "show_insights": True,
    "attach_latest": False,
    "suggest_fixes": True,
    "check_all": False,
}
WAIT_SECONDS = 15 * 60
# How long an id with no row is waited for: the scan usually reads a placed
# output within seconds, and an output outside every library, deleted or
# hidden by the sensitivity filter never gets one.
MISSING_SECONDS = 2 * 60
POLL_SECONDS = 5
# Conversation checks every image of a batch up to this many; a bigger batch
# falls back to the user's own setting rather than a vision call per image.
EVERY_OUTPUT_MAX = 16

_waiting: dict[str, float] = {}
# Ids whose check failed or gave up waiting, with why: asked for again only
# on request.
_failed: dict[str, str] = {}
_task: asyncio.Task | None = None


# Whether the writer gets the user's taste profile (what sets their liked
# images apart), kept apart for a local server and a hosted API: the profile
# stays on the user's machine unless they send it to a company themselves.
TASTE = {"taste_local": True, "taste_hosted": False}


def _taste_key() -> str:
    return "taste_hosted" if client.hosted() else "taste_local"


async def get_settings() -> dict[str, Any]:
    """The settings, ``use_taste`` read for the connection in use."""
    saved = await app_settings.read(ROW) or {}
    doc = {**DEFAULTS, **TASTE, **saved}
    return {
        **{k: doc[k] for k in DEFAULTS},
        "use_taste": bool(doc[_taste_key()]),
    }


async def put_settings(body: dict[str, Any]) -> dict[str, Any]:
    saved = await app_settings.read(ROW) or {}
    doc = {k: bool(body.get(k, v)) for k, v in DEFAULTS.items()}
    for k, v in TASTE.items():
        doc[k] = bool(saved.get(k, v))
    if body.get("use_taste") is not None:
        doc[_taste_key()] = bool(body["use_taste"])
    await app_settings.write(ROW, doc)
    return await get_settings()


async def queue(ids: list[str], *, all_outputs: bool = False) -> None:
    """Called by Generate when a run's images are placed."""
    ids = [i for i in ids if i]
    if not ids or client.config() is None:
        return
    settings = await get_settings()
    if not settings["check_generated"]:
        return
    if not all_outputs and not settings["check_all"]:
        ids = ids[-1:]
    _enqueue(ids)


async def ask(image_id: str) -> None:
    """One image's check, asked for (Conversation's review): queued whatever
    the setting, so it waits for its thumbnail and tags like the rest."""
    if client.config() is None:
        _failed[image_id] = "No LLM is set up"
        return
    _enqueue([image_id])


def _enqueue(ids: list[str]) -> None:
    until = time.time() + WAIT_SECONDS
    for i in ids:
        _failed.pop(i, None)
        _waiting.setdefault(i, until)
    global _task
    if _task is None or _task.done():
        _task = asyncio.create_task(_work())


async def _ready(image_id: str) -> bool | None:
    """True once the image has a thumbnail, and its AI tags too when
    auto-tagging will bring them (the check reads them); ``None`` when it is
    unavailable (not scanned yet, deleted, or hidden by the sensitivity filter)."""
    doc = await find_image(image_id, ["ai", "thumb_key"])
    if doc is None:
        return None
    if not doc.get("thumb_key"):
        return False
    if not doc.get("ai") and (await ai_settings.get_ai_settings()).get("auto_tag"):
        return False
    path = storage_fs.thumb_path(doc["thumb_key"])
    return path is not None and path.exists()


async def _step(image_id: str, until: float) -> bool:
    """One look at a waiting image: True when it is done waiting."""
    if await feedback.cached(image_id) is not None:
        return True
    ready = await _ready(image_id)
    if ready:
        await feedback.run(image_id)
        return True
    if ready is None:  # placement can finish before the scan creates the row
        until -= WAIT_SECONDS - MISSING_SECONDS
    if time.time() > until:
        _failed[image_id] = "The image wasn't ready in time"
        return True
    return False


async def _work() -> None:
    while _waiting:
        for image_id, until in list(_waiting.items()):
            try:
                done = await _step(image_id, until)
            except asyncio.CancelledError:
                raise
            except Exception as e:  # one bad image doesn't stop the rest
                log.warning("LLM check of %s failed: %s", image_id, e)
                _failed[image_id] = str(e) or "The check failed"
                done = True
            if done:
                _waiting.pop(image_id, None)
        if _waiting:
            await asyncio.sleep(POLL_SECONDS)


async def stop() -> None:
    """At shutdown: the worker ends; what it waited for is dropped."""
    global _task
    if _task is not None:
        _task.cancel()
        await asyncio.gather(_task, return_exceptions=True)
        _task = None
    _waiting.clear()
    _failed.clear()


def waiting() -> int:
    return len(_waiting)


def pending(image_id: str) -> bool:
    return image_id in _waiting


def failed(image_id: str) -> str:
    """Why the image's last queued check failed ("": it didn't)."""
    return _failed.get(image_id, "")
