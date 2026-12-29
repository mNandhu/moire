"""Character pages: one character's images, look and history, and what the user
set for them.

A character often goes by two tags: the tagger's full name
(``furina_(genshin_impact)``) and the bare name prompts use (``furina``, once
the library backs it, see :mod:`services.tags.categories`). Both are one
character here, keyed by the full name; the bare one is an *alias*.

The page's colour and signature are pure statistics over the character's
tags (:mod:`services.characters.look`); this module reads what they count.
"""

from __future__ import annotations

import re
import time
from collections.abc import Collection
from dataclasses import dataclass

import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from ...database.db import async_conn, async_tx
from ...database import schema as t
from . import attire, look as character_look, picture as character_picture
from ..ai import face_detect, face_worker
from ..tags import (
    image_tags,
    browse as tag_browse,
    categories as tag_categories,
    covers as tag_covers,
    detail as tag_detail,
    index as tag_index,
    views as tag_views,
)
from ..tags.names import canonical_name
from ..images import visibility as image_visibility
from ..images.scores import average


def _hair_eyes(bases) -> list[str]:
    """The tags :func:`character_look.colour_of` reads, among ``bases`` (it
    lowercases them first)."""
    return [b for b in bases if b.lower().endswith(("_hair", "_eyes"))]


def _rows_of(ids, bases: list[str], *, ordered: bool = False):
    """The ``image_tags`` rows of ``bases`` on the images ``ids`` selects.
    The unary ``+`` keeps SQLite from probing the base index once per base
    and image: it walks each base's images and checks them against ``ids``
    (a character's image rows 0.2 s -> 0.02 s at 30k images). In image
    order (``ordered``), as the old plan read them: a palette's ties go by it."""
    it = t.image_tags
    on = tag_detail.unindexed(it.c.image_id)
    return (
        sa.select(it.c.image_id, it.c.base)
        .where(on.in_(ids), it.c.base.in_(bases))
        .order_by(*((it.c.image_id, it.c.tag) if ordered else ()))
    )


async def signature_counts(
    conn, ids, others: list[str], images: int
) -> tuple[dict[str, int], int]:
    """The tag counts a signature reads, and over how many images: ``ids``
    (a subquery of the character's images) without the ones another
    character (``others``, their tag names) is in, when :func:`character_look.reads_solo`
    says those are enough; all of ``images`` otherwise. So a character drawn
    beside someone else doesn't take on their hair and eyes, as long as there
    are enough pictures of them alone."""
    it = t.image_tags
    shared = (
        sa.select(it.c.image_id).where(it.c.image_id.in_(ids), it.c.base.in_(others))
        if others
        else None
    )
    where = [it.c.image_id.in_(ids), it.c.base != ""]
    counted = images
    if shared is not None:
        sub = shared.subquery()
        crowded = (
            await conn.execute(sa.select(sa.func.count(sa.distinct(sub.c.image_id))))
        ).scalar_one()
        if character_look.reads_solo(images, images - crowded):
            where.append(it.c.image_id.not_in(shared))
            counted = images - crowded
    counts = dict(
        (
            await conn.execute(
                sa.select(it.c.base, sa.func.count(sa.distinct(it.c.image_id)))
                .where(*where)
                .group_by(it.c.base)
            )
        ).fetchall()
    )
    return counts, counted


@dataclass(frozen=True)
class Look:
    """What a character's images say about them (:func:`look_of`). Frozen,
    tuples only: one is memoized and shared by every caller."""

    images: int  # the images they're in
    counted: int  # the ones the signature was read from (signature_counts)
    signature: tuple[tuple[str, int], ...]  # (tag, images), uncapped
    gender: str | None


