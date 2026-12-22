"""Image tag-state: the single owner of how tags live on an image row.

Conventions enforced here (and nowhere else):

- ``tags`` is one ordered JSON array holding three kinds of tag:
    * AI tags     : primary, stored unprefixed (e.g. ``"1girl"``)
    * Manual tags: stored with a ``manual:`` prefix (e.g. ``"manual:favourite"``)
    * Prompt tags: extracted from generation prompts, stored with a ``prompt:``
      prefix (e.g. ``"prompt:masterpiece"``). Owned by reprojection, not the user.
- ``has_tags``        : True iff ``tags`` has a *curatable* tag (a non-``prompt:``
  tag, i.e. AI or manual). Prompt-only images stay "untagged" for curation.
- ``has_ai_tags``     : True iff ``tags`` has a tag that is neither manual nor prompt.
- ``has_prompt_tags``: True iff ``tags`` contains at least one ``prompt:`` tag.
- ``tag_level``       : the highest sensitivity level among the tags
  (:mod:`services.tags.sensitivity`), NULL when there are none.
- ``rating``          : one of RATINGS. The AI tagger writes its pick and clearing
  AI tags resets it to ``"-"``, unless ``rating_manual``: a rating picked by
  hand stays until the user picks again (Unrated brings the AI's back).

Every write recomputes the three flags from the resulting array
(:func:`recompute_flags`) and rebuilds this image's rows in the derived
``image_tags`` join table, all inside one transaction, so the booleans and the
index table can never drift from the array they summarise. Callers hand the repo a
high-level intent (apply manual / remove / replace AI / clear AI / replace prompt);
they never assemble SQL.
"""

from __future__ import annotations

import time

from dataclasses import dataclass
from typing import Any, Callable, Iterable, Iterator

import sqlalchemy as sa
from sqlalchemy import Connection
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncConnection

from ...database.db import async_conn, async_tx, sync_tx
from ...database import schema as t
from ..images import visibility as image_visibility
from . import index as tag_index, sensitivity as tag_sensitivity
from .kinds import (
    base_of,
    canonical_tag,
    is_manual,
    is_prompt,
    recompute_flags,
    to_manual,
)


# Canonical rating vocabulary used by the API, UI and AI tagger.
RATINGS = ("-", "general", "sensitive", "questionable", "explicit")


def initial_tag_fields() -> dict[str, Any]:
    """Tag-state column defaults for a freshly indexed image (insert payload)."""
    return {**tag_state_values([]), "quarantined": False, "score": 0}


def normalize_rating(raw: str | None) -> str | None:
    """Map a raw rating label to the canonical vocabulary.

    Returns ``"-"`` for empty/none, the canonical label for known values, and
    ``None`` for anything unrecognised. Callers decide whether ``None`` means
    "reject" (API) or "fall back to '-'" (AI tagger).
    """
    r = (raw or "").strip().lower()
    if r in ("", "-", "none"):
        return "-"
    if r in ("general", "safe"):
        return "general"
    if r in ("sensitive", "questionable", "explicit"):
        return r
    return None


def ai_rating_label(rating_map: Any) -> str:
    """The AI tagger's rating: the label it scored highest, canonical, or
    ``"-"`` when there is no usable score."""
    if not isinstance(rating_map, dict) or not rating_map:
        return "-"
    try:
        label = max(rating_map.items(), key=lambda kv: float(kv[1] or 0.0))[0]
    except (TypeError, ValueError):
        return "-"
    return normalize_rating(str(label)) or "-"


def _ai_rating(label: str) -> Any:
    """The ``rating`` value an AI write sets: ``label``, unless the user
    picked the rating by hand, which stays."""
    return sa.case(
        (
            sa.func.coalesce(t.images.c.rating_manual, False).is_(True),
            t.images.c.rating,
        ),
        else_=sa.literal(label),
    )


# --- Image id variants (pure) -------------------------------------------------


def id_variants(image_id: str) -> list[str]:
    """Alternate ``_id`` spellings to tolerate Windows ``\\`` vs POSIX ``/``.

    The primary id is intentionally excluded; callers try it first.
    """
    variants: list[str] = []
    if "/" in image_id:
        variants.append(image_id.replace("/", "\\"))
    if "\\" in image_id:
        variants.append(image_id.replace("\\", "/"))
    return variants


