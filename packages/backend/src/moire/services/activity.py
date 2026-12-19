"""Background work the UI should see while it runs.

Work with its own state elsewhere (a library's scan columns, AI jobs, model
downloads, face detection) is read where it lives by ``api/activity``. This
registry is for the rest: work that otherwise leaves no trace until it ends,
such as deleting a library or re-reading prompts. Thread-safe; the scanner's
and reprojection's threads write to it as well as the event loop.
"""

from __future__ import annotations

import itertools
import threading
import time
import uuid
from collections import deque
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Iterator

_lock = threading.Lock()
_tasks: dict[int, "Task"] = {}
_ids = itertools.count(1)
# How many tasks of each kind have ended: work that started and ended
# between two polls still shows up as ended.
_ended: dict[str, int] = {}
# Work someone waits on that has finished (a scan they started, an AI
# tagging run, a generate batch), newest last, for the UI to notify of.
# `seq` counts them; `_boot` tells a restarted server's count from the old.
EVENTS_KEPT = 20
_events: deque[dict[str, Any]] = deque(maxlen=EVENTS_KEPT)
_seq = 0
_boot = uuid.uuid4().hex[:12]


@dataclass
class Task:
    kind: str
    library_id: str | None = None
    total: int | None = None
    done: int = 0
    started_at: float = field(default_factory=time.time)

    def advance(self, n: int = 1) -> None:
        with _lock:
            self.done += n

    def add_total(self, n: int) -> None:
        with _lock:
            self.total = (self.total or 0) + n


@contextmanager
def track(
    kind: str, *, library_id: str | None = None, total: int | None = None
) -> Iterator[Task]:
    """Show ``kind`` of work (on ``library_id``) as running until the block
    exits, however it exits."""
    task = Task(kind, library_id, total)
    with _lock:
        key = next(_ids)
        _tasks[key] = task
    try:
        yield task
    finally:
        with _lock:
            _tasks.pop(key, None)
        note_ended(kind)


def note_ended(kind: str) -> None:
    """Count one piece of ``kind`` of work as ended, for work whose state is
    kept elsewhere (a scan, an AI job, a download) and so isn't tracked here."""
    with _lock:
        _ended[kind] = _ended.get(kind, 0) + 1


def snapshot() -> list[dict[str, Any]]:
    """The running tasks, oldest first."""
    with _lock:
        return [
            {
                "key": f"{task.kind}:{key}",
                "kind": task.kind,
                "library_id": task.library_id,
                "done": task.done,
                "total": task.total,
            }
            for key, task in sorted(_tasks.items())
        ]


def ended() -> dict[str, int]:
    """How many tasks of each kind have ended since the server started."""
    with _lock:
        return dict(_ended)


def running(kind: str) -> set[str]:
    """The libraries with ``kind`` of work running on them."""
    with _lock:
        return {
            task.library_id
            for task in _tasks.values()
            if task.kind == kind and task.library_id
        }


def announce(kind: str, **fields: Any) -> None:
    """Record that ``kind`` of work someone waits on has finished, with what
    the notification says (``status`` "done" or "error", counts, ids)."""
    global _seq
    with _lock:
        _seq += 1
        _events.append({"seq": _seq, "kind": kind, "at": time.time(), **fields})


def events() -> dict[str, Any]:
    """The finished work kept, oldest first, with the newest's ``seq`` and
    the server's ``boot`` (a new one restarts the count)."""
    with _lock:
        return {"boot": _boot, "seq": _seq, "items": list(_events)}