async def look_of(
    gen: int, key: str, names: list[str], key_of: dict[str, str], rows: list[dict]
) -> Look:
    """The look of the character ``key`` (all its ``names``; ``key_of`` and
    ``rows`` from :func:`named`): how many images they're in, their
    :func:`character_look.signature`, uncapped and unfiltered (the page keeps the
    :data:`character_look.LOOK` facets, a recipe splits identity from attire), and their
    :func:`character_look.gender`. Kept until the next tag write; ``gen`` is the
    generation captured before ``key_of`` and ``rows`` were read. A new
    tagger vocabulary doesn't bump the generation, so the vocabulary it was
    read with is kept beside it."""
    vocab = await tag_categories.load()

    async def build() -> tuple[tag_categories.Vocab, Look]:
        return vocab, await _look(key, names, key_of, rows, vocab)

    _, look = await tag_index.cached(
        "derived", f"look:{key}", build, valid=lambda v: v[0] is vocab, gen=gen
    )
    return look


async def _look(
    key: str,
    names: list[str],
    key_of: dict[str, str],
    rows: list[dict],
    vocab: tag_categories.Vocab,
) -> Look:
    ids = tag_detail.image_ids(names)
    it = t.image_tags
    async with async_conn() as conn:
        n = (
            await conn.execute(
                sa.select(sa.func.count(sa.distinct(it.c.image_id))).where(
                    it.c.image_id.in_(ids)
                )
            )
        ).scalar_one()
        total = await tag_detail.visible_count(conn)
        here, counted = await signature_counts(
            conn, ids, [c for c in key_of if c not in names], n
        )
    sig = character_look.signature(
        here,
        counted,
        {r["tag"]: r["count"] for r in rows},
        total,
        skip=set(key_of) | set(names),
        visual=vocab.general,
        # Callers filter first and cap after: near-duplicate images tie many
        # scene tags at the top and would crowd out hair and eyes.
        limit=len(here),
    )
    return Look(
        n,
        counted,
        tuple((s["tag"], s["count"]) for s in sig),
        character_look.gender(here, counted),
    )


def _next_page(folds: dict[str, str], tag: str, page_of: Collection[str]) -> str:
    """The first page ``tag``'s merges reach that is there (``page_of``);
    where they end when none is. Pure."""
    seen, at = {tag}, folds[tag]
    while at not in page_of and at in folds and at not in seen:
        seen.add(at)
        at = folds[at]
    return at


def groups(
    characters: list[str],
    vocab: tag_categories.Vocab,
    folds: dict[str, str] | None = None,
    made: Collection[str] = (),
) -> dict[str, list[str]]:
    """Each character's names, keyed by the one the page uses: a bare name
    joins its full name when both are in the library. ``folds`` (page key ->
    page key, :func:`folds`) then put a merged page's names after its
    target's, following merges of merges. A fold's ends are read as the
    pages those names are on now (a bare name joins its full name once that
    turns up); one whose either end has no images any more is passed over,
    but for a target that is ``made`` by hand: it has the merged page's.
    Pure."""
    present = {c.lower(): c for c in characters}
    out: dict[str, list[str]] = {}
    for c in characters:
        cand = vocab.candidates.get(c.lower())
        if cand is not None and cand.full in present:
            out.setdefault(present[cand.full], [present[cand.full]]).append(c)
        else:
            out.setdefault(c, [c])
    if not folds:
        return out
    page_of = {n: k for k, ns in out.items() for n in ns}
    # One made by hand joins only once a page with images leads to it.
    for k in list(folds):
        to = fold_end(folds, k)
        if k in page_of and to in made and to not in page_of:
            out[to], page_of[to] = [to], to
    # Past pages that aren't there.
    folds = {k: _next_page(folds, k, page_of) for k in folds}
    folds = {
        page_of[k]: page_of[to]
        for k, to in folds.items()
        if k in page_of and to in page_of and page_of[k] != page_of[to]
    }

    def last(key: str) -> str:
        seen = {key}
        while (nxt := folds.get(key)) is not None and nxt in out and nxt not in seen:
            seen.add(nxt)
            key = nxt
        return key

    moves = {k: last(k) for k in folds if k in out}
    # A loop (refused when written) folds nowhere.
    moves = {k: to for k, to in moves.items() if to != k and moves.get(to, to) == to}
    names = {k: out[k] for k in moves}
    for k, to in moves.items():
        out[to] = list(dict.fromkeys([*out[to], *names[k]]))
    for k in moves:
        del out[k]
    return out