def id_candidates(image_id: str) -> list[str]:
    """The ordered ``_id`` spellings to try for a lookup: the primary id first,
    then its slash/backslash variants. The single source of this ordering. Every
    id lookup iterates this, so the resolution order can never drift."""
    return [image_id, *id_variants(image_id)]


# --- Tag-set transforms (pure) ------------------------------------------------
#
# Replace the old Mongo aggregation-pipeline updates. Each takes the current tag
# list and returns the next one; the flag recompute + join-table rebuild happen in
# the repo layer below.


# The ``images`` columns a tag write sets: the array and the flags it
# implies. The one column list for every writer (single, bulk, insert
# defaults), so a column added here reaches all of them.
TAG_STATE_COLUMNS = ("tags", "has_tags", "has_ai_tags", "has_prompt_tags", "tag_level")


def tag_state_values(tags: list[str]) -> dict[str, Any]:
    """Values for :data:`TAG_STATE_COLUMNS` (exactly those, in that order)
    for a write of ``tags``."""
    values = {
        "tags": tags,
        **recompute_flags(tags),
        "tag_level": tag_sensitivity.tag_level(tags),
    }
    return {c: values[c] for c in TAG_STATE_COLUMNS}


def union_tags(existing: list[str], add: list[str]) -> list[str]:
    """Append tags not already present, preserving existing order (dedup)."""
    out = list(existing)
    seen = set(existing)
    for tag in add:
        if tag not in seen:
            seen.add(tag)
            out.append(tag)
    return out


def without_tags(existing: list[str], remove: list[str]) -> list[str]:
    drop = set(remove)
    return [tag for tag in existing if tag not in drop]


def with_replaced_ai(existing: list[str], ai_tags: list[str]) -> list[str]:
    """Swap the unprefixed (AI) tags, keeping manual + prompt tags."""
    keep = [tag for tag in existing if is_manual(tag) or is_prompt(tag)]
    return keep + list(ai_tags)


def with_replaced_prompt(existing: list[str], prompt_tags: list[str]) -> list[str]:
    """Swap the ``prompt:`` tags, keeping AI + manual tags. ``prompt_tags`` are
    already prefixed by the caller."""
    keep = [tag for tag in existing if not is_prompt(tag)]
    return keep + list(prompt_tags)


def with_cleared_ai(existing: list[str]) -> list[str]:
    """Drop AI tags, keeping manual + prompt tags."""
    return [tag for tag in existing if is_manual(tag) or is_prompt(tag)]


def with_renamed(existing: list[str], old: str, new: str) -> list[str]:
    """Replace stored tag ``old`` with ``new`` in place; if ``new`` is already
    there (a merge), the first occurrence wins and the duplicate drops."""
    swapped = [new if tag == old else tag for tag in existing]
    return list(dict.fromkeys(swapped))


def _tag_rows(image_id: str, tags: list[str]) -> list[dict[str, str]]:
    """Derived ``image_tags`` rows for an image (deduped, with ``base``)."""
    seen: set[str] = set()
    rows: list[dict[str, str]] = []
    for tag in tags:
        if tag in seen:
            continue
        seen.add(tag)
        rows.append({"image_id": image_id, "tag": tag, "base": base_of(tag)})
    return rows


# --- Row → document reconstruction --------------------------------------------


def row_to_doc(row: Any) -> dict[str, Any]:
    """Reconstruct the public image document from a row mapping.

    Drops the promoted ``gen_*`` helper columns (redundant with the ``gen`` JSON)
    so the shape matches what the API returned under Mongo.
    """
    doc = dict(row._mapping)
    for helper in ("gen_model", "gen_workflow_sig", "gen_group_id", "gen_prompt"):
        doc.pop(helper, None)
    if doc.get("tags") is None:
        doc["tags"] = []
    return doc


# --- Repository (I/O) ---------------------------------------------------------


