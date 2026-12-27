"""Generate's conversations, kept for every browser
(docs/dev/llm-integration-plan.md, "Conversations on every device").

A conversation is a header and its parts (a turn, a brief entry, the
recipe...), each a JSON object under an id the browsers agree on. Nothing is
merged here: a write names the revision it was made on, and one made on an
older revision writes nothing and gets the parts it missed. The browser
merges those and writes again.

Private turns stay in the browser that wrote them: all that is taken of one
is its place, and a part marked private anywhere inside is refused. Refusals
name the part's id, never what was in it. An image added to a turn is kept
while a turn taken here names it (:mod:`pictures`), so a private one never is.
"""

from __future__ import annotations

import json
import math
import re
import time
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from ...database import schema as t
from ...database.db import async_conn, async_tx
from ..generate.runs import engine as run_engine, store as run_store
from . import pattern_store, pictures, trial_store
from .trial_store import NotFound, thread_key

_C, _P = t.conversations, t.conversation_parts

#: The kinds of part a conversation has, each with the fields it may hold
#: (None: checked by the browsers alone, they read every field leniently).
_KINDS: dict[str, set[str] | None] = {
    "name": {"name"},
    "desk": {"draft", "seen", "locks", "active", "selections", "branch"},
    "top": {"n"},
    "number": {"image"},
    "turn": None,
    # The checkpoint comparison of a turn's answer (`advice.card`).
    "advice": None,
    "branch": {"baseline", "parent", "created"},
    "left": {"draft"},
    "feel": None,
    "item": None,
    "verdict": None,
    "gone": None,
    "removed": {"text"},
    "compare": None,
    "card": None,
    # A run started in it: its place in the log, and whether its card was
    # closed. The rest is the run's own.
    "run": {"after", "at", "dismissed"},
}
_PART = re.compile(r"([a-z]+)((?::[A-Za-z0-9_-]{1,40}){0,2})")
#: What a private turn leaves here.
_PLACE = {"private", "order"}
#: What the browser keeps of a conversation for itself, by the thread's
#: field names: never taken, on any part.
_OWN = {"text", "staged", "sending", "draftMemory", "undo", "kept"}
#: The longest one part can be (a turn with a batch's recipe is a few KB).
MAX_PART = 2_000_000
MAX_NAME = 300


class Deleted(LookupError):
    """The conversation was deleted: nothing more is kept under its key."""


def _number(x: Any) -> bool:
    return isinstance(x, int | float) and not isinstance(x, bool) and math.isfinite(x)


def _marked_private(x: Any) -> bool:
    if isinstance(x, dict):
        return bool(x.get("private")) or any(_marked_private(v) for v in x.values())
    return isinstance(x, list) and any(_marked_private(v) for v in x)


def _attachment(x: Any) -> bool:
    """Whether a turn's attachment names an image: never the image itself."""
    if not isinstance(x, dict) or len(x) != 1:
        return False
    return pictures.is_id(x.get("picture")) or (
        isinstance(x.get("library"), str) and len(x["library"]) <= 4000
    )


def acceptable(part: str, data: Any) -> bool:
    """Whether ``data`` (None: a delete) can be kept as part ``part``. Pure."""
    m = _PART.fullmatch(part)
    if not m:
        return False
    # Of a kind no longer written too: a browser with one takes it back.
    if data is None:
        return True
    if m[1] not in _KINDS:
        return False
    if not isinstance(data, dict):
        return False
    if m[1] == "turn":
        if not _number(data.get("order")):
            return False
        if data.get("private"):
            return data["private"] is True and set(data) <= _PLACE
        if not all(_attachment(a) for a in pictures.attachments(data)):
            return False
    if _marked_private(data):
        return False
    fields = _KINDS[m[1]]
    # "text" is a brief entry's own words; the message box is no part at all.
    own = _OWN - {"text"} if m[1] in ("feel", "item", "removed") else _OWN
    if own & set(data) or (fields is not None and not set(data) <= fields):
        return False
    if m[1] == "name" and not isinstance(data.get("name"), str):
        return False
    return len(json.dumps(data)) <= MAX_PART


async def listing() -> list[dict[str, Any]]:
    """The conversations, latest first: what a list shows, and the revision
    to tell which changed. None of their parts."""
    q = (
        sa.select(_C.c._id, _C.c.name, _C.c.last, _C.c.rev)
        .where(_C.c.deleted_at.is_(None))
        .order_by(_C.c.last.desc(), _C.c._id)
    )
    async with async_conn() as conn:
        rows = await conn.execute(q)
        return [
            {"key": r._id, "name": r.name, "last": r.last, "rev": r.rev} for r in rows
        ]


