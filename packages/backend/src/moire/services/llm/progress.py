"""What the model is looking up, as it happens: each lookup said when it
starts (``{"did": ...}``) and again with what came back (``{"did", "got"}``).

A request that streams (the conversation) sets a sink with :func:`listen`
for the length of its answer; with none set, :func:`started` and
:func:`done` do nothing. The sink lives in a context variable, so the
drafts of one answer, each in its own task, report to the same one.
Nothing over the sensitivity filter is said, as in the answer's own list.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

from ..tags import sensitivity_filter

Sink = Callable[[dict[str, Any]], None]
_sink: ContextVar[Sink | None] = ContextVar("llm_progress", default=None)


@contextmanager
def listen(sink: Sink) -> Iterator[None]:
    token = _sink.set(sink)
    try:
        yield
    finally:
        _sink.reset(token)


def _said(did: str) -> bool:
    return bool(did) and sensitivity_filter.text_allowed(did)


def started(did: str) -> None:
    sink = _sink.get()
    if sink and _said(did):
        sink({"did": did})


def done(did: str, got: Any = "") -> None:
    sink = _sink.get()
    if sink and _said(did):
        shown = ", ".join(
            x for x in str(got or "").split(", ") if sensitivity_filter.text_allowed(x)
        )
        sink({"did": did, "got": shown})