async def resolve_image_id(conn: AsyncConnection, image_id: str) -> str | None:
    """Return the stored ``_id`` matching ``image_id`` (slash/backslash tolerant).

    The one async resolver: any caller holding a connection that needs the
    canonical ``_id`` for a possibly-variant spelling delegates here.
    """
    for candidate in id_candidates(image_id):
        found = (
            await conn.execute(
                sa.select(t.images.c._id).where(t.images.c._id == candidate)
            )
        ).scalar()
        if found is not None:
            return found
    return None


def resolve_image_id_sync(conn: Connection, image_id: str) -> str | None:
    """Sync twin of :func:`resolve_image_id` for scanner / reproject threads."""
    for candidate in id_candidates(image_id):
        found = conn.execute(
            sa.select(t.images.c._id).where(t.images.c._id == candidate)
        ).scalar()
        if found is not None:
            return found
    return None


async def find_image(
    image_id: str,
    columns: Iterable[str] | None = None,
    extra: dict[str, Any] | None = None,
    *,
    within_filter: bool = True,
) -> dict | None:
    """Look up an image by id, tolerating slash/backslash id variants.

    ``columns`` names the ``images`` columns to read (``_id`` always comes
    too); ``None`` reads the whole document. The thumb and file routes read
    one column per grid tile, so they must not decode the JSON ones.
    ``extra`` adds fields computed in the same read: name -> a scalar
    subquery over ``images._id``. An image the sensitivity filter hides
    reads as unknown, unless ``within_filter=False`` (AI tagging, purge: work
    on the image itself, not a view of it); quarantine is no bar either way,
    its own view opens them.
    """
    if columns is None:
        select = sa.select(t.images)
    else:
        names = dict.fromkeys(["_id", *columns])
        select = sa.select(*(t.images.c[name] for name in names))
    for name, expr in (extra or {}).items():
        select = select.add_columns(expr.label(name))
    if within_filter:
        select = select.where(image_visibility.within_filter())
    async with async_conn() as conn:
        for candidate in id_candidates(image_id):
            row = (
                await conn.execute(select.where(t.images.c._id == candidate))
            ).first()
            if row is not None:
                return row_to_doc(row) if columns is None else dict(row._mapping)
    return None


def _dirty_tag_index(*, bulk: bool = False, refresh: bool = False) -> None:
    """Mark the derived tag aggregation stale, after our transaction committed.
    Every async tag write funnels through the transaction owners below, so no
    caller has to remember this. ``bulk``: one write of a background run (an AI
    job), which may lag in the cached views until the run ends and calls
    :func:`end_bulk_writes`. ``refresh``: a write the views may trail for one
    build, served the previous ones meanwhile (``tag_index.invalidate``, which
    makes it strict while the sensitivity filter is on)."""
    if bulk:
        tag_index.invalidate_soft()
    else:
        tag_index.invalidate(refresh=refresh)


def end_bulk_writes(*, refresh: bool = False) -> None:
    """A background run that wrote with ``bulk=True`` ended: the cached tag
    views catch up with every write it made. ``refresh``: the next reader of
    a view gets the one it lagged with while one build replaces it, instead
    of waiting for that build (an AI job: nobody waits on its last image),
    unless the sensitivity filter is on (``tag_index.invalidate``). Strict by
    default, for a run a user edit started (a reprojection after a rule
    change)."""
    tag_index.invalidate(refresh=refresh)


def _persist_statements(
    image_id: str,
    new_tags: list[str],
    extra: dict[str, Any] | None = None,
) -> tuple[list[Any], list[dict[str, str]]]:
    """The tag-state write for one image, as statements: update the array +
    recomputed flags, drop this image's join rows, and the rows to reinsert.

    Built once and executed by both the async path (:func:`_persist`) and the
    caller-owned sync path (:func:`rewrite_tags_sync`), so the invariant
    binding ``tags`` to its flags and its join rows exists in exactly one place.
    """
    values = tag_state_values(new_tags)
    if extra:
        values.update(extra)
    statements = [
        sa.update(t.images).where(t.images.c._id == image_id).values(**values),
        sa.delete(t.image_tags).where(t.image_tags.c.image_id == image_id),
    ]
    return statements, _tag_rows(image_id, new_tags)


