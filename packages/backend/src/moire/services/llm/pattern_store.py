"""What the user said across conversations, and what was offered from it
(docs/dev/llm-memory.md, M6; :mod:`patterns` finds and offers).

A **statement** is one entry of a conversation's brief, or a verdict with its
reason, read from the parts the server holds (:mod:`conversations`). Private
turns stay in their browser, so none is ever here. Statements are read anew
each time and never copied: a row links to them with a hash of their words,
so one edited, taken back or deleted no longer counts.
"""

from __future__ import annotations

import hashlib
import json
import time
import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from ..images import visibility
from ..tags import sensitivity_filter
from . import brief

_C, _P, _R = t.conversations, t.conversation_parts, t.llm_patterns

#: A link to a statement: conversation, part, hash of its words.
Ref = tuple[str, str, str]
#: Ids made since they carry their time (lib/ids.ts, newId): the second they
#: were made, times this.
_SPAN = 2**20
_LISTS = ("keep", "change", "avoid")


@dataclass(frozen=True)
class Said:
    """One statement."""

    key: str
    part: str
    #: "feel", "keep", "change", "avoid", "works", "off" or "mixed".
    kind: str
    text: str
    #: The user's own words for it, when the entry was read from a message.
    quote: str = ""
    why: str = ""
    at: float = 0.0
    #: The conversation's name, to show.
    name: str = ""
    #: The characters its conversation makes images of.
    characters: frozenset[str] = frozenset()

    @property
    def words(self) -> str:
        return " ".join(x for x in (self.text, self.quote, self.why) if x)

    @property
    def stamp(self) -> str:
        raw = json.dumps([self.kind, self.text, self.quote, self.why])
        return hashlib.blake2s(raw.encode(), digest_size=8).hexdigest()

    @property
    def ref(self) -> Ref:
        return (self.key, self.part, self.stamp)

    @property
    def lean(self) -> int:
        """1 for what it names, -1 against it, 0 when the words alone don't
        say (an image that is off for its grain may want more or less)."""
        if self.kind in ("feel", "keep", "works"):
            return 1
        if self.kind == "avoid":
            return -1
        if self.kind == "change":
            return -1 if brief.against(self.quote or self.text) else 1
        return 0


def _flat(x: Any, limit: int) -> str:
    return " ".join(x.split())[:limit] if isinstance(x, str) else ""


