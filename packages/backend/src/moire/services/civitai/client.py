"""CivitAI's public API, read only. Nothing about this install or its user is
sent: only what is looked for. Answers are kept for a few minutes, so going
back and forth between pages asks once."""

from __future__ import annotations

import asyncio
import time
from collections import OrderedDict
from typing import Any

import httpx

from ... import __version__
from ...core.config import settings

SITE = "https://civitai.com"
KEEP_S = 600.0
KEEP_MAX = 400
#: Asked at once at most: it limits how fast one address may ask.
AT_ONCE = 6
#: A question asked over the event loop's life; a test's own loop gets its own.
_gates: dict[int, asyncio.Semaphore] = {}
_kept: OrderedDict[str, tuple[float, Any]] = OrderedDict()


class CivitaiError(RuntimeError):
    """``status`` None: it wasn't reached at all."""

    def __init__(self, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.status = status


def _gate() -> asyncio.Semaphore:
    key = id(asyncio.get_running_loop())
    if key not in _gates:
        _gates.clear()
        _gates[key] = asyncio.Semaphore(AT_ONCE)
    return _gates[key]


async def fetch(path: str, params: dict[str, Any]) -> tuple[int, Any]:
    """One GET: the status and the JSON body (None when it isn't any)."""
    async with httpx.AsyncClient(
        timeout=httpx.Timeout(25.0, connect=8.0),
        headers={"User-Agent": f"moire/{__version__}"},
        follow_redirects=True,
    ) as http:
        r = await http.get(
            f"{settings.civitai_url.rstrip('/')}/api/v1{path}", params=params
        )
    try:
        return r.status_code, r.json()
    except ValueError:
        return r.status_code, None


async def get(path: str, **params: Any) -> dict[str, Any]:
    params = {k: v for k, v in params.items() if v is not None}
    key = str(httpx.URL(path, params=params))
    now = time.monotonic()
    if (hit := _kept.get(key)) and now - hit[0] < KEEP_S:
        return hit[1]
    try:
        async with _gate():
            status, body = await fetch(path, params)
    except httpx.HTTPError as e:
        raise CivitaiError("Couldn't reach CivitAI") from e
    if status == 404:
        raise CivitaiError("CivitAI no longer has this", 404)
    if status == 429:
        raise CivitaiError("CivitAI is limiting requests; try again shortly", 429)
    if status >= 400 or not isinstance(body, dict):
        raise CivitaiError(f"CivitAI answered with an error (HTTP {status})", status)
    _kept[key] = (now, body)
    _kept.move_to_end(key)
    while len(_kept) > KEEP_MAX:
        _kept.popitem(last=False)
    return body


def forget() -> None:
    _kept.clear()