async def _persist(
    conn: AsyncConnection,
    image_id: str,
    new_tags: list[str],
    extra: dict[str, Any] | None = None,
) -> None:
    """Write the tag array + recomputed flags + rebuilt join rows for one image."""
    statements, rows = _persist_statements(image_id, new_tags, extra)
    for stmt in statements:
        await conn.execute(stmt)
    if rows:
        await conn.execute(sa.insert(t.image_tags), rows)


async def _mutate_tags(
    image_id: str,
    transform: Callable[[list[str]], list[str]],
    *,
    extra: dict[str, Any] | None = None,
    bulk: bool = False,
    refresh: bool = False,
) -> None:
    """Resolve, read the current tag array, apply ``transform``, and persist:
    the one read-modify-write path behind every high-level tag intent. No-op if
    the image is unknown. ``bulk``, ``refresh``: see :func:`_dirty_tag_index`."""
    async with async_tx() as conn:
        if not await _mutate_in(conn, image_id, transform, extra=extra):
            return
    _dirty_tag_index(bulk=bulk, refresh=refresh)


async def _mutate_in(
    conn: AsyncConnection,
    image_id: str,
    transform: Callable[[list[str]], list[str]],
    *,
    extra: dict[str, Any] | None = None,
) -> bool:
    """:func:`_mutate_tags` inside the caller's transaction; False if the
    image is unknown (nothing written)."""
    resolved = await resolve_image_id(conn, image_id)
    if resolved is None:
        return False
    current = (
        await conn.execute(sa.select(t.images.c.tags).where(t.images.c._id == resolved))
    ).scalar() or []
    await _persist(conn, resolved, transform(current), extra=extra)
    return True


async def apply_manual(image_id: str, tags: list[str]) -> None:
    await _mutate_tags(
        image_id,
        lambda current: union_tags(
            current, [canonical_tag(to_manual(x)) for x in tags]
        ),
    )


async def remove_tags(image_id: str, tags: list[str]) -> None:
    """Remove stored tags (any kind, prefix included). Either spelling of a
    name matches: the canonical form is what is stored."""
    drop = [canonical_tag(x) for x in tags]
    await _mutate_tags(image_id, lambda current: without_tags(current, drop))


def with_manual_edit(
    existing: list[str], *, add: list[str], remove: list[str]
) -> list[str]:
    """Add and remove *manual* tags (bare names, prefixed here). Removal runs
    first, so a name in both lists ends up present. AI and prompt tags are never
    touched: a bulk edit is curation, not a rewrite of what the tagger or the
    prompt produced."""
    dropped = without_tags(existing, [canonical_tag(to_manual(x)) for x in remove])
    return union_tags(dropped, [canonical_tag(to_manual(x)) for x in add])


# How many images a bulk rewrite holds the writer slot for at once: each chunk
# is its own transaction, so the scanner and AI worker get turns between them.
_CHUNK = 500


def _chunks(items: list[str], size: int) -> Iterator[list[str]]:
    for i in range(0, len(items), size):
        yield items[i : i + size]


class BulkEditStopped(Exception):
    """A bulk edit failed after some chunks committed: they stay applied.
    ``done`` counts the ids those chunks covered, ``matched``/``modified``
    the images in them; the edit is idempotent, so running it again on the
    same selection finishes it."""

    def __init__(self, done: int, total: int, matched: int, modified: int):
        super().__init__(f"stopped after {done} of {total} images")
        self.done, self.total = done, total
        self.matched, self.modified = matched, modified


async def _stored_tags(conn: AsyncConnection, ids: list[str]) -> dict[str, list]:
    """``{stored _id: tags}`` for ``ids`` as stored, then for the slash
    variants of those that missed (bound parameters stay at one per id for
    the usual case)."""
    col = t.images.c

    async def read(candidates: set[str]) -> dict[str, list]:
        rows = await conn.execute(
            sa.select(col._id, col.tags).where(col._id.in_(candidates))
        )
        return {r._id: r.tags for r in rows}

    stored = await read(set(ids))
    variants = {v for i in ids if i not in stored for v in id_variants(i)}
    if variants:
        stored |= await read(variants)
    return stored


