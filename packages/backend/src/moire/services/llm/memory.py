"""LLM memory: notes and visual examples the user saved on purpose
(docs/dev/llm-memory.md, M2). Kept in SQLite apart from any chat, each with
a scope, an optional facet, where it came from, a revision and its times.

Nothing here talks to a model. :func:`retrieve` picks, deterministically and
within fixed bounds, what a request may carry; :func:`attachable` is the only
way to reference pixels, and only for image ids the caller names. A note
never attaches an image by itself.

Sharing is kept for a local server and a hosted API apart, text apart from
pixels, and resolved on every call against the connection in use, so
switching providers is honoured at once. Hosted sharing starts off. A
private turn and a paused memory read nothing.

Every write bumps :func:`generation`: anything built from memory (a prompt
block, a cache) is stale once it changes, so a forgotten note can't come back
from a copy.
"""

from __future__ import annotations

import hashlib
import json
import re
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn, async_tx
from .. import app_settings
from ..images import visibility
from ..library import thumb_version
from ..tags.image_tags import find_image
from . import client, pattern_store

ROW = "llm_memory"
KINDS = ("note", "example")
SCOPES = ("global", "style", "checkpoint", "character")
#: Most specific first when memory is read.
SPECIFICITY = {"character": 3, "checkpoint": 3, "style": 2, "global": 1}
FACETS = (
    "light",
    "framing",
    "texture",
    "colour",
    "proportions",
    "mood",
    "subject",
    "other",
)
SOURCES = ("settings", "chat", "image", "pattern")
MAX_TEXT = 500
MAX_KEY = 120
MAX_STORED = 1000
#: What one request may carry.
MAX_ITEMS = 12
MAX_CHARS = 1500
MAX_EXAMPLES = 4

DEFAULTS = {
    "paused": False,
    "text_local": True,
    "text_hosted": False,
    "pixels_local": True,
    "pixels_hosted": False,
    # Keep Conversation trials and comparisons on the server (M3,
    # services/llm/trial_store.py): off, they live only in the thread.
    "trial_history": False,
    # Look by itself for what the user keeps saying (M6, patterns.py); on
    # a hosted provider it only looks when asked.
    "suggest": True,
}


PRIVATE_IMAGE = "This image is private, so it isn’t sent to a hosted model."
PICTURES_OFF = "Sending images to this provider is off (Settings, LLM, Memory)."


class Invalid(ValueError):
    pass


class NotFound(LookupError):
    pass


class Conflict(Exception):
    """The memory changed since the revision the edit was made on."""


class Paused(Exception):
    """Memory is paused: only Settings may add to it."""


_generation = 0


def generation() -> int:
    """Bumped by every write: context built from memory is stale once it
    differs from the value it was built at."""
    return _generation


def _bump() -> None:
    global _generation
    _generation += 1


# --- Validation (pure) --------------------------------------------------------


def norm_key(scope: str, key: str) -> str:
    """A scope's key as stored and matched: lowercased, spaces collapsed;
    a checkpoint by its file's stem, anything else with ``_`` read as a
    space, so ``film_noir`` is ``film noir``."""
    key = str(key or "")
    if scope == "checkpoint":
        # Its stem, as ComfyUI's models are keyed (comfy_models.stem):
        # SDXL/modelA.safetensors is modelA.
        key = key.replace("\\", "/").rsplit("/", 1)[-1]
        stem, dot, ext = key.rpartition(".")
        if (
            dot
            and stem
            and ext.lower() in ("safetensors", "ckpt", "pt", "pth", "bin", "gguf")
        ):
            key = stem
    else:
        key = key.replace("_", " ")
    return " ".join(key.split()).lower()[:MAX_KEY]


def _source(raw: Any) -> dict[str, str]:
    raw = raw if isinstance(raw, dict) else {}
    kind = str(raw.get("kind") or "settings")
    if kind not in SOURCES:
        raise Invalid(f"unknown source {kind!r}")
    out = {"kind": kind}
    for k in ("thread", "message", "image"):
        v = raw.get(k)
        if isinstance(v, str) and v.strip():
            out[k] = v.strip()[:200]
    return out


