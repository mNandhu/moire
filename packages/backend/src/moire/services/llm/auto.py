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
POLL_SECONDS = 5

_waiting: dict[str, float] = {}
_task: asyncio.Task | None = None


async def get_settings() -> dict[str, Any]:
    return {**DEFAULTS, **(await app_settings.read(ROW) or {})}


async def put_settings(body: dict[str, Any]) -> dict[str, Any]:
    doc = {k: bool(body.get(k, v)) for k, v in DEFAULTS.items()}
    await app_settings.write(ROW, doc)
    return doc


async def queue(ids: list[str]) -> None:
    """Called by Generate when a run's images are placed."""
    ids = [i for i in ids if i]
    if not ids or client.config() is None:
        return
    settings = await get_settings()
    if not settings["check_generated"]:
        return
    if not settings["check_all"]:
        ids = ids[-1:]
    until = time.time() + WAIT_SECONDS
    for i in ids:
        _waiting.setdefault(i, until)
    global _task
    if _task is None or _task.done():
        _task = asyncio.create_task(_work())


async def _ready(image_id: str) -> bool:
    doc = await find_image(image_id, ["ai", "thumb_key"])
    if doc is None or not doc.get("ai") or not doc.get("thumb_key"):
        return False
    path = storage_fs.thumb_path(doc["thumb_key"])
    return path is not None and path.exists()


async def _work() -> None:
    while _waiting:
        now = time.time()
        for image_id, until in list(_waiting.items()):
            if await feedback.cached(image_id) is not None:
                _waiting.pop(image_id, None)
            elif await _ready(image_id):
                try:
                    await feedback.run(image_id)
                except Exception as e:  # one bad image doesn't stop the rest
                    log.warning("LLM check of %s failed: %s", image_id, e)
                finally:
                    _waiting.pop(image_id, None)
            elif now > until:
                _waiting.pop(image_id, None)
        if _waiting:
            await asyncio.sleep(POLL_SECONDS)


def waiting() -> int:
    return len(_waiting)


def pending(image_id: str) -> bool:
    return image_id in _waiting