def fold_end(folds: dict[str, str], tag: str) -> str:
    """Where ``tag``'s merge leads, following merges of merges (itself when
    it isn't merged, or they go round). Pure."""
    seen, at = {tag}, tag
    while (to := folds.get(at)) is not None:
        if to in seen:
            return tag
        seen.add(to)
        at = to
    return at


async def folds(conn) -> dict[str, str]:
    """Every merged page's target (``character_folds``)."""
    f = t.character_folds
    return dict((await conn.execute(sa.select(f.c.from_tag, f.c.into_tag))).all())


async def _read_groups(
    rows: list[dict], vocab: tag_categories.Vocab
) -> dict[str, list[str]]:
    """:func:`groups` of the characters among the browse ``rows``."""
    async with async_conn() as conn:
        merged = await folds(conn)
        made = await _made(conn, {r["tag"] for r in rows}) if merged else []
    chars = [r["tag"] for r in rows if r["category"] == "character"]
    return groups(chars, vocab, merged, {r["tag"] for r in made})


async def grouped() -> tuple[dict[str, list[str]], dict[str, str], list[dict]]:
    """Every character's names by page key (:func:`groups`), every character
    name's page key, and the browse rows."""
    rows = await tag_browse.browse("all")
    vocab = await tag_categories.load()
    found = await _read_groups(rows, vocab)
    key_of = {name: key for key, names in found.items() for name in names}
    return found, key_of, rows


async def named(base: str) -> tuple[str, list[str], dict[str, str], list[dict]]:
    """``base``'s page key and all its names; every character name's page key;
    and the browse rows. A name no image has yet, merged into a character
    ahead of its images, is that character's."""
    found, key_of, rows = await grouped()
    if base not in key_of:
        async with async_conn() as conn:
            to = fold_end(await folds(conn), base)
        if to in key_of or (to != base and await is_made(to, rows)):
            base = to
    key = key_of.get(base, base)
    return key, found.get(key, [base]), key_of, rows


async def names_of(base: str) -> tuple[str, list[str], bool]:
    """``base``'s page key, all its names (itself alone if not a
    character), and whether it is a character."""
    key, names, key_of, _ = await named(base)
    return key, names, base in key_of


async def search_names(name: str) -> tuple[str, ...]:
    """The tag bases that mean the character ``name`` in a search: all its
    names, merged characters' included (a name that is no character is just
    that tag). Character tags are lower case (the tagger's, and those made by
    hand), so `Hu Tao` from a link finds `hu_tao`."""
    _, names, _ = await names_of(canonical_name(name).lower())
    return tuple(dict.fromkeys(canonical_name(n) for n in names))


# -- Characters made by hand ----------------------------------------------------
#
# A character the library has no image of yet (Fern, before the first one is
# made): a ``characters`` row with kind "character" whose tag no image
# carries. Once one does, it is an ordinary character and the row is just its
# settings.


async def _made(conn, present: set[str], tag: str | None = None) -> list[dict]:
    """Hand-made character rows (one, with ``tag``) whose tag is not among
    ``present`` (the library's tags, compared without case)."""
    c = t.characters
    q = sa.select(c).where(c.c.kind == "character")
    if tag is not None:
        q = q.where(c.c.tag == tag)
    lowered = {p.lower() for p in present}
    rows = (await conn.execute(q)).mappings()
    return [dict(r) for r in rows if r["tag"].lower() not in lowered]


async def is_made(key: str, rows: list[dict]) -> bool:
    """Whether ``key`` is a hand-made character no image carries; ``rows``
    are the library's tag rows (from :func:`named`)."""
    async with async_conn() as conn:
        return bool(await _made(conn, {r["tag"] for r in rows}, key))


async def made_tags(rows: list[dict]) -> list[str]:
    """The hand-made characters no image carries; ``rows`` as in
    :func:`is_made`."""
    async with async_conn() as conn:
        return [r["tag"] for r in await _made(conn, {r["tag"] for r in rows})]