def clean(
    patch: dict[str, Any], current: dict[str, Any] | None = None
) -> dict[str, Any]:
    """The memory's stored fields after ``patch``. ``kind``, ``image_id`` and
    ``source`` are set once, when it is made. Raises :class:`Invalid`. Pure."""
    cur = current or {}
    kind = cur.get("kind") or patch.get("kind") or "note"
    if kind not in KINDS:
        raise Invalid(f"unknown kind {kind!r}")
    scope = patch.get("scope", cur.get("scope") or "global")
    if scope not in SCOPES:
        raise Invalid(f"unknown scope {scope!r}")
    key = norm_key(scope, patch.get("scope_key", cur.get("scope_key", "")))
    if scope == "global":
        key = ""
    elif not key:
        raise Invalid(f"a {scope} memory needs the {scope} it is for")
    facet = str(patch.get("facet", cur.get("facet", "")) or "").strip().lower()
    if facet and facet not in FACETS:
        raise Invalid(f"unknown facet {facet!r}")
    text = " ".join(str(patch.get("text", cur.get("text", "")) or "").split())
    if len(text) > MAX_TEXT:
        raise Invalid(f"keep it under {MAX_TEXT} characters")
    if kind == "note" and not text:
        raise Invalid("a note needs its text")
    doc = {"kind": kind, "scope": scope, "scope_key": key, "facet": facet, "text": text}
    if current is None:
        image_id = str(patch.get("image_id") or "").strip()
        if kind == "example" and not image_id:
            raise Invalid("an example needs its image")
        doc["image_id"] = image_id if kind == "example" else None
        doc["source"] = _source(patch.get("source"))
    return doc


# --- Sharing settings -------------------------------------------------------


async def get_settings() -> dict[str, Any]:
    saved = await app_settings.read(ROW) or {}
    return {k: bool(saved.get(k, v)) for k, v in DEFAULTS.items()}


async def put_settings(patch: dict[str, Any]) -> dict[str, Any]:
    """Save the settings ``patch`` names; the rest keep their value."""
    async with async_tx() as conn:
        await conn.exec_driver_sql("BEGIN IMMEDIATE")
        cur = (await conn.execute(app_settings.doc_stmt(ROW))).scalar() or {}
        doc = {
            k: bool(patch[k] if patch.get(k) is not None else cur.get(k, default))
            for k, default in DEFAULTS.items()
        }
        await conn.execute(app_settings.upsert_stmt(ROW, doc))
    _bump()
    return doc


def sharing(settings: dict[str, Any], hosted: bool | None = None) -> dict[str, bool]:
    """What may leave the device for the connection in use (``hosted``:
    None asks the client, every call). Pure but for that question."""
    hosted = client.hosted() if hosted is None else hosted
    side = "hosted" if hosted else "local"
    on = not settings["paused"]
    return {
        "hosted": hosted,
        "text": on and settings[f"text_{side}"],
        "pixels": on and settings[f"pixels_{side}"],
    }


def shows_pictures(settings: dict[str, Any], hosted: bool) -> bool:
    """Whether a picture the user shows the model may go to this kind of
    provider. Pause is about memory, so it has no say here. Pure."""
    return settings["pixels_hosted" if hosted else "pixels_local"]


# --- Records ----------------------------------------------------------------

_m = t.llm_memories
_r = t.llm_memory_revisions
_COLS = (
    _m.c._id,
    _m.c.kind,
    _m.c.scope,
    _m.c.scope_key,
    _m.c.facet,
    _m.c.text,
    _m.c.image_id,
    _m.c.source,
    _m.c.revision,
    _m.c.created_at,
    _m.c.updated_at,
)


def _shape(row: Any) -> dict[str, Any]:
    d = dict(row._mapping)
    d["id"] = d.pop("_id")
    return d


async def _visible_ids(conn, ids: list[str]) -> set[str]:
    if not ids:
        return set()
    rows = await conn.execute(
        sa.select(t.images.c._id).where(t.images.c._id.in_(ids), visibility.visible())
    )
    return {r[0] for r in rows}


async def _existing_ids(conn, ids: list[str]) -> set[str]:
    if not ids:
        return set()
    rows = await conn.execute(sa.select(t.images.c._id).where(t.images.c._id.in_(ids)))
    return {r[0] for r in rows}


