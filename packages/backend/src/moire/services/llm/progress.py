"""What the model is looking up, as it happens: each lookup said when it
starts (``{"id", "draft", "did"}``) and again when it ends, with what came
back (``"got"``) or as failed (``"failed": true``).

A request that streams (the conversation) sets a sink with :func:`listen`
for the length of its answer; with none set, nothing is said. The sink
lives in a context variable, so the drafts of one answer, each in its own
task, report to the same one; each draft says which it is (:func:`draft`)
and each lookup has its own id, so the same search in two drafts stays two.
Nothing over the sensitivity filter is said, as in the answer's own list.
"""

from __future__ import annotations

import itertools
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any

from ..tags import sensitivity_filter

Sink = Callable[[dict[str, Any]], None]
_sink: ContextVar[tuple[Sink, Iterator[int]] | None] = ContextVar(
    "llm_progress", default=None
)
_draft: ContextVar[int] = ContextVar("llm_progress_draft", default=0)


@contextmanager
def listen(sink: Sink) -> Iterator[None]:
    token = _sink.set((sink, itertools.count(1)))
    try:
        yield
    finally:
        _sink.reset(token)


def draft(index: int) -> None:
    """The draft (0-based) the current task writes: its lookups say so."""
    _draft.set(index)


def _said(did: str) -> bool:
    return bool(did) and sensitivity_filter.text_allowed(did)


def _shown(got: Any) -> str:
    return ", ".join(
        x for x in str(got or "").split(", ") if sensitivity_filter.text_allowed(x)
    )


class Lookup:
    """One lookup on its way: :attr:`got` is what it came back with."""

    def __init__(self, did: str) -> None:
        self.did = did
        self.got: Any = ""
        hit = _sink.get()
        self._sink = hit[0] if hit and _said(did) else None
        self._head = (
            {"id": next(hit[1]), "draft": _draft.get(), "did": did}
            if self._sink and hit
            else {}
        )

    def _say(self, **more: Any) -> None:
        if self._sink:
            self._sink({**self._head, **more})


@contextmanager
def lookup(did: str) -> Iterator[Lookup]:
    """Say ``did`` as it starts, then as it ends: with what the block set in
    ``.got``, or as failed when it raises (the error itself is not said)."""
    step = Lookup(did)
    step._say()
    try:
        yield step
    except BaseException:
        step._say(got="Failed", failed=True)
        raise
    step._say(got=_shown(step.got))


def done(did: str, got: Any = "") -> None:
    """A step said once, already over (a check after the answer)."""
    Lookup(did)._say(got=_shown(got))