async def create(tag: str, patch: dict) -> dict:
    """Make a character by hand, with the settings in ``patch``; returns the
    stored row. Refused when the tag already is a character, or the tagger's
    full name of a bare name the library has as one (``furina``)."""
    if not tag:
        raise CharacterError("tag is required")
    key, names, key_of, rows = await named(tag)
    vocab = await tag_categories.load()
    bare = [b for b, cand in vocab.candidates.items() if cand.full == key.lower()]
    if key in key_of or await is_made(key, rows) or any(b in key_of for b in bare):
        raise Taken("Already a character")
    return await update(tag, {**patch, "kind": "character"})


async def remove_made(tag: str) -> bool:
    """Forget a hand-made character, its recipe, own outfits and cover pin, only
    while no image carries it (a library character is turned off with kind
    instead)."""
    _, _, key_of, rows = await named(tag)
    # In use through a page merged into it, it has images too.
    if tag in key_of or not await is_made(tag, rows):
        return False
    async with async_tx() as conn:
        for table in (
            t.characters,
            t.recipe_edits,
            t.recipe_additions,
            t.recipe_genders,
        ):
            await conn.execute(sa.delete(table).where(table.c.tag == tag))
        await tag_covers.drop_pin(conn, tag)
        f = t.character_folds
        await conn.execute(sa.delete(f).where(f.c.into_tag == tag))
        # Its own outfits go; shared ones stay, since every character lists them.
        private = (t.outfits.c.character == tag) & t.outfits.c.shared.isnot(True)
        await conn.execute(
            sa.delete(t.outfit_hidden).where(
                (t.outfit_hidden.c.character == tag)
                | t.outfit_hidden.c.outfit_id.in_(
                    sa.select(t.outfits.c._id).where(private)
                )
            )
        )
        await conn.execute(sa.delete(t.outfits).where(private))
        await conn.execute(
            sa.delete(t.outfit_defaults).where(t.outfit_defaults.c.character == tag)
        )
    await character_picture.sweep()
    tag_index.invalidate()
    return True


def _made_entry(row: dict) -> dict:
    return {
        "tag": row["tag"],
        "aliases": [],
        "count": 0,
        "thumb_image_id": None,
        "name": row.get("name"),
        "series": row.get("series"),
        "color": row.get("color"),
        "focus": None,
        **character_picture.shown(row),
    }


def made_page(row: dict) -> dict:
    """The page of a character no image has yet: settings only."""
    return {
        "tag": row["tag"],
        "count": 0,
        "category": "character",
        "first_used": None,
        "last_used": None,
        "sources": {"ai": 0, "prompt": 0, "manual": 0},
        "months": [],
        "loras": [],
        "embeddings": [],
        "workflows": [],
        "related": [],
        "thumb_image_id": None,
        "cover": None,
        "aliases": [],
        "name": row.get("name"),
        "series": row.get("series"),
        "kind": row.get("kind"),
        "color": row.get("color"),
        "focus": None,
        **character_picture.shown(row),
        "palette": [],
        "cover_blurhash": None,
        "signature": [],
        "signature_images": 0,
        "with": [],
        "best": [],
        "scored": {"count": 0, "average": None},
        "ratings": {},
        "made": True,
        "merged": [],
    }


async def listing() -> list[dict]:
    """Every character, aliases folded in, most images first: what the image
    view shows as the people in a picture. Cached with the tag lists; the
    avatar crops are read fresh, since the face detector fills them in the
    background and can be switched off."""
    rows = await tag_index.cached("views", "characters", _listing)
    avatars = await _avatars([r["thumb_image_id"] for r in rows])
    faces = await face_detect.model.ready()
    # Fresh dicts and lists per call: the cached rows are shared.
    return [
        {
            **r,
            "aliases": list(r["aliases"]),
            "focus": list(r["focus"]) if r["focus"] else r["focus"],
            **(
                avatars.get(r["thumb_image_id"], _NO_AVATAR)
                if r["thumb_image_id"]
                # Made by hand: the picture they were made from, if any.
                else {
                    "face": r.get("face") if faces else None,
                    "aspect": r.get("aspect"),
                }
            ),
        }
        for r in rows
    ]