def _at(part: str, data: dict[str, Any], last: float) -> float:
    """When it was said: read from its turn's id or its own, else the
    conversation's last change."""
    own = part.rsplit(":", 1)[-1].lstrip("u")
    for x in (data.get("turn"), int(own) if own.isdigit() else None):
        if isinstance(x, int) and x // _SPAN > 1_600_000_000:
            return float(x // _SPAN)
    return last


def _said(key: str, part: str, data: Any, **about: Any) -> Said | None:
    """A brief's part as a statement; None for one that says nothing, or
    that the sensitivity filter hides. Pure but for the filter."""
    if not isinstance(data, dict):
        return None
    kind = part.split(":", 1)[0]
    if kind == "verdict":
        kind = data.get("verdict")
        if kind not in ("works", "off", "mixed"):
            return None
        text, why = _flat(data.get("note") or data.get("said"), 300), ""
        quote = ""
    else:
        kind = "feel" if kind == "feel" else data.get("list")
        if kind != "feel" and kind not in _LISTS:
            return None
        text, why = _flat(data.get("text"), 200), _flat(data.get("why"), 200)
        quote = _flat(data.get("said"), 300)
    if not brief.content(text):
        return None
    got = Said(key, part, kind, text, quote, why, **about)
    return got if sensitivity_filter.text_allowed(got.words) else None


def distinct(said: Iterable[Said]) -> list[Said]:
    """Oldest first, one of each: an entry carried to another branch says
    nothing new, nor does one in a copy of its conversation. Pure."""
    out: list[Said] = []
    seen: set[Any] = set()
    for s in sorted(said, key=lambda s: (s.at, s.key, s.part)):
        same = (s.key, s.lean, tuple(sorted(set(brief.content(s.text)))))
        copied = (s.part, s.stamp)
        if same in seen or copied in seen:
            continue
        seen |= {same, copied}
        out.append(s)
    return out


async def read() -> list[Said]:
    """The statements of every conversation as they are now, :func:`distinct`. A verdict on an image hidden now isn't there."""
    kinds = sa.or_(*(_P.c.part.like(f"{k}:%") for k in ("feel", "item", "verdict")))
    where = [_C.c.deleted_at.is_(None), _P.c.data.is_not(None)]
    base = sa.join(_P, _C, _P.c.conversation_id == _C.c._id)
    parts = (
        sa.select(_C.c._id, _C.c.name, _C.c.last, _P.c.part, _P.c.data)
        .select_from(base)
        .where(kinds, *where)
    )
    cast = (
        sa.select(
            _C.c._id, sa.func.json_extract(_P.c.data, "$.batch.recipe.characters")
        )
        .select_from(base)
        .where(_P.c.part.like("turn:%"), *where)
        .union(
            sa.select(_C.c._id, sa.func.json_extract(_P.c.data, "$.draft.characters"))
            .select_from(base)
            .where(_P.c.part == "desk", *where)
        )
    )
    async with async_conn() as conn:
        rows = (await conn.execute(parts)).all()
        if not rows:
            return []
        of: dict[str, set[str]] = {}
        for key, names in await conn.execute(cast):
            if isinstance(names, str) and names.startswith("["):
                of.setdefault(key, set()).update(
                    n for n in json.loads(names) if isinstance(n, str) and n
                )
        judged = {
            r.data.get("image")
            for r in rows
            if r.part.startswith("verdict:") and isinstance(r.data, dict)
        } - {None}
        hidden = {
            i
            for (i,) in await conn.execute(
                sa.select(t.images.c._id).where(
                    t.images.c._id.in_(judged), sa.not_(visibility.visible())
                )
            )
        }
    return distinct(
        s
        for r in rows
        if not (isinstance(r.data, dict) and r.data.get("image") in hidden)
        and (
            s := _said(
                r._id,
                r.part,
                r.data,
                at=_at(r.part, r.data if isinstance(r.data, dict) else {}, r.last),
                name=r.name,
                characters=frozenset(of.get(r._id, ())),
            )
        )
    )


def similar(a: str, b: str) -> bool:
    """Whether two texts name the same thing by their words: all of the
    shorter one's are in the other. Pure."""
    one, two = set(brief.content(a)), set(brief.content(b))
    return bool(one and two) and (one <= two or two <= one)


async def about(texts: list[str]) -> list[Ref]:
    """The statements that name what ``texts`` do."""
    texts = [x for x in texts if brief.content(x)]
    if not texts:
        return []
    return [s.ref for s in await read() if any(similar(s.text, x) for x in texts)]


# --- Rows ---------------------------------------------------------------------


def refs(row: Any) -> list[Ref]:
    return [tuple(e) for e in row.evidence or []]


async def rows() -> list[Any]:
    async with async_conn() as conn:
        q = sa.select(_R).order_by(_R.c.created_at.desc(), _R.c._id)
        return list(await conn.execute(q))


def _values(state: str, evidence: Iterable[Ref], **more: Any) -> dict[str, Any]:
    return {
        "_id": uuid.uuid4().hex[:12],
        "state": state,
        "evidence": [list(r) for r in evidence],
        "created_at": time.time(),
        **more,
    }


async def offer_tx(conn, evidence: Iterable[Ref], **more: Any) -> None:
    await conn.execute(sa.insert(_R).values(_values("open", evidence, **more)))


async def spend_tx(conn, evidence: list[Ref]) -> None:
    """These statements count for no suggestion any more, and one offered
    from any of them goes."""
    if not evidence:
        return
    gone = set(evidence)
    for r in list(await conn.execute(sa.select(_R).where(_R.c.state == "open"))):
        if gone & set(refs(r)):
            await conn.execute(sa.delete(_R).where(_R.c._id == r._id))
    await conn.execute(sa.insert(_R).values(_values("spent", evidence)))


async def settle_tx(conn, pattern_id: str, state: str) -> bool:
    """An offered one is answered: "dismissed" keeps its text, "spent"
    doesn't. False when it wasn't on offer."""
    done = await conn.execute(
        sa.update(_R)
        .where(_R.c._id == pattern_id, _R.c.state == "open")
        .values(state=state, **({} if state == "dismissed" else {"text": ""}))
    )
    return bool(done.rowcount)


async def clear_tx(conn) -> None:
    """No text of any stays; their statements stay spent."""
    await conn.execute(sa.update(_R).values(state="spent", text=""))


async def delete_thread_tx(conn, key: str) -> None:
    """A deleted conversation takes what was offered from it along."""
    for r in list(await conn.execute(sa.select(_R).where(_R.c.state == "open"))):
        if any(k == key for k, *_ in refs(r)):
            await conn.execute(sa.delete(_R).where(_R.c._id == r._id))