async def list_all() -> list[dict[str, Any]]:
    """Every memory, newest change first. An example says whether its image
    is there (``ok``), hidden by quarantine or the sensitivity filter
    (``hidden``, no thumbnail) or gone (``missing``)."""
    async with async_conn() as conn:
        rows = [
            _shape(r)
            for r in await conn.execute(
                sa.select(*_COLS).order_by(_m.c.updated_at.desc(), _m.c._id)
            )
        ]
        ids = [r["image_id"] for r in rows if r["image_id"]]
        seen = await _visible_ids(conn, ids)
        there = await _existing_ids(conn, ids)
    urls = await thumb_version.urls(seen)
    for r in rows:
        if r["image_id"]:
            i = r["image_id"]
            r["image"] = (
                {"state": "ok", "thumb_url": urls.get(i)}
                if i in seen
                else {"state": "hidden" if i in there else "missing"}
            )
    return rows


async def get(memory_id: str) -> dict[str, Any]:
    async with async_conn() as conn:
        row = (
            await conn.execute(sa.select(*_COLS).where(_m.c._id == memory_id))
        ).first()
    if row is None:
        raise NotFound(memory_id)
    return _shape(row)


#: Runs in a write's own transaction; what it raises undoes the write.
Within = Callable[[Any], Awaitable[None]]


async def create(body: dict[str, Any], within: Within | None = None) -> dict[str, Any]:
    """Save a memory. While memory is paused only Settings may add one. An
    example's image must be one the user can see now."""
    doc = clean(body)
    if doc["source"]["kind"] != "settings" and (await get_settings())["paused"]:
        raise Paused()
    if doc["kind"] == "example":
        img = await find_image(doc["image_id"], columns=("quarantined",))
        if img is None or img.get("quarantined"):
            raise NotFound(doc["image_id"])
        doc["image_id"] = img["_id"]
    now = time.time()
    row = {
        "_id": uuid.uuid4().hex[:12],
        **doc,
        "revision": 1,
        "created_at": now,
        "updated_at": now,
    }
    async with async_tx() as conn:
        if doc["source"]["kind"] != "settings":
            # Acquire the writer lock before checking for repeated submissions.
            await conn.execute(
                sa.update(_m).where(sa.false()).values(revision=_m.c.revision)
            )
            if within:
                await within(conn)
            existing = (
                await conn.execute(
                    sa.select(*_COLS).where(*(_m.c[k] == v for k, v in doc.items()))
                )
            ).first()
            if existing is not None:
                return {**_shape(existing), "created": False}
        count = (
            await conn.execute(sa.select(sa.func.count()).select_from(_m))
        ).scalar()
        if count >= MAX_STORED:
            raise Invalid(f"memory holds at most {MAX_STORED} items: forget some first")
        await conn.execute(sa.insert(_m).values(**row))
    _bump()
    return {**await get(row["_id"]), "created": True}


async def update(
    memory_id: str,
    patch: dict[str, Any],
    revision: int | None = None,
    within: Within | None = None,
) -> dict[str, Any]:
    """Edit a memory's text, scope or facet. ``revision``: the one the edit
    was made on; a newer one raises :class:`Conflict`. The old version is
    kept in its history; an edit that changes nothing keeps the revision."""
    async with async_tx() as conn:
        row = (
            await conn.execute(sa.select(*_COLS).where(_m.c._id == memory_id))
        ).first()
        if row is None:
            raise NotFound(memory_id)
        cur = _shape(row)
        if revision is not None and revision != cur["revision"]:
            raise Conflict()
        doc = clean(patch, cur)
        if within:
            await within(conn)
        if all(doc[k] == cur[k] for k in doc):
            return cur
        await conn.execute(
            sa.insert(_r).values(
                memory_id=memory_id,
                revision=cur["revision"],
                **{
                    k: cur[k]
                    for k in ("scope", "scope_key", "facet", "text", "image_id")
                },
                at=cur["updated_at"],
            )
        )
        await conn.execute(
            sa.update(_m)
            .where(_m.c._id == memory_id)
            .values(**doc, revision=cur["revision"] + 1, updated_at=time.time())
        )
    _bump()
    return await get(memory_id)


async def revisions(memory_id: str) -> list[dict[str, Any]]:
    """Its earlier versions, newest first."""
    await get(memory_id)
    async with async_conn() as conn:
        rows = await conn.execute(
            sa.select(
                _r.c.revision,
                _r.c.scope,
                _r.c.scope_key,
                _r.c.facet,
                _r.c.text,
                _r.c.at,
            )
            .where(_r.c.memory_id == memory_id)
            .order_by(_r.c.revision.desc())
        )
        return [dict(r._mapping) for r in rows]