_NAMES_PER_QUERY = 500


async def made_between(
    since: float, until: float | None, limit: int, *, with_ids: bool = False
) -> list[dict]:
    """The characters in the visible images made (file mtime, the feed's
    order) from ``since`` to before ``until``, by page key with their image
    counts, most first: who an evening or a month was spent on. With
    ``with_ids``, each one's image ids too (a session's few). Walks the
    images in the range (``ix_images_recent``), then each one's tag rows."""
    rows = await tag_index.cached("views", "characters", _listing)
    # A name two characters share (a bare alias) counts for both.
    keys_of: dict[str, set[str]] = {}
    for r in rows:
        for n in (r["tag"], *r["aliases"]):
            keys_of.setdefault(n, set()).add(r["tag"])
    if not keys_of:
        return []
    it = t.image_tags
    when = t.SORT_RECENT
    conds = [when >= since, image_visibility.visible()]
    if until is not None:
        conds.append(when < until)
    names = sorted(keys_of)
    images: dict[str, set[str]] = {}
    async with async_conn() as conn:
        # In chunks: one bound parameter per name, and a library's names can
        # pass SQLite's limit on them.
        for i in range(0, len(names), _NAMES_PER_QUERY):
            chunk = names[i : i + _NAMES_PER_QUERY]
            stmt = (
                sa.select(it.c.image_id, it.c.base)
                .select_from(t.images.join(it, it.c.image_id == t.images.c._id))
                .where(*conds, tag_detail.unindexed(it.c.base).in_(chunk))
            )
            for image_id, base in await conn.execute(stmt):
                for key in keys_of[base]:
                    images.setdefault(key, set()).add(image_id)
    out = [
        {"tag": k, "count": len(v), **({"image_ids": sorted(v)} if with_ids else {})}
        for k, v in images.items()
    ]
    out.sort(key=lambda r: (-r["count"], r["tag"]))
    return out[:limit]


async def _listing() -> list[dict]:
    # Only the tags that may be characters: the full Tags list is most of a
    # second on a big library, and the character list is rebuilt after every
    # tag write.
    vocab = await tag_categories.load()
    rows = await tag_browse.character_rows(vocab)
    by = {r["tag"]: r for r in rows}
    found = await _read_groups(rows, vocab)
    key_of = {name: key for key, names in found.items() for name in names}
    images: dict[str, set[str]] = {}
    hair_eyes: list[tuple[str, str]] = []
    async with async_conn() as conn:
        if key_of:
            ids = tag_detail.image_ids(list(key_of))
            for image_id, base in await conn.execute(_rows_of(ids, list(key_of))):
                images.setdefault(key_of[base], set()).add(image_id)
            # Not tag_views.library_bases(): a cached input would date this
            # view to its build. A walk of the base index.
            colours = _hair_eyes(
                (
                    await conn.execute(sa.select(t.image_tags.c.base).distinct())
                ).scalars()
            )
            hair_eyes = [
                (r.image_id, r.base)
                for r in await conn.execute(_rows_of(ids, colours, ordered=True))
            ]
        meta = await _meta(conn, list(found))
        covers = await _covers(conn, found, by)
        merged = await folds(conn)
        # One merged into another is no entry of its own.
        made = [
            r
            for r in await _made(conn, set(by))
            if fold_end(merged, r["tag"]) == r["tag"]
        ]
    keys_on: dict[str, set[str]] = {}
    for key, ids in images.items():
        for image_id in ids:
            keys_on.setdefault(image_id, set()).add(key)
    by_image: dict[str, list[tuple[str, str]]] = {}
    for row in hair_eyes:
        by_image.setdefault(row[0], []).append(row)

    def colour(key: str) -> str | None:
        if meta.get(key, {}).get("color"):
            return meta[key]["color"]
        ids = images.get(key, set())
        crowded = {i for i in ids if len(keys_on[i]) > 1}
        # In image order, like the page's rows: a tie between two colours
        # goes the same way on both (a set's order changes per process).
        rows = [r for i in sorted(ids) for r in by_image.get(i, [])]
        found_colours = character_look.solo_palette(rows, len(ids), crowded)
        return found_colours[0] if found_colours else None

    out = [
        {
            "tag": key,
            "aliases": names[1:],
            "count": len(images[key]) if key in images else by[key]["count"],
            "thumb_image_id": covers[key],
            "name": meta.get(key, {}).get("name"),
            "series": meta.get(key, {}).get("series"),
            "color": colour(key),
            "focus": _focus(meta.get(key)),
        }
        for key, names in found.items()
    ]
    out += [_made_entry(r) for r in made if r["tag"] not in found]
    out.sort(key=lambda r: (-r["count"], r["tag"]))
    return out


