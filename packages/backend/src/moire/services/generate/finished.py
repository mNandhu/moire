"""Requests that have ended, told to what wants to know of their images (the
background checks of :mod:`..llm.auto`, from startup on): Generate itself
knows nothing of them."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

log = logging.getLogger("moire.generate")


@dataclass(frozen=True)
class Finished:
    request_id: int
    #: Its images' ids; None when it ended without running (cancelled, lost).
    images: list[str] | None
    #: Its batch is a private one.
    private: bool
    #: Its batch was queued from a Conversation, for so many images.
    conversation: bool
    count: int


Listener = Callable[[Finished], Awaitable[None]]
_listener: Listener | None = None


def listen(listener: Listener | None) -> None:
    """``listener`` hears of every request that ends from now on, but for
    those of a run, which reads its images itself."""
    global _listener
    _listener = listener


async def tell(done: Finished) -> None:
    """Never fails: nobody listening holds up Generate."""
    if _listener is None:
        return
    try:
        await _listener(done)
    except Exception:
        log.warning("Couldn't pass on finished images", exc_info=True)