async def bulk_manual(
    image_ids: list[str], *, add: list[str], remove: list[str]
) -> tuple[int, int]:
    """Apply one manual-tag edit to many images, ``_CHUNK`` per transaction.

    Chunks, not one transaction: SQLite has one writer, and a selection of
    thousands held in one would outlast ``busy_timeout`` and fail the
    scanner's and AI tagger's writes meanwhile. A failure part-way keeps the
    chunks before it (raised as :class:`BulkEditStopped` once any committed).
    Each chunk reads its images' tags in one query in its transaction, so a
    concurrent edit isn't overwritten. Unknown ids are skipped. Returns
    ``(matched, modified)``.
    """
    done = matched = modified = 0
    seen: set[str] = set()
    try:
        for chunk in _chunks(image_ids, _CHUNK):
            chunk_matched = chunk_modified = 0
            async with async_tx() as conn:
                stored = await _stored_tags(conn, chunk)
                for image_id in chunk:
                    resolved = next(
                        (c for c in id_candidates(image_id) if c in stored), None
                    )
                    if resolved is None or resolved in seen:
                        continue
                    seen.add(resolved)
                    chunk_matched += 1
                    current = stored[resolved] or []
                    new = with_manual_edit(current, add=add, remove=remove)
                    if new != current:
                        chunk_modified += 1
                        await _persist(conn, resolved, new)
            # Counted once the chunk committed.
            done += len(chunk)
            matched += chunk_matched
            modified += chunk_modified
    except Exception as e:
        if done:
            raise BulkEditStopped(done, len(image_ids), matched, modified) from e
        raise
    finally:
        if modified:
            _dirty_tag_index()
    return matched, modified


async def _rewrite_in_chunks(
    ids: list[str], rewrite: Callable[[list[str]], tuple[list[str], dict | None]]
) -> int:
    """Rewrite each image's tags, ``_CHUNK`` images per transaction (tags read
    inside it, so a concurrent edit isn't overwritten). ``rewrite`` maps the
    current tags to ``(new tags, extra columns)``. Returns how many images
    were rewritten (those still present when their chunk ran).
    The tag index is dirtied once after the run, also when a later chunk
    failed and earlier ones stayed committed."""
    rewritten = 0
    try:
        for chunk in _chunks(ids, _CHUNK):
            async with async_tx() as conn:
                rows = (
                    await conn.execute(
                        sa.select(t.images.c._id, t.images.c.tags).where(
                            t.images.c._id.in_(chunk)
                        )
                    )
                ).fetchall()
                for row in rows:
                    new, extra = rewrite(row.tags or [])
                    await _persist(conn, row._id, new, extra=extra)
                    rewritten += 1
    finally:
        _dirty_tag_index()
    return rewritten


async def rename_manual(old: str, new: str) -> int:
    """Rename (or, when ``new`` exists, merge) a manual tag on every image that
    carries it, a chunk of images per transaction. Both are stored ``manual:``
    tags. Returns the number of images changed.

    Each chunk picks the next images still carrying ``old`` inside its own
    transaction, so an image that gains ``old`` mid-run is renamed too."""
    if old == new:
        return 0
    carries_old = sa.exists(
        sa.select(1).where(
            t.image_tags.c.image_id == t.images.c._id,
            t.image_tags.c.tag == old,
        )
    )
    changed = 0
    try:
        while True:
            async with async_tx() as conn:
                rows = (
                    await conn.execute(
                        sa.select(t.images.c._id, t.images.c.tags)
                        .where(carries_old)
                        .order_by(t.images.c._id)
                        .limit(_CHUNK)
                    )
                ).fetchall()
                for row in rows:
                    await _persist(
                        conn, row._id, with_renamed(row.tags or [], old, new)
                    )
            changed += len(rows)
            if len(rows) < _CHUNK:
                break
    finally:
        if changed:
            _dirty_tag_index()
    return changed


@dataclass(frozen=True)
class AIWrite:
    """One image's tagger result, as :func:`replace_ai_many` stores it: the
    AI tags (replacing the old ones), the tagger metadata and its rating
    label."""

    image_id: str
    ai_tags: list[str]
    ai_meta: dict[str, Any]
    rating: str


async def replace_ai(
    image_id: str,
    *,
    ai_tags: list[str],
    ai_meta: dict[str, Any],
    rating: str,
    bulk: bool = False,
) -> None:
    """One image's :func:`replace_ai_many`."""
    await replace_ai_many([AIWrite(image_id, ai_tags, ai_meta, rating)], bulk=bulk)