async def _header(conn, key: str):
    row = (await conn.execute(sa.select(_C).where(_C.c._id == key))).first()
    if row is not None and row.deleted_at is not None:
        raise Deleted("this conversation was deleted")
    return row


async def _changed(conn, row, since: int) -> dict[str, Any]:
    q = sa.select(_P.c.part, _P.c.data, _P.c.by).where(
        _P.c.conversation_id == row._id, _P.c.rev > since
    )
    # Read from the start, what was deleted since is of no interest.
    if since <= 0:
        q = q.where(_P.c.data.is_not(None))
    parts = [
        {"id": p.part, "data": p.data, "by": p.by}
        for p in await conn.execute(q.order_by(_P.c.rev, _P.c.part))
    ]
    return {"rev": row.rev, "last": row.last, "parts": parts}


async def read(key: str, since: int = 0) -> dict[str, Any]:
    """The parts changed after revision ``since`` (``data`` None: deleted),
    all of them for 0, with the revision they bring a browser to."""
    key = thread_key(key)
    async with async_conn() as conn:
        row = await _header(conn, key)
        if row is None:
            raise NotFound("no such conversation")
        got = await _changed(conn, row, since)
    return _wanting(got, await pictures.missing(key))


def _wanting(answer: dict[str, Any], missing: list[str]) -> dict[str, Any]:
    """``answer`` with the images the conversation names that aren't here,
    for a browser that has them to send."""
    return {**answer, "missing": missing} if missing else answer


async def write(
    key: str, rev: int, last: float, parts: dict[str, Any], by: str = ""
) -> dict[str, Any]:
    """Keeps ``parts`` (None deletes one), made on revision ``rev``: 0 for a
    conversation not here yet. Made on an older one, nothing is written and
    the answer is ``behind`` with the parts missed. ``refused`` names those
    not taken; the rest are kept."""
    key = thread_key(key)
    answer = await _write(key, rev, last, parts, by)
    if answer.get("behind"):
        return _wanting(answer, await pictures.missing(key))
    if not any(p.startswith("turn:") for p in parts):
        return answer
    return _wanting(answer, await pictures.settle(key))


async def _write(
    key: str, rev: int, last: float, parts: dict[str, Any], by: str
) -> dict[str, Any]:
    refused = sorted(p for p, data in parts.items() if not acceptable(p, data))
    taken = {p: data for p, data in parts.items() if p not in refused}
    async with async_tx() as conn:
        row = await _header(conn, key)
        if row is None and rev > 0:
            raise NotFound("no such conversation")
        if row is not None and row.rev != rev:
            # One restored from a backup is behind the browser: read whole.
            return {
                "behind": True,
                **await _changed(conn, row, rev if rev < row.rev else 0),
            }
        if row is None and not taken:
            return {"rev": 0, "refused": refused}
        now = rev + 1
        name = (taken.get("name") or {}).get("name", "")[:MAX_NAME]
        head: dict[str, Any] = {"rev": now, "last": max(last, row.last if row else 0)}
        if "name" in taken:
            head["name"] = name
        if row is None:
            await conn.execute(sa.insert(_C).values(_id=key, **head))
        else:
            await conn.execute(sa.update(_C).where(_C.c._id == key).values(**head))
        if taken:
            ins = sqlite_insert(_P)
            await conn.execute(
                ins.on_conflict_do_update(
                    index_elements=[_P.c.conversation_id, _P.c.part],
                    set_={c: ins.excluded[c] for c in ("data", "rev", "by")},
                ),
                [
                    {
                        "conversation_id": key,
                        "part": p,
                        "data": d,
                        "rev": now,
                        "by": by,
                    }
                    for p, d in taken.items()
                ],
            )
        return {"rev": now, "refused": refused}


async def delete(key: str) -> dict[str, int]:
    """Deletes a conversation everywhere: its parts, its trials and their
    outcomes, and its runs, a running one stopped. The key stays taken, known here or not, so a browser that was
    away can't bring it back."""
    key = thread_key(key)
    engine = run_engine.get_run_engine()
    # A step of its run on its way to ComfyUI gets there first, to be stopped.
    async with engine.manager.steps.lock, async_tx() as conn:
        now = time.time()
        ins = sqlite_insert(_C).values(_id=key, deleted_at=now)
        await conn.execute(
            ins.on_conflict_do_update(
                index_elements=[_C.c._id],
                set_={"deleted_at": now, "name": "", "rev": _C.c.rev + 1},
            )
        )
        await conn.execute(sa.delete(_P).where(_P.c.conversation_id == key))
        gone = await trial_store.delete_thread_tx(conn, key)
        await pattern_store.delete_thread_tx(conn, key)
        runs = await run_store.delete_thread_tx(conn, key)
    if runs:
        engine.wake()
    await pictures.let_go(key)
    return gone