async def _covers(
    conn, found: dict[str, list[str]], by: dict[str, dict]
) -> dict[str, str | None]:
    """Each character's avatar image. A pin may be an image tagged under an
    alias only (``furina``), which the Tags list's cover can't pick, so a
    visible pin carrying any of the character's names wins here."""
    pins = await tag_covers.pins(conn, set(found))
    it = t.image_tags
    valid: set[tuple[str, str]] = set()
    if pins:
        rows = await conn.execute(
            sa.select(it.c.image_id, it.c.base).where(
                it.c.image_id.in_(set(pins.values())),
                sa.exists(
                    sa.select(1).where(
                        t.images.c._id == it.c.image_id,
                        image_visibility.visible(),
                    )
                ),
            )
        )
        valid = {(r.image_id, r.base) for r in rows}
    return {
        key: pins[key]
        if key in pins and any((pins[key], n) in valid for n in names)
        # One made by hand has only its merged pages' images.
        else next((by[n]["thumb_image_id"] for n in names if n in by), None)
        for key, names in found.items()
    }


_NO_AVATAR = {"face": None, "aspect": None}


async def _avatars(image_ids: list[str | None]) -> dict[str, dict]:
    """Each avatar image's shape (width / height) and the face found in it,
    for cropping. Images not yet looked at go to the face detector."""
    ids = [i for i in image_ids if i]
    if not ids:
        return {}
    async with async_conn() as conn:
        shapes = (
            await conn.execute(
                sa.select(t.images.c._id, t.images.c.width, t.images.c.height).where(
                    t.images.c._id.in_(ids)
                )
            )
        ).fetchall()
    # Switched off: no crops, even from faces already found.
    faces = await face_detect.faces_for(ids) if await face_detect.model.ready() else {}
    await face_worker.get_face_worker().queue([i for i in ids if i not in faces])
    return {
        r._id: {
            "face": list(faces[r._id]) if r._id in faces else None,
            "aspect": r.width / r.height if r.width and r.height else None,
        }
        for r in shapes
    }


def _focus(meta: dict | None) -> list[float] | None:
    if not meta or meta.get("focus_x") is None or meta.get("focus_y") is None:
        return None
    point = [meta["focus_x"], meta["focus_y"]]
    return point + [meta["focus_size"]] if meta.get("focus_size") else point


async def _meta(conn, keys: list[str]) -> dict[str, dict]:
    if not keys:
        return {}
    rows = (
        await conn.execute(sa.select(t.characters).where(t.characters.c.tag.in_(keys)))
    ).mappings()
    return {r["tag"]: dict(r) for r in rows}


_BEST = 12