async def replace_ai_many(writes: list[AIWrite], *, bulk: bool = False) -> None:
    """Replace the AI tags of a few images in one transaction (an AI job's
    write-behind batches them; keep it to a handful, the writer slot is held
    for all of them). Manual and prompt tags stay; an unknown image is
    skipped. All or nothing: a failure rolls every image back.

    ``bulk``: written by a background job, which calls
    :func:`end_bulk_writes` when it ends. Otherwise one image's AI tagging,
    whose image view reads the image's own tags: the tag views are refreshed
    (served the previous ones while they rebuild), not dropped, unless the
    sensitivity filter is on (the image may now be hidden)."""
    if not writes:
        return
    async with async_tx() as conn:
        for w in writes:
            await _mutate_in(
                conn,
                w.image_id,
                lambda current, tags=w.ai_tags: with_replaced_ai(current, tags),
                extra={"ai": w.ai_meta, "rating": _ai_rating(w.rating)},
            )
    _dirty_tag_index(bulk=bulk, refresh=not bulk)


async def clear_ai(image_id: str) -> None:
    """Drop one image's AI tags, tagger metadata and rating (before a re-tag).
    Manual and prompt tags stay, and so does a rating picked by hand.

    Dirties the tag views softly: the re-tag job that follows ends them (its
    :func:`replace_ai`, or :func:`end_bulk_writes` when it ends), so one
    re-tag costs one rebuild, not two. That job ends them on every path,
    including a failed model load, a cancel and a failed image
    (``ai.jobs._note_end``)."""
    await _mutate_tags(
        image_id,
        with_cleared_ai,
        extra={"ai": None, "rating": _ai_rating("-")},
        bulk=True,
    )


# --- Scalar column writes (rating / score / quarantine) -----------------------
#
# These are the only writers of the per-image scalar columns, so the documented
# single-owner rule (rating in particular) holds: no router assembles SQL. Each
# returns the resolved ``_id`` (so the caller can 404) or ``None`` if unknown.


async def _set_columns(image_id: str, **values: Any) -> str | None:
    async with async_tx() as conn:
        resolved = await resolve_image_id(conn, image_id)
        if resolved is None:
            return None
        await conn.execute(
            sa.update(t.images).where(t.images.c._id == resolved).values(**values)
        )
        return resolved


async def set_rating(image_id: str, rating: str) -> tuple[str, str] | None:
    """Pick the content-safety rating by hand (caller normalizes via
    ``normalize_rating``). ``"-"`` (Unrated) hands the rating back to the AI
    tagger: its pick from the stored scores, or ``"-"`` when untagged.
    Returns ``(resolved _id, rating now stored)``, or None if unknown."""
    async with async_tx() as conn:
        resolved = await resolve_image_id(conn, image_id)
        if resolved is None:
            return None
        manual = rating != "-"
        if not manual:
            ai = (
                await conn.execute(
                    sa.select(t.images.c.ai).where(t.images.c._id == resolved)
                )
            ).scalar()
            rating = ai_rating_label((ai or {}).get("rating"))
        await conn.execute(
            sa.update(t.images)
            .where(t.images.c._id == resolved)
            .values(rating=rating, rating_manual=manual)
        )
    # A rating can move the image across the sensitivity filter, which the
    # tag counts and covers follow.
    _dirty_tag_index()
    return resolved, rating


class ChangedSince(Exception):
    """The image no longer has the value the caller expected to replace."""


async def _replace_column(
    image_id: str, column: sa.Column, value: Any, expected: Any = None
) -> tuple[str, Any] | None:
    """Write one column (NULL reads as 0) and return ``(resolved _id, value it
    had)``, or None if unknown. With ``expected``, only over that value:
    raises ``ChangedSince`` when the image has another."""
    async with async_tx() as conn:
        resolved = await resolve_image_id(conn, image_id)
        if resolved is None:
            return None
        row = t.images.c._id == resolved
        now = sa.func.coalesce(column, 0)
        previous = (await conn.execute(sa.select(now).where(row))).scalar_one()
        update = sa.update(t.images).where(row).values({column: value})
        if expected is not None:
            # In the statement: the read above holds no lock on its own.
            update = update.where(now == expected)
        if (await conn.execute(update)).rowcount == 0:
            raise ChangedSince(image_id)
        return resolved, previous