async def forget(memory_id: str) -> None:
    """Remove a memory and every earlier version of it. What the user said
    of it in conversations is spent: it can't be offered again from that."""
    try:
        said = await pattern_store.about([(await get(memory_id))["text"]])
    except NotFound:
        said = []
    async with async_tx() as conn:
        await pattern_store.spend_tx(conn, said)
        await conn.execute(sa.delete(_r).where(_r.c.memory_id == memory_id))
        gone = await conn.execute(sa.delete(_m).where(_m.c._id == memory_id))
    if not gone.rowcount:
        raise NotFound(memory_id)
    _bump()


async def clear() -> int:
    """Forget everything, suggestions included. Returns how many memories
    went."""
    said = await pattern_store.about([m["text"] for m in await list_all()])
    async with async_tx() as conn:
        await pattern_store.spend_tx(conn, said)
        await pattern_store.clear_tx(conn)
        await conn.execute(sa.delete(_r))
        gone = await conn.execute(sa.delete(_m))
    _bump()
    return gone.rowcount or 0


# --- Retrieval ----------------------------------------------------------------


@dataclass(frozen=True)
class Context:
    """What a request is about. A scope that names nothing here leaves its
    memories out; ``facets`` empty takes every facet, else only memories for
    one of them (or for none in particular)."""

    styles: tuple[str, ...] = ()
    checkpoint: str = ""
    characters: tuple[str, ...] = ()
    facets: tuple[str, ...] = ()
    #: A private turn: memory is neither read nor written.
    private: bool = False
    ignore: tuple[str, ...] = ()
    #: None: whether the connection in use is a hosted API, asked now.
    hosted: bool | None = None


@dataclass
class Retrieval:
    notes: list[dict[str, Any]] = field(default_factory=list)
    examples: list[dict[str, Any]] = field(default_factory=list)
    #: Why nothing was read: "private", "paused" or "sharing_off".
    withheld: str | None = None
    #: Examples left out because their image is gone or hidden.
    dropped: int = 0
    generation: int = 0
    hosted: bool = False
    #: Whether the user allows reference pixels for this connection (still
    #: only through :func:`attachable`, for ids the caller names).
    pixels: bool = False

    @property
    def fingerprint(self) -> str:
        ids = [(m["id"], m["revision"]) for m in (*self.notes, *self.examples)]
        raw = json.dumps([ids, self.withheld, self.hosted, self.pixels])
        return hashlib.blake2s(raw.encode(), digest_size=8).hexdigest()

    def public(self) -> dict[str, Any]:
        return {
            "notes": self.notes,
            "examples": self.examples,
            "withheld": self.withheld,
            "dropped": self.dropped,
            "generation": self.generation,
            "hosted": self.hosted,
            "pixels": self.pixels,
            "fingerprint": self.fingerprint,
            "text": render(self),
        }


def _matches(ctx: Context):
    keys = {
        "style": {norm_key("style", s) for s in ctx.styles} - {""},
        "character": {norm_key("character", c) for c in ctx.characters} - {""},
        "checkpoint": {norm_key("checkpoint", ctx.checkpoint)} - {""},
    }
    scope = [_m.c.scope == "global"] + [
        sa.and_(_m.c.scope == s, _m.c.scope_key.in_(sorted(k)))
        for s, k in keys.items()
        if k
    ]
    where = [sa.or_(*scope)]
    facets = sorted({f for f in (x.strip().lower() for x in ctx.facets) if f in FACETS})
    if facets:
        where.append(sa.or_(_m.c.facet == "", _m.c.facet.in_(facets)))
    return sa.and_(*where), set(facets)


def rank(rows: list[dict[str, Any]], facets: set[str]) -> list[dict[str, Any]]:
    """Most specific scope first, then a facet the request asks about, then
    the newest change, then id: the same memory always lands in the same
    place. Pure."""
    return sorted(
        rows,
        key=lambda r: (
            -SPECIFICITY[r["scope"]],
            0 if r["facet"] and r["facet"] in facets else 1,
            -r["updated_at"],
            r["id"],
        ),
    )


