"""Find images by file name, for the Ctrl/Cmd+K search.

Matches the image's path inside its library (the part of ``_id`` after
``{library_id}:``), so a folder name finds its images too but the library's
own root on disk doesn't match everything. ``_`` and space are one, like tag
names: ``comfyui 0012`` finds ``ComfyUI_00123_.png``. Hidden images (the
sensitivity filter, quarantine) never come back.
"""

from __future__ import annotations

import posixpath

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from . import visibility as image_visibility

# Matches read before ranking: newest first, so a common word still answers
# from the latest images without walking the whole library.
SCAN = 200


def normalize(text: str) -> str:
    """The form both sides are compared in: lower case, ``_`` as space,
    runs of space as one, ``\\`` as ``/``."""
    return " ".join(text.replace("_", " ").replace("\\", "/").lower().split())


def _relative_path():
    return sa.func.substr(t.images.c._id, sa.func.length(t.images.c.library_id) + 2)


_ESC = "^"


def _rough(needle: str) -> str:
    """A LIKE pattern over the raw ``_id`` that every match also matches: a
    space or ``/`` in the needle is any one character (the stored ``_`` or
    ``\\`` it may stand for), and LIKE already ignores ASCII case, as far as
    SQLite's ``lower`` goes. The relative path is a suffix of ``_id`` and the
    exact match maps it one character for one, so nothing it finds is lost.
    It reads only ``_id``, which the sort index holds, so a row is fetched
    only when it may match: a search that finds nothing never reads one."""
    out = []
    for ch in needle:
        if ch in " /":
            out.append("_")
        elif ch in ("%", "_", _ESC):
            out.append(_ESC + ch)
        else:
            out.append(ch)
    return f"%{''.join(out)}%"


def _rank(needle: str, name: str) -> int:
    """File names that start with the query, then ones holding it, then
    images found by a folder name only."""
    n = normalize(name)
    if n.startswith(needle):
        return 0
    return 1 if needle in n else 2


def name_matches(query: str):
    """Images whose path inside their library holds ``query`` (compared in
    :func:`normalize` form): the one rule this search and the feed's ``name``
    filter share, so a file the search offers is one the filter shows. An
    empty query matches everything."""
    needle = normalize(query)
    if not needle:
        return sa.true()
    # SQLite has no regex replace; collapsing repeated spaces on the stored
    # side would need one, so a doubled `__` only matches a doubled space.
    spelled = sa.func.lower(
        sa.func.replace(sa.func.replace(_relative_path(), "_", " "), "\\", "/")
    )
    return sa.and_(
        # First, so SQLite tests it before fetching the row.
        t.images.c._id.like(_rough(needle), escape=_ESC),
        spelled.contains(needle, autoescape=True),
    )


async def search(query: str, limit: int) -> list[dict]:
    needle = normalize(query)
    if not needle:
        return []
    rel = _relative_path()
    stmt = (
        sa.select(t.images.c._id, rel.label("rel"), t.images.c.thumb_key)
        .where(name_matches(query), image_visibility.visible())
        .order_by(t.SORT_RECENT.desc(), t.images.c._id.desc())
        .limit(SCAN)
    )
    async with async_conn() as conn:
        rows = (await conn.execute(stmt)).mappings().all()
    out = []
    for r in rows:
        rel_path = r["rel"].replace("\\", "/")
        folder, name = posixpath.split(rel_path)
        out.append(
            {
                "_id": r["_id"],
                "name": name,
                "folder": folder,
                "thumb_key": r["thumb_key"],
            }
        )
    # Stable: newest first within each rank.
    out.sort(key=lambda row: _rank(needle, row["name"]))
    return out[:limit]


# --- The positive prompt's text --------------------------------------------


_ASCII_LOWER = str.maketrans(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ_", "abcdefghijklmnopqrstuvwxyz "
)
# Runs of space a stored prompt's spacing collapses, at most: each pass
# halves a run, so three take up to eight spaces to one.
_SPACE_PASSES = 3


def _fold(text: str) -> str:
    """Lower case as SQLite's ``lower`` and ``LIKE`` fold it (ASCII only, so
    both sides agree on ``É``), ``_`` as space. One character for one."""
    return text.translate(_ASCII_LOWER)


def prompt_needle(text: str) -> str:
    """The form prompt text is compared in: :func:`_fold`, runs of space
    (line breaks, tabs) as one (``blue_eyes`` finds ``blue eyes``)."""
    return " ".join(_fold(text).split())


def _spelled_prompt():
    """``gen_prompt`` in :func:`prompt_needle` form, as far as SQL goes: line
    breaks and tabs as spaces, runs of up to eight spaces as one."""
    col = sa.func.replace(t.images.c.gen_prompt, "_", " ")
    for ch in ("\n", "\r", "\t"):
        col = sa.func.replace(col, ch, " ")
    for _ in range(_SPACE_PASSES):
        col = sa.func.replace(col, "  ", " ")
    return sa.func.lower(col)


def prompt_matches(query: str):
    """Images whose positive prompt holds ``query`` (compared in
    :func:`prompt_needle` form): the feed's ``ptext`` filter and the
    gallery search's prompt row share it."""
    needle = prompt_needle(query)
    if not needle:
        return sa.true()
    # First, each word as stored: every match holds them (a word has no
    # space, so no `_` either), and the plain LIKE turns most rows away
    # before the respelling below has to run.
    words = [t.images.c.gen_prompt.contains(w, autoescape=True) for w in needle.split()]
    return sa.and_(
        t.images.c.gen_prompt.isnot(None),
        *words,
        _spelled_prompt().contains(needle, autoescape=True),
    )


# Characters a snippet keeps either side of the match.
_BEFORE, _AFTER = 30, 50


def snippet(prompt: str, needle: str) -> str:
    """The part of ``prompt`` around ``needle``'s first match, cut at word
    gaps, an ellipsis where it was cut. Its spacing collapsed, as the match
    reads it."""
    text = " ".join(prompt.split())
    at = _fold(text).find(needle)
    if at < 0:
        at, needle = 0, ""
    start = max(0, at - _BEFORE)
    end = min(len(text), at + len(needle) + _AFTER)
    if start > 0:
        gap = text.find(" ", start, at)
        start = gap + 1 if gap >= 0 else start
    if end < len(text):
        gap = text.rfind(" ", at + len(needle), end)
        end = gap if gap >= 0 else end
    cut = text[start:end].strip()
    return f"{'…' if start > 0 else ''}{cut}{'…' if end < len(text) else ''}"


async def search_prompts(
    query: str, limit: int, quarantined: int | None = None
) -> list[dict]:
    """The newest images of the view (the default feed's, or with
    ``quarantined=1`` the Quarantined view's) whose prompt holds ``query``,
    each with the part of the prompt around it. The sensitivity filter
    applies to both."""
    needle = prompt_needle(query)
    if not needle:
        return []
    stmt = (
        sa.select(t.images.c._id, t.images.c.gen_prompt)
        .where(prompt_matches(query), image_visibility.in_view(quarantined))
        .order_by(t.SORT_RECENT.desc(), t.images.c._id.desc())
        .limit(limit)
    )
    async with async_conn() as conn:
        rows = (await conn.execute(stmt)).all()
    return [{"_id": r[0], "snippet": snippet(r[1], needle)} for r in rows]