async def set_score(
    image_id: str, score: int, expected: int | None = None
) -> tuple[str, int] | None:
    """Set the 0-5 quality score (caller validates the range). Returns and
    raises as ``_replace_column``."""
    res = await _replace_column(image_id, t.images.c.score, score, expected)
    return res and (res[0], int(res[1]))


async def set_viewed(image_id: str) -> str | None:
    """Stamp when the image view last showed the image (epoch seconds)."""
    return await _set_columns(image_id, last_viewed_at=time.time())


async def set_quarantine(
    image_id: str, quarantined: bool, expected: bool | None = None
) -> tuple[str, bool] | None:
    """Toggle the DB-only quarantine flag (hides from the default feed and
    from the Tags page, whose counts and covers then change). Returns and
    raises as ``_replace_column``."""
    res = await _replace_column(image_id, t.images.c.quarantined, quarantined, expected)
    if res is None:
        return None
    _dirty_tag_index()
    return res[0], bool(res[1])


async def clear_ai_all() -> tuple[int, int]:
    """Clear AI tags across every image, a chunk of images per transaction.
    Returns ``(matched, modified)``."""
    async with async_conn() as conn:
        ids = [
            r._id for r in (await conn.execute(sa.select(t.images.c._id))).fetchall()
        ]
    cleared_extra = {"ai": None, "rating": _ai_rating("-")}
    modified = 0

    def rewrite(current: list[str]):
        nonlocal modified
        new = with_cleared_ai(current)
        if new != current:
            modified += 1
        return new, cleared_extra

    matched = await _rewrite_in_chunks(ids, rewrite)
    return matched, modified


# --- tag_level after the levels change -----------------------------------------
#
# ``tag_level`` is written with the tags (TAG_STATE_COLUMNS); these rewrite it
# alone, for when the levels themselves changed (services/tags/sensitivity.py).
# Each returns how many images changed; the caller invalidates the tag index.

_LEVEL_BATCH = 500


def _tag_level_update():
    return (
        sa.update(t.images)
        .where(t.images.c._id == sa.bindparam("b_id"))
        .values(tag_level=sa.bindparam("b_level", type_=sa.Integer))
    )


def _tag_level_changes(rows: Iterable[Any]) -> list[dict[str, Any]]:
    out = []
    for row in rows:
        level = tag_sensitivity.tag_level(row.tags or [])
        if level != row.tag_level:
            out.append({"b_id": row._id, "b_level": level})
    return out


def recompute_tag_levels_sync() -> int:
    """Recompute every image's ``tag_level``, a batch per transaction."""
    im = t.images.c
    changed = 0
    last_id = ""
    while True:
        with sync_tx() as conn:
            rows = conn.execute(
                sa.select(im._id, im.tags, im.tag_level)
                .where(im._id > last_id)
                .order_by(im._id)
                .limit(_LEVEL_BATCH)
            ).fetchall()
            if not rows:
                return changed
            updates = _tag_level_changes(rows)
            if updates:
                conn.execute(_tag_level_update(), updates)
            changed += len(updates)
            last_id = rows[-1]._id


async def recompute_tag_levels_for(bases: list[str]) -> int:
    """Recompute ``tag_level`` for the images carrying any of ``bases`` (stored
    base names, any kind), a batch per transaction."""
    if not bases:
        return 0
    async with async_conn() as conn:
        ids = sorted(
            {
                r.image_id
                for r in await conn.execute(
                    sa.select(t.image_tags.c.image_id)
                    .where(t.image_tags.c.base.in_(bases))
                    .distinct()
                )
            }
        )
    changed = 0
    for chunk in _chunks(ids, _LEVEL_BATCH):
        async with async_tx() as conn:
            rows = (
                await conn.execute(
                    sa.select(
                        t.images.c._id, t.images.c.tags, t.images.c.tag_level
                    ).where(t.images.c._id.in_(chunk))
                )
            ).fetchall()
            updates = _tag_level_changes(rows)
            if updates:
                await conn.execute(_tag_level_update(), updates)
            changed += len(updates)
    return changed