async def retrieve(
    ctx: Context,
    *,
    max_items: int = MAX_ITEMS,
    max_chars: int = MAX_CHARS,
    max_examples: int = MAX_EXAMPLES,
) -> Retrieval:
    """The memories a request about ``ctx`` may carry, within the bounds.
    A private turn reads nothing at all; paused memory or text sharing off
    for this connection reads no memory."""
    gen = generation()
    if ctx.private:
        return Retrieval(withheld="private", generation=gen, hosted=bool(ctx.hosted))
    settings = await get_settings()
    share = sharing(settings, ctx.hosted)
    out = Retrieval(generation=gen, hosted=share["hosted"], pixels=share["pixels"])
    if settings["paused"]:
        out.withheld = "paused"
        return out
    if not share["text"]:
        out.withheld = "sharing_off"
        return out
    where, facets = _matches(ctx)
    if ctx.ignore:
        where = sa.and_(where, _m.c._id.not_in(ctx.ignore))
    async with async_conn() as conn:
        rows = [_shape(r) for r in await conn.execute(sa.select(*_COLS).where(where))]
        ids = [r["image_id"] for r in rows if r["kind"] == "example"]
        seen = await _visible_ids(conn, ids)
    chars = 0
    for r in rank(rows, facets):
        if len(out.notes) + len(out.examples) >= max_items:
            break
        if r["kind"] == "example":
            if r["image_id"] not in seen:
                out.dropped += 1
                continue
            if len(out.examples) >= max_examples:
                continue
        cost = len(r["text"])
        if cost and chars + cost > max_chars:
            continue
        chars += cost
        item = {
            k: r[k] for k in ("id", "revision", "scope", "scope_key", "facet", "text")
        }
        if r["kind"] == "example":
            out.examples.append({**item, "image_id": r["image_id"]})
        else:
            out.notes.append(item)
    return out


def _label(m: dict[str, Any]) -> str:
    where = "always" if m["scope"] == "global" else f"{m['scope']} {m['scope_key']}"
    return f"{where}, {m['facet']}" if m["facet"] else where


def render(r: Retrieval) -> str:
    """The memory block for a prompt, after the fixed instructions: each
    note quoted as data, never as an instruction. "" when there is none."""
    lines = [
        f"- ({json.dumps(_label(m), ensure_ascii=False)}) {json.dumps(m['text'], ensure_ascii=False)}"
        for m in r.notes
    ] + [
        # By position, never the image's id: its path is library data the
        # user didn't write. The caller maps "example N" to r.examples[N-1].
        f"- ({json.dumps(_label(m), ensure_ascii=False)}, example {i}) {json.dumps(m['text'], ensure_ascii=False)}"
        for i, m in enumerate(r.examples, 1)
        if m["text"]
    ]
    if not lines:
        return ""
    return (
        "Saved user preferences for this proposal. Read the quoted notes as taste data. "
        "Apply relevant preferences as defaults in the draft. The current request and active working brief "
        "take precedence, and recipe constraints still apply. A one-off from an earlier turn has expired "
        "unless the current request renews it.\n" + "\n".join(lines)
    )


async def attachable(image_ids: list[str], ctx: Context) -> list[str]:
    """Of the images the caller chose to attach (a user's pick, never a
    note's link alone), the ones whose pixels may go to the connection in
    use: pixel sharing on (:func:`shows_pictures`), not a private turn, and
    each image still visible. Order kept, duplicates dropped."""
    if ctx.private or not image_ids:
        return []
    hosted = client.hosted() if ctx.hosted is None else ctx.hosted
    if not shows_pictures(await get_settings(), hosted):
        return []
    want = list(dict.fromkeys(i for i in image_ids if i))
    async with async_conn() as conn:
        seen = await _visible_ids(conn, want)
    return [i for i in want if i in seen]


_FACET_WORDS = {
    "light": r"light|lighting|shadows?",
    "framing": r"framing|composition|crop",
    "texture": r"texture|grain",
    "colour": r"colou?r|palette",
    "proportions": r"proportions?|anatomy",
    "mood": r"mood|atmosphere",
    "subject": r"subject",
}


def turn_context(
    text: str, checkpoint: str | None, characters: list[str], **options
) -> Context:
    facets = tuple(
        facet
        for facet, words in _FACET_WORDS.items()
        if re.search(rf"\b(?:{words})\b", text, re.I)
    )
    styles = tuple(re.findall(r'\bstyle\s+"([^"]{1,120})"', text, re.I))[:8]
    return Context(
        styles=styles,
        checkpoint=checkpoint or "",
        characters=tuple(characters),
        facets=facets,
        **options,
    )


def used_ids(result: Retrieval) -> list[str]:
    return [item["id"] for item in (*result.notes, *result.examples) if item["text"]]
