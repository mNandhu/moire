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
from dataclasses import dataclass, replace
from typing import Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from ..images import visibility
from ..tags import sensitivity_filter
from . import wording

_C, _P, _R = t.conversations, t.conversation_parts, t.llm_patterns

#: A link to a statement: its conversation, its own id (:func:`_own`) and a
#: hash of its words. The same statement on another branch or in a copy of
#: the conversation differs in the first only: compare with :func:`ids`.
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
    #: What tells it from another, wherever it was carried; "": its part.
    own: str = ""
    #: The same said again in its conversation, or carried elsewhere.
    also: tuple[Ref, ...] = ()

    @property
    def words(self) -> str:
        return " ".join(x for x in (self.text, self.quote, self.why) if x)

    @property
    def stamp(self) -> str:
        raw = json.dumps([self.kind, self.text, self.quote, self.why])
        return hashlib.blake2s(raw.encode(), digest_size=8).hexdigest()

    @property
    def ref(self) -> Ref:
        return (self.key, self.own or self.part, self.stamp)

    @property
    def refs(self) -> tuple[Ref, ...]:
        return (self.ref, *self.also)

    @property
    def lean(self) -> int:
        """1 for what it names, -1 against it, 0 when the words alone don't
        say (an image that is off for its grain may want more or less)."""
        if self.kind == "keep":
            return -1 if wording.against(self.text) else 1
        if self.kind in ("feel", "works"):
            # "soft, not glossy" is for one and against the other.
            return 0 if wording.against(self.text) else 1
        if self.kind == "avoid":
            return -1
        if self.kind == "change":
            return -1 if wording.against(self.quote or self.text) else 1
        return 0


def ids(refs: Iterable[Ref]) -> set[tuple[str, str]]:
    """The statements ``refs`` link to, in whichever conversation."""
    return {(own, stamp) for _, own, stamp in refs}


def _flat(x: Any, limit: int) -> str:
    return " ".join(x.split())[:limit] if isinstance(x, str) else ""