# --- Sync repo helpers (scanner / reproject threads) --------------------------


def rewrite_tags_sync(
    conn: Connection,
    image_id: str,
    new_tags: list[str],
    extra: dict[str, Any] | None = None,
) -> None:
    """Persist a whole new tag array on a caller-owned sync transaction. For
    one-off data migrations (services/tags/migrations.py) and folding a nested
    library's copies (services/library/nesting.py); like
    :func:`write_prompt_plans_sync`, the caller invalidates the tag index."""
    statements, rows = _persist_statements(image_id, new_tags, extra)
    for stmt in statements:
        conn.execute(stmt)
    if rows:
        conn.execute(sa.insert(t.image_tags), rows)


@dataclass(frozen=True)
class PromptWrite:
    """One image's planned ``prompt:`` tag replacement: worked out from the
    tags it was planned against (``current``), valid while they are still
    the stored ones. Planning is pure, so a caller can do it before its
    transaction and re-plan inside only what changed meanwhile."""

    image_id: str
    current: list[str]
    params: dict[str, Any]
    # The derived join rows to drop and add (only the difference: the rows
    # are exactly the distinct tags of ``current``).
    drop: list[str]
    add: list[dict[str, str]]
    rows: list[dict[str, str]]


def plan_prompt_write(
    image_id: str, current: list[str], prompt_tags: list[str], *, force: bool = False
) -> PromptWrite | None:
    """The write that puts ``prompt_tags`` on an image whose tags are
    ``current``, or None when its tag array comes out the same (unless
    ``force``)."""
    new = with_replaced_prompt(current, prompt_tags)
    if not force and new == current:
        return None
    have, want = set(current), set(new)
    # Bind names carry a ``b_`` prefix: one equal to a column name collides
    # with that column in ``update().values()``.
    params = {
        "b_id": image_id,
        **{f"b_{k}": v for k, v in tag_state_values(new).items()},
    }
    rows = _tag_rows(image_id, new)
    return PromptWrite(
        image_id=image_id,
        current=list(current),
        params=params,
        drop=sorted(have - want),
        add=[r for r in rows if r["tag"] not in have],
        rows=rows,
    )


def write_prompt_plans_sync(
    conn: Connection, plans: list[PromptWrite], *, force: bool = False
) -> int:
    """Apply planned writes on a caller-owned sync transaction whose stored
    tags are each plan's ``current`` (the caller checks). Only the changed
    join rows are touched, unless ``force`` rebuilds them all (a migration
    that changed how join rows are made). Returns how many were written.

    The bulk twin of :func:`_persist_statements` (same columns, same join
    rows), as one executemany per statement. Deliberately does *not*
    invalidate the tag index: only the caller knows when its transaction
    made the write visible (:func:`services.metadata.reproject._flush_batch`
    does, softly per commit, and its run hard once at the end)."""
    if not plans:
        return 0
    conn.execute(
        sa.update(t.images)
        .where(t.images.c._id == sa.bindparam("b_id"))
        .values(
            **{
                k: sa.bindparam(f"b_{k}", type_=t.images.c[k].type)
                for k in TAG_STATE_COLUMNS
            }
        ),
        [p.params for p in plans],
    )
    if force:
        conn.execute(
            sa.delete(t.image_tags).where(
                t.image_tags.c.image_id.in_([p.image_id for p in plans])
            )
        )
        rows = [row for p in plans for row in p.rows]
    else:
        drops = [{"b_id": p.image_id, "b_tag": tag} for p in plans for tag in p.drop]
        if drops:
            conn.execute(
                sa.delete(t.image_tags).where(
                    t.image_tags.c.image_id == sa.bindparam("b_id"),
                    t.image_tags.c.tag == sa.bindparam("b_tag"),
                ),
                drops,
            )
        rows = [row for p in plans for row in p.add]
    if rows:
        # The diff comes from the stored JSON: a join row it lacks (drift)
        # is kept, not a failed insert that rolls the caller's chunk back
        # on every run. ``base`` follows from ``tag``, so the row is right.
        conn.execute(sqlite_insert(t.image_tags).on_conflict_do_nothing(), rows)
    return len(plans)