async def page(base: str) -> dict | None:
    """Everything a character page shows (``None`` when no image has the
    tag). ``tag`` is the page's key: a bare name answers with its full one.

    Any other tag gets the same page (the tag page, see ``/tags/character``)
    without the look: only a character's ``palette`` and ``signature`` are
    read, a plain tag's come back empty."""
    gen = tag_index.current_generation()  # before reading what the look reads
    key, names, key_of, rows = await named(base)
    detail = await tag_detail.detail(key, "all", aliases=tuple(names[1:]))
    if detail is None:
        async with async_conn() as conn:
            made = await _made(conn, {r["tag"] for r in rows}, key)
            merged = await _merged_into(conn, key, key_of)
        if not made:
            return None
        got = {**made_page(made[0]), "merged": merged}
        # As in :func:`_avatars`: no crops while it is switched off.
        return got if await face_detect.model.ready() else {**got, "face": None}
    core, crowded = await _page_core(key, names, key_of, rows, detail)
    if detail["category"] == "character":
        look = await _page_look(gen, key, names, key_of, rows, detail["count"], crowded)
    else:
        look = {"palette": [], "signature": [], "signature_images": 0}
    async with async_conn() as conn:
        merged = await _merged_into(conn, key, key_of)
    return {**core, **look, "merged": merged}


async def _merged_into(conn, key: str, key_of: dict[str, str]) -> list[str]:
    """Every page merged into ``key``'s, also through a merge of a merge (each
    can be split off on its own), those with no images yet or any more too."""
    merged = await folds(conn)

    def lands(tag: str) -> str:
        if tag in key_of:
            return key_of[tag]
        end = fold_end(merged, tag)
        return key_of.get(end, end)

    return sorted(m for m in merged if lands(m) == key)


async def _page_core(
    key: str, names: list[str], key_of: dict[str, str], rows: list[dict], detail: dict
) -> tuple[dict, set[str]]:
    """Every tag page's part: the panel ``detail``, cover, who else is on the
    images, the best and scored ones, ratings and the LoRAs' scores. Also the
    images another character is on too (for :func:`_page_look`)."""
    ids = tag_detail.image_ids(names)
    im = t.images
    by = {r["tag"]: r for r in rows}
    async with async_conn() as conn:
        cover = (await _covers(conn, {key: names}, by))[key]
        others = (
            await conn.execute(_rows_of(ids, [c for c in key_of if c not in names]))
        ).fetchall()
        best = (
            await conn.execute(
                sa.select(im.c._id, im.c.score)
                .where(im.c._id.in_(ids), im.c.score > 0)
                .order_by(im.c.score.desc(), im.c.mtime.desc())
                .limit(_BEST)
            )
        ).fetchall()
        scored = (
            await conn.execute(
                sa.select(sa.func.count(), sa.func.sum(im.c.score)).where(
                    im.c._id.in_(ids), im.c.score > 0
                )
            )
        ).one()
        lora_scores = (
            await conn.execute(
                sa.select(
                    t.image_loras.c.name,
                    sa.func.count(),
                    sa.func.sum(im.c.score),
                )
                .select_from(
                    t.image_loras.join(im, im.c._id == t.image_loras.c.image_id)
                )
                .where(t.image_loras.c.image_id.in_(ids), im.c.score > 0)
                .group_by(t.image_loras.c.name)
            )
        ).fetchall()
        ratings = (
            await conn.execute(
                sa.select(im.c.rating, sa.func.count())
                .where(im.c._id.in_(ids), im.c.rating.in_(image_tags.RATINGS[1:]))
                .group_by(im.c.rating)
            )
        ).fetchall()
        meta = (await _meta(conn, [key])).get(key, {})
        cover_hash = (
            await conn.execute(sa.select(im.c.blurhash).where(im.c._id == cover))
        ).scalar()

    lora_total = {name: (cnt, total) for name, cnt, total in lora_scores}
    for lora in detail["loras"]:
        cnt, total = lora_total.get(lora["name"], (0, None))
        lora["score"] = average(cnt, total)
    shared: dict[str, set[str]] = {}
    for image_id, other in others:
        shared.setdefault(key_of[other], set()).add(image_id)
    with_others = sorted(
        ({"tag": k, "count": len(v)} for k, v in shared.items()),
        key=lambda r: (-r["count"], r["tag"]),
    )
    crowded = set().union(*shared.values()) if shared else set()
    core = {
        **detail,
        "tag": key,
        "cover": cover,
        "aliases": names[1:],
        "name": meta.get("name"),
        "series": meta.get("series"),
        "kind": meta.get("kind"),
        "color": meta.get("color"),
        "focus": _focus(meta),
        **(await _avatars([cover])).get(cover or "", _NO_AVATAR),
        "cover_blurhash": cover_hash,
        "with": with_others[:12],
        "best": [{"image_id": r._id, "score": r.score} for r in best],
        "scored": {"count": scored[0], "average": average(*scored)},
        "ratings": {r: c for r, c in ratings},
    }
    return core, crowded