def _at(part: str, data: dict[str, Any], last: float) -> float:
    """When it was said, in seconds: read from its turn's id or its own, else
    the conversation's last change (``last``, in milliseconds)."""
    own = part.rsplit(":", 1)[-1].lstrip("u")
    for x in (data.get("turn"), int(own) if own.isdigit() else data.get("id")):
        if isinstance(x, int) and x // _SPAN > 1_600_000_000:
            return float(x // _SPAN)
    return last / 1000


def _own(key: str, part: str, data: dict[str, Any]) -> str:
    """The statement's own id: its part without the branch. The one feel the
    user typed has it in its data."""
    kind, _, own = part.split(":", 2)
    if own == "user":
        own = f"u{data.get('id') or key}"
    return f"{kind}:{own}"


def replaced(parts: Iterable[tuple[str, str, Any]]) -> set[tuple[str, str]]:
    """The feels and verdicts (conversation, part) another one took the place
    of: a branch has one feel, and one verdict on an image. The last said
    stands, the user's own over any (fromParts, threadParts.ts). Pure."""
    stands: dict[Any, tuple[Any, str]] = {}
    out = set()
    for key, part, data in parts:
        kind, branch, own = (part.split(":", 2) + ["", ""])[:3]
        if kind not in ("feel", "verdict") or not isinstance(data, dict):
            continue
        slot = (key, branch, kind, data.get("image") if kind == "verdict" else None)
        n = own.lstrip("u")
        n = int(n) if n.isdigit() else data.get("id")
        at = ((not own.isdigit(), n if isinstance(n, int) else 0), part)
        if slot in stands:
            out.add((key, min(at, stands[slot])[1]))
            at = max(at, stands[slot])
        stands[slot] = at
    return out


def _said(key: str, part: str, data: Any, **about: Any) -> Said | None:
    """A brief's part as a statement; None for one that says nothing. Pure."""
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
    if not wording.content(text):
        return None
    own = _own(key, part, data)
    return Said(key, part, kind, text, quote, why, own=own, **about)


def distinct(said: Iterable[Said]) -> list[Said]:
    """Oldest first, one of each, as last said: an entry carried to another
    branch says nothing new, nor does one in a copy of its conversation or
    one said there again. Each links to all it stands for. Pure."""
    groups: list[list[Said]] = []
    seen: dict[Any, list[Said]] = {}
    for s in sorted(said, key=lambda s: (-s.at, s.key, s.part)):
        same = (s.key, s.lean, tuple(sorted(set(wording.content(s.text)))))
        copied = s.ref[1:]
        group = seen.get(copied) or seen.get(same)
        if group is None:
            groups.append(group := [])
        group.append(s)
        seen.setdefault(same, group)
        seen.setdefault(copied, group)
    return [
        replace(first, also=tuple(dict.fromkeys(s.ref for s in rest)))
        for first, *rest in sorted(groups, key=lambda g: (g[0].at, g[0].key, g[0].part))
    ]


async def read(hidden: bool = False) -> list[Said]:
    """The statements of every conversation as they are now,
    :func:`distinct`. What the sensitivity filter hides isn't there, nor a
    verdict on an image hidden now, unless ``hidden``."""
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
        rows = [r for r in await conn.execute(parts) if isinstance(r.data, dict)]
        if not rows:
            return []
        of: dict[str, set[str]] = {}
        for key, names in await conn.execute(cast):
            if isinstance(names, str) and names.startswith("["):
                of.setdefault(key, set()).update(
                    n for n in json.loads(names) if isinstance(n, str) and n
                )
        old = replaced((r._id, r.part, r.data) for r in rows)
        judged = {
            r.data.get("image") for r in rows if r.part.startswith("verdict:")
        } - {None}
        unseen = {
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
        if (r._id, r.part) not in old
        and (hidden or r.data.get("image") not in unseen)
        and (
            s := _said(
                r._id,
                r.part,
                r.data,
                at=_at(r.part, r.data, r.last),
                name=r.name,
                characters=frozenset(of.get(r._id, ())),
            )
        )
        and (hidden or sensitivity_filter.text_allowed(s.words))
    )


def similar(a: str, b: str) -> bool:
    """Whether two texts name the same thing by their words: all of the
    shorter one's are in the other. Pure."""
    one, two = set(wording.content(a)), set(wording.content(b))
    return bool(one and two) and (one <= two or two <= one)


async def about(texts: list[str]) -> list[Ref]:
    """The statements that name what ``texts`` do, those hidden now too."""
    texts = [x for x in texts if wording.content(x)]
    if not texts:
        return []
    every = await read(hidden=True)
    return [r for s in every if any(similar(s.text, x) for x in texts) for r in s.refs]


# --- Rows ---------------------------------------------------------------------


def refs(row: Any) -> list[Ref]:
    return [tuple(e) for e in row.evidence or []]


async def dismissed() -> int:
    """How many dismissed ones keep their text."""
    q = sa.select(sa.func.count()).select_from(_R).where(_R.c.state == "dismissed")
    async with async_conn() as conn:
        return (await conn.execute(q)).scalar() or 0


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


async def _withdraw_tx(conn, evidence: Iterable[Ref]) -> None:
    """What is offered from any of these goes."""
    gone = ids(evidence)
    for r in list(await conn.execute(sa.select(_R).where(_R.c.state == "open"))):
        if gone & ids(refs(r)):
            await conn.execute(sa.delete(_R).where(_R.c._id == r._id))


async def offer_tx(conn, evidence: list[Ref], **more: Any) -> None:
    """Puts one on offer, in place of one that no longer held."""
    await _withdraw_tx(conn, evidence)
    await conn.execute(sa.insert(_R).values(_values("open", evidence, **more)))


async def spend_tx(conn, evidence: list[Ref]) -> None:
    """These statements count for no suggestion any more, and one offered
    from any of them goes."""
    if not evidence:
        return
    await _withdraw_tx(conn, evidence)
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