async def _page_look(
    gen: int,
    key: str,
    names: list[str],
    key_of: dict[str, str],
    rows: list[dict],
    n: int,
    crowded: set[str],
) -> dict:
    """A character page's look: the colours of their hair and eyes, and the
    signature tags of how they're drawn and dressed (:func:`look_of`), over
    their ``n`` images (``crowded``: the ones another character is on too)."""
    look = await look_of(gen, key, names, key_of, rows)
    # Fresh, not served stale behind an AI job's refresh: a colour it just
    # added must reach the palette as it reaches the list.
    colours = _hair_eyes(await tag_views.library_bases(stale=False))
    async with async_conn() as conn:
        hair_eyes = (
            await conn.execute(
                _rows_of(tag_detail.image_ids(names), colours, ordered=True)
            )
        ).fetchall()
    return {
        "palette": character_look.solo_palette(
            [tuple(r) for r in hair_eyes], n, crowded
        ),
        # Their look: how they're drawn and dressed. Scene, framing, pose
        # and expression shared by a few images from one set aren't it; a
        # tag the groups don't place (`cat_girl`, `tail`) stays.
        "signature": [
            {"tag": tag, "count": count}
            for tag, count in look.signature
            if attire.facet_of(tag) in character_look.LOOK
        ][:30],
        # The images the signature was read from: few means it's a guess.
        "signature_images": look.counted,
    }


FIELDS = ("name", "series", "kind", "color", "focus_x", "focus_y", "focus_size")
_HEX = re.compile(r"^#[0-9a-fA-F]{6}$")


class CharacterError(ValueError):
    """An invalid character setting (HTTP 422)."""


class Taken(CharacterError):
    """Making a character that already is one (HTTP 409)."""


def clean(patch: dict) -> dict:
    """Validate a settings patch; empty strings clear a field. Pure."""
    out: dict = {}
    for field, value in patch.items():
        if field not in FIELDS:
            raise CharacterError(f"unknown field {field!r}")
        if isinstance(value, str):
            value = value.strip() or None
        if value is None:
            out[field] = None
        elif field in ("name", "series"):
            if not isinstance(value, str) or len(value) > 120:
                raise CharacterError(f"{field} must be text up to 120 characters")
            out[field] = value
        elif field == "kind":
            if value not in ("character", "general"):
                raise CharacterError("kind must be 'character' or 'general'")
            out[field] = value
        elif field == "color":
            if not isinstance(value, str) or not _HEX.match(value):
                raise CharacterError("color must be #rrggbb")
            out[field] = value.lower()
        else:
            if not isinstance(value, (int, float)) or not 0 <= value <= 1:
                raise CharacterError(f"{field} must be between 0 and 1")
            if field == "focus_size" and value == 0:
                raise CharacterError("focus_size must be above 0")
            out[field] = float(value)
    return out


async def update(tag: str, patch: dict) -> dict:
    """Store what the user set for a character, under the name its page uses
    whichever name it was given; returns the stored row."""
    values = clean(patch)
    key, *_ = await names_of(tag_covers.pin_key(tag))
    async with async_tx() as conn:
        if values:
            stmt = sqlite_insert(t.characters).values(
                tag=key, updated_at=time.time(), **values
            )
            await conn.execute(
                stmt.on_conflict_do_update(
                    index_elements=[t.characters.c.tag],
                    set_={**values, "updated_at": stmt.excluded.updated_at},
                )
            )
        row = (await _meta(conn, [key])).get(key, {"tag": key})
    # Every field shows in the cached character list; `kind` also moves the
    # tag between the character and general lists.
    if values:
        tag_index.invalidate()
    return row
