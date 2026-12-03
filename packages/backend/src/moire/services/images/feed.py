"""Image feed: the cursor-paged stream of Images matching an Image filter.

The single owner of how a filter becomes SQL. A :class:`FeedFilter` validates its
own inputs on construction (raising :class:`FeedFilterError`, which the router maps
to HTTP 422); :func:`feed_where` turns it into a WHERE clause; :func:`list_feed`
and :func:`list_groups` run the cursor-paged feed and the batch-collapsed grouped
view. Keeping validation + SQL here (not in the router) makes the feed testable
without FastAPI and lets the feed and grouped view share one builder so they can
never drift.

Callers hand in a filter and get rows back. Thumbnail-URL decoration stays in the
router because it knows the media route shape; everything else lives here.
"""

from __future__ import annotations

import math
import time
from collections import OrderedDict
from dataclasses import dataclass, replace

import sqlalchemy as sa
from sqlalchemy.sql.util import ClauseAdapter

from ...database.db import async_conn
from ...database import schema as t
from . import (
    search as image_search,
    shapes as image_shapes,
    visibility as image_visibility,
)
from ..tags import image_tags, index as tag_index, kinds as tag_kinds
from ..metadata import workflow_family
from ..characters.outfit_wear import WearRule, wear_condition
from ..tags.names import canonical_name


class FeedFilterError(ValueError):
    """Invalid feed-filter input. The router maps this to HTTP 422."""


# Columns the grid needs (kept minimal for payload size).
#
# The triage flags (rating / quarantined / has_ai_tags) are here because the
# grid draws them on every tile: the gallery is where images get scored,
# quarantined and tagged, so "what have I already done to this one" has to be
# visible without opening it. They are indexed scalars on `images`, a bool and
# a short string per row, so the payload cost is far below a second request.
FEED_COLUMNS = (
    t.images.c._id,
    t.images.c.path,
    t.images.c.width,
    t.images.c.height,
    t.images.c.thumb_key,
    t.images.c.blurhash,
    t.images.c.score,
    t.images.c.rating,
    t.images.c.quarantined,
    t.images.c.has_ai_tags,
    t.images.c.mtime,
)

# Names of the projected columns, so callers that build result dicts by hand
# stay in step with FEED_COLUMNS. `list_groups` used to enumerate its nine keys
# literally, which meant a column added here reached the flat feed and silently
# skipped the grouped view; the grid then drew tiles with no rating, no
# quarantine badge and no untagged marker in one of the two gallery views.
FEED_KEYS = tuple(c.name for c in FEED_COLUMNS)


# Feed orders. `mtime` is the file's modification time, the best available
# proxy for when an image was generated (a copy or move can reset it). Every
# order ends in `_id` so it is total and cursor paging stable, and runs one
# direction throughout so a single row-value comparison pages it. The
# coalesces keep rows without an mtime (or score) pageable. The expressions
# live in schema.py beside the indexes they must match character for character.
SORT_KEY = t.SORT_RECENT
SCORE_KEY = t.SORT_SCORE
SHUFFLE_KEY = t.SORT_SHUFFLE

# name -> (sort keys before _id, descending?). "top" is best scored first,
# newest first among equals (so unscored images read as the newest feed).
SORTS: dict[str, tuple[tuple, bool]] = {
    "newest": ((SORT_KEY,), True),
    "oldest": ((SORT_KEY,), False),
    "top": ((SCORE_KEY, SORT_KEY), True),
    # Each image's random key (services/images/shuffle.py): a fixed random
    # order until the next reshuffle.
    "shuffle": ((SHUFFLE_KEY,), False),
}


def _directed(cols, sort: str) -> list:
    """``cols`` (the sort keys then ``_id``) in ``sort``'s direction."""
    desc = SORTS[sort][1]
    return [c.desc() if desc else c.asc() for c in cols]


def encode_cursor(row, sort: str = "newest") -> str:
    """The cursor after ``row``: its sort-key values and id joined by ``|``,
    ``"<mtime>|<_id>"`` or ``"<score>|<mtime>|<_id>"`` for "top". Built by the
    server from the values it sorted on (``sort_0``, ``sort_1`` columns), never
    by the client from cached items, which local edits (a new score) can
    change. ``repr`` round-trips floats exactly."""
    n = len(SORTS[sort][0])
    values = [float(row[f"sort_{i}"]) for i in range(n)]
    return "|".join([*(repr(v) for v in values), row["_id"]])


def parse_cursor(cursor: str, sort: str = "newest") -> tuple[list[float], str]:
    """Split a cursor from :func:`encode_cursor` into its sort-key values and
    id. The id comes last and may itself contain ``|``. FeedFilterError when
    malformed, including non-finite values (``nan`` binds as NULL and would
    silently end the feed)."""
    n = len(SORTS[sort][0])
    parts = cursor.split("|", n)
    try:
        if len(parts) != n + 1 or not parts[-1]:
            raise ValueError
        values = [float(p) for p in parts[:n]]
        if not all(math.isfinite(v) for v in values):
            raise ValueError
        return values, parts[-1]
    except ValueError:
        raise FeedFilterError("malformed cursor") from None


@dataclass(frozen=True)
class FeedFilter:
    """A validated Image filter. Constructing one validates every axis; invalid
    input raises :class:`FeedFilterError` so the same rules guard the feed, the
    grouped view, and any future caller."""

    tags: list[str] | None = None
    logic: str = "and"
    library_id: str | None = None
    no_tags: int | None = None
    no_ai_tags: int | None = None
    ai_tagged: int | None = None
    quarantined: int | None = None
    needs_mapping: int | None = None
    pterms: list[str] | None = None
    plogic: str = "and"
    model: list[str] | None = None
    lora: list[str] | None = None
    embedding: list[str] | None = None
    # Size presets (`image_shapes`), any of them.
    shape: list[str] | None = None
    min_w: int | None = None
    max_w: int | None = None
    min_h: int | None = None
    max_h: int | None = None
    group_id: str | None = None
    # One Generation batch's images (one press of Queue), by its id.
    gen_batch: int | None = None
    workflow_id: str | None = None
    workflow_sig: str | None = None
    # Outfits the image wears (saved ids, or `default:<character>`), each.
    outfit: list[str] | None = None
    # Scored at least this (0..5), or (`unscored=1`) not scored at all.
    min_score: int | None = None
    unscored: int | None = None
    # Not opened in the image view for this many days (or never, since views
    # were recorded).
    unviewed_days: int | None = None
    # Made (file mtime, the feed's own order) at or after `made_from` and
    # before `made_to`, epoch seconds: a day of the Overview calendar.
    made_from: float | None = None
    made_to: float | None = None
    # File names (the path inside the library) holding each of these, as the
    # Ctrl/Cmd+K image search matches them (`search.name_matches`).
    name: list[str] | None = None
    # Characters, each: any of the character's names, from any source.
    character: list[str] | None = None
    # Tag patterns, each: any tag whose name matches (`*` any run of
    # characters; no `*` at all means "contains"), from any source.
    tag_match: list[str] | None = None
    # Text the positive prompt holds, each (`search.prompt_matches`).
    ptext: list[str] | None = None
    sort: str = "newest"
    # `unviewed_days`' cutoff (epoch seconds), fixed when the filter is made
    # so every query of one request agrees on it (not a user input).
    viewed_before: float | None = None
    # The family's signatures, resolved from `workflow_id` by `_resolved`
    # before the query is built (not a user input).
    family_sigs: tuple[str, ...] | None = None
    # Each outfit's `outfit_wear.WearRule`, resolved from `outfit` by `_resolved`;
    # None for an unknown outfit (matches nothing).
    outfit_rules: tuple[WearRule | None, ...] | None = None
    # The images of the filter's rarest tag group or prompt term, when that
    # is few enough to drive the query by id (`_drive_by_rarest`).
    driver_ids: tuple[str, ...] | None = None
    # `gen_batch`'s images, resolved by `_resolved` (a handful: they drive
    # the query too).
    gen_batch_ids: tuple[str, ...] | None = None
    # Each character's names and each tag pattern's matching names, resolved
    # by `_resolved`: one AND group of tag bases each (not a user input).
    base_groups: tuple[tuple[str, ...], ...] | None = None

    def __post_init__(self) -> None:
        if self.sort not in SORTS:
            raise FeedFilterError(f"sort must be one of {', '.join(SORTS)}")
        if self.logic not in ("and", "or"):
            raise FeedFilterError("logic must be 'and' or 'or'")
        if self.plogic not in ("and", "or"):
            raise FeedFilterError("plogic must be 'and' or 'or'")
        if self.ai_tagged == 1 and (self.no_ai_tags == 1 or self.no_tags == 1):
            raise FeedFilterError(
                "ai_tagged=1 cannot be combined with no_ai_tags or no_tags"
            )
        if self.min_score is not None and not 1 <= self.min_score <= 5:
            raise FeedFilterError("min_score must be 1 to 5")
        if self.unscored == 1 and self.min_score is not None:
            raise FeedFilterError("unscored=1 cannot be combined with min_score")
        if self.unviewed_days is not None and not 1 <= self.unviewed_days <= 3650:
            raise FeedFilterError("unviewed_days must be 1 to 3650")
        if self.unviewed_days is not None and self.viewed_before is None:
            cutoff = time.time() - self.unviewed_days * 86400
            object.__setattr__(self, "viewed_before", cutoff)
        if (
            self.made_from is not None
            and self.made_to is not None
            and self.made_to <= self.made_from
        ):
            raise FeedFilterError("made_to must be after made_from")
        if self.outfit and len(self.outfit) > 10:
            raise FeedFilterError("too many outfits (max 10)")
        for field, values in (
            ("name", self.name),
            ("character", self.character),
            ("tag_match", self.tag_match),
            ("ptext", self.ptext),
        ):
            if not values:
                continue
            if len(values) > 10:
                raise FeedFilterError(f"too many {field} terms (max 10)")
            for v in values:
                # A name normalizes as the image search does: `__` is empty.
                if field == "name":
                    empty = image_search.normalize(v)
                elif field == "ptext":
                    empty = image_search.prompt_needle(v)
                else:
                    empty = v.strip()
                if not isinstance(v, str) or not empty:
                    raise FeedFilterError(f"{field} terms must be non-empty")
                if len(v) > 200:
                    raise FeedFilterError(f"{field} term too long (max 200)")
        for pattern in self.tag_match or []:
            if len(pattern.replace("*", "").strip()) < 2:
                raise FeedFilterError("tag_match needs two or more letters")
        if self.tags:
            if len(self.tags) > 100:
                raise FeedFilterError("too many tags (max 100)")
            for tag in self.tags:
                if not isinstance(tag, str) or len(tag) == 0:
                    raise FeedFilterError("tags must be non-empty")
                if len(tag) > 128:
                    raise FeedFilterError("tag too long (max 128)")
            if self.no_tags == 1:
                raise FeedFilterError("no_tags=1 cannot be combined with tags filter")


def _tag_group_exists(ids: list[str]):
    """An EXISTS clause: the image carries at least one tag from ``ids``."""
    return sa.exists(
        sa.select(1).where(
            t.image_tags.c.image_id == t.images.c._id,
            t.image_tags.c.tag.in_(ids),
        )
    )


def _tag_groups(f: FeedFilter) -> list[list[str]]:
    """The filter's tag groups: AND across groups, OR within each one.
    `any:<base>` entries fan out to all sources; exact tags stay precise.
    Either spelling finds a tag (`blue eyes` = `blue_eyes`), so a typed tag
    or an old bookmarked URL still matches the canonical stored form."""
    if not f.tags:
        return []
    wanted = [image_tags.canonical_tag(tag) for tag in f.tags]
    return tag_kinds.tag_match_groups(wanted, f.logic)


def _base_groups(f: FeedFilter) -> tuple[tuple[str, ...], ...]:
    """The filter's characters and tag patterns, as tag bases: AND across
    groups, any source of any base within one."""
    if not f.character and not f.tag_match:
        return ()
    if f.base_groups is None:
        raise RuntimeError("character / tag_match filter used before _resolved()")
    return f.base_groups


def _base_group_exists(bases: tuple[str, ...]):
    """An EXISTS clause: the image carries a tag on one of ``bases``. An
    empty group (an unknown character, a pattern matching no tag) matches
    nothing."""
    if not bases:
        return sa.false()
    return sa.exists(
        sa.select(1).where(
            t.image_tags.c.image_id == t.images.c._id,
            t.image_tags.c.base.in_(bases),
        )
    )


def _pterms(f: FeedFilter) -> list[str]:
    """The filter's prompt terms, as ``image_gen_terms`` spells them."""
    return [canonical_name(p.lower()) for p in f.pterms or [] if p and p.strip()]


def _term_exists(cond):
    return sa.exists(
        sa.select(1).where(t.image_gen_terms.c.image_id == t.images.c._id, cond)
    )


def _search_conds(f: FeedFilter) -> list:
    """The search box's terms, one condition each: tags (one group for all
    of them under OR), characters and tag patterns, loras, embeddings,
    outfits, file names and prompt text. Every one must hold, or with ``logic="or"`` (the
    search's Match any) any one: the rest of the filter scopes them either
    way."""
    conds: list = [_tag_group_exists(group) for group in _tag_groups(f)]
    conds += [_base_group_exists(bases) for bases in _base_groups(f)]
    for name in dict.fromkeys(n for n in f.lora or [] if n):
        conds.append(
            sa.exists(
                sa.select(1).where(
                    t.image_loras.c.image_id == t.images.c._id,
                    t.image_loras.c.name == name,
                )
            )
        )
    # Either prompt side.
    for name in dict.fromkeys(n for n in f.embedding or [] if n):
        conds.append(
            sa.exists(
                sa.select(1).where(
                    t.image_embeddings.c.image_id == t.images.c._id,
                    t.image_embeddings.c.name == name,
                )
            )
        )
    conds += _outfit_conds(f)
    conds += [image_search.name_matches(needle) for needle in f.name or []]
    conds += [image_search.prompt_matches(text) for text in f.ptext or []]
    if f.logic == "or" and len(conds) > 1:
        return [sa.or_(*conds)]
    return conds


def _any_of_search(f: FeedFilter) -> bool:
    """Whether the search's terms are OR'd across more than one group (the
    search's Match any): then no one tag group bounds the result."""
    if f.logic != "or":
        return False
    groups = len(_tag_groups(f)) + len(_base_groups(f))
    groups += len(f.lora or []) + len(f.embedding or [])
    groups += len(f.outfit or []) + len(f.name or []) + len(f.ptext or [])
    return groups > 1


def _tag_conds(f: FeedFilter) -> list:
    """The tag-state flags, the library and quarantine."""
    conds: list = []
    if not f.tags and f.no_tags == 1:
        conds.append(t.images.c.has_tags.is_(False))
    if f.no_ai_tags == 1:
        conds.append(t.images.c.has_ai_tags.is_(False))
    if f.ai_tagged == 1:
        conds.append(t.images.c.has_ai_tags.is_(True))
    if f.library_id:
        conds.append(t.images.c.library_id == f.library_id)
    # Quarantined images leave the default feed (missing/NULL reads as not
    # quarantined so legacy rows still appear).
    conds.append(image_visibility.in_view(f.quarantined))
    return conds


def _gen_conds(f: FeedFilter) -> list:
    """What made the image: prompt terms and the model (loras and
    embeddings are search terms, :func:`_search_conds`)."""
    conds: list = []
    if f.needs_mapping == 1:
        conds.append(t.images.c.gen_workflow_sig.isnot(None))
        conds.append(t.images.c.gen_prompt.is_(None))
    terms = _pterms(f)
    if terms:
        if f.plogic == "or":
            conds.append(_term_exists(t.image_gen_terms.c.term.in_(terms)))
        else:
            # $all: the image must carry every term.
            for term in terms:
                conds.append(_term_exists(t.image_gen_terms.c.term == term))
    if f.model:
        models = [m for m in f.model if m]
        if models:
            conds.append(t.images.c.gen_model.in_(models))
    return conds


def _outfit_conds(f: FeedFilter) -> list:
    if not f.outfit:
        return []
    if f.outfit_rules is None:
        raise RuntimeError("outfit filter used before _resolved()")
    # An unknown outfit (None) matches nothing.
    return [wear_condition(r) if r else sa.false() for r in f.outfit_rules]


def _score_conds(f: FeedFilter) -> list:
    conds: list = []
    if f.min_score is not None:
        conds.append(t.images.c.score >= f.min_score)
    if f.unscored == 1:
        conds.append(SCORE_KEY == 0)
    if f.viewed_before is not None:
        seen = t.images.c.last_viewed_at
        conds.append(sa.or_(seen.is_(None), seen < f.viewed_before))
    return conds


def _made_conds(f: FeedFilter) -> list:
    # The sort expression itself, so a newest-first page walks the range on
    # ix_images_recent.
    conds: list = []
    if f.made_from is not None:
        conds.append(SORT_KEY >= f.made_from)
    if f.made_to is not None:
        conds.append(SORT_KEY < f.made_to)
    return conds


def _size_conds(f: FeedFilter) -> list:
    conds: list = []
    if f.shape:
        conds.append(image_shapes.where(f.shape))
    if f.min_w is not None:
        conds.append(t.images.c.width >= f.min_w)
    if f.max_w is not None:
        conds.append(t.images.c.width <= f.max_w)
    if f.min_h is not None:
        conds.append(t.images.c.height >= f.min_h)
    if f.max_h is not None:
        conds.append(t.images.c.height <= f.max_h)
    return conds


def _workflow_conds(f: FeedFilter) -> list:
    conds: list = []
    if f.workflow_id:
        if f.family_sigs is None:
            raise RuntimeError("workflow filter used before _resolved()")
        conds.append(t.images.c.gen_workflow_sig.in_(f.family_sigs))
    if f.workflow_sig:
        conds.append(t.images.c.gen_workflow_sig == f.workflow_sig)
    # Drill into one batch's members (used by the grouped view's expand).
    if f.group_id:
        conds.append(t.images.c.gen_group_id == f.group_id)
    if f.gen_batch is not None:
        if f.gen_batch_ids is None:
            raise RuntimeError("gen_batch filter used before _resolved()")
        conds.append(t.images.c._id.in_(f.gen_batch_ids))
    return conds


def _gen_batch_ids(batch_id: int) -> sa.Select:
    """The image ids a Generation batch's requests returned. What the batch
    page shows; the prompt group (``gen_group_id``) is wider: every run of the
    same prompt and workflow, whatever its checkpoint or Queue press. A test
    run is no batch here, as on the Generations page."""
    from ..generate.batches import NOT_TEST

    o, r, b = t.generation_outputs, t.generation_requests, t.generation_batches
    return (
        sa.select(o.c.image_id)
        .select_from(
            o.join(r, r.c._id == o.c.request_id).join(b, b.c._id == r.c.batch_id)
        )
        .where(r.c.batch_id == batch_id, NOT_TEST)
        .distinct()
    )


def feed_where(f: FeedFilter):
    """Build the SQL WHERE clause shared by the feed and the grouped view."""
    conds: list = []
    if f.driver_ids is not None:
        conds.append(t.images.c._id.in_(f.driver_ids))
    conds += _search_conds(f)
    conds += _tag_conds(f)
    conds += _gen_conds(f)
    conds += _size_conds(f)
    conds += _score_conds(f)
    conds += _made_conds(f)
    conds += _workflow_conds(f)
    return sa.and_(*conds) if conds else sa.true()


async def _resolved(conn, f: FeedFilter, *, all_rows: bool = False) -> FeedFilter:
    """``f`` with its workflow family expanded to signatures: one small lookup
    up front, so the page query filters on a plain indexed ``IN`` list."""
    if f.workflow_id and f.family_sigs is None:
        sigs = await workflow_family.family_sigs(conn, f.workflow_id)
        f = replace(f, family_sigs=sigs)
    if f.outfit and f.outfit_rules is None:
        from ..characters import outfits

        rules = [await outfits.wear_rule(o) for o in dict.fromkeys(f.outfit) if o]
        f = replace(f, outfit_rules=tuple(rules))
    if f.gen_batch is not None and f.gen_batch_ids is None:
        # A batch is a handful of images: they drive the query by id, like a
        # rare tag, instead of a walk of the whole sort index.
        ids = tuple((await conn.execute(_gen_batch_ids(f.gen_batch))).scalars())
        if f.driver_ids is not None:
            had = set(f.driver_ids)
            ids = tuple(i for i in ids if i in had)
        f = replace(f, gen_batch_ids=ids, driver_ids=ids)
    if (f.character or f.tag_match) and f.base_groups is None:
        f = replace(f, base_groups=await _resolve_base_groups(f))
    return await _drive_by_rarest(conn, f, all_rows=all_rows)


# The most tag names the filter's patterns and characters may stand for, all
# told: past it the IN lists stop being a cheap lookup, and the grouped view,
# which renders the WHERE twice, would near SQLite's bound-parameter limit
# (32766).
TAG_MATCH_CAP = 5000
# Patterns whose names are remembered, most recent last; an entry holds the
# tag generation it was read at, so any tag write makes it stale.
_TAG_MATCH_MEMO: OrderedDict[str, tuple[int, tuple[str, ...]]] = OrderedDict()
_TAG_MATCH_MEMO_SIZE = 64
_LIKE_ESC = "^"


def tag_match_like(pattern: str) -> str:
    """A LIKE pattern over ``image_tags.base`` for a search pattern: the
    canonical spelling (``sakura taisen`` is ``sakura_taisen``), ``*`` any run
    of characters, and no ``*`` at all meaning "contains". LIKE ignores ASCII
    case, as the tag names mostly are. Pure."""
    p = canonical_name(pattern.strip())
    if "*" not in p:
        p = f"*{p}*"
    out = []
    for ch in p:
        if ch == "*":
            out.append("%")
        elif ch in ("%", "_", _LIKE_ESC):
            out.append(_LIKE_ESC + ch)
        else:
            out.append(ch)
    return "".join(out)


async def _tag_match_bases(pattern: str) -> tuple[str, ...]:
    """Every tag name the library has that ``pattern`` matches (up to one past
    the cap). Remembered for the last few patterns until the next tag write,
    so paging a partial search reads the tag index once."""
    like = tag_match_like(pattern).lower()
    gen = tag_index.current_generation()
    hit = _TAG_MATCH_MEMO.get(like)
    if hit is not None and hit[0] == gen:
        _TAG_MATCH_MEMO.move_to_end(like)
        bases = hit[1]
    else:
        async with async_conn() as conn:
            rows = await conn.execute(
                sa.select(t.image_tags.c.base)
                .where(t.image_tags.c.base.like(like, escape=_LIKE_ESC))
                .distinct()
                .limit(TAG_MATCH_CAP + 1)
            )
            bases = tuple(rows.scalars())
        _TAG_MATCH_MEMO[like] = (gen, bases)
        _TAG_MATCH_MEMO.move_to_end(like)
        while len(_TAG_MATCH_MEMO) > _TAG_MATCH_MEMO_SIZE:
            _TAG_MATCH_MEMO.popitem(last=False)
    if len(bases) > TAG_MATCH_CAP:
        raise FeedFilterError(f"'{pattern}' matches too many tags; narrow it")
    return bases


async def _resolve_base_groups(f: FeedFilter) -> tuple[tuple[str, ...], ...]:
    """One group of tag bases per character (all its names, a bare alias
    included) and per tag pattern (every name it matches)."""
    from ..characters import pages as characters

    groups: list[tuple[str, ...]] = []
    # Character tags are lower case (the tagger's, and those made by hand), so
    # `Hu Tao` from a link finds `hu_tao`.
    for name in dict.fromkeys(canonical_name(c).lower() for c in f.character or []):
        _, names, _ = await characters.names_of(name)
        groups.append(tuple(dict.fromkeys(canonical_name(n) for n in names)))
    for pattern in dict.fromkeys(p.strip() for p in f.tag_match or []):
        groups.append(await _tag_match_bases(pattern))
    if sum(len(g) for g in groups) > TAG_MATCH_CAP:
        raise FeedFilterError("these searches match too many tags; narrow one")
    return tuple(groups)


# Below this many matches, fetching a tag's ids first beats walking `images`
# in sort order with an EXISTS probe per row. A page walk stops after `limit`
# matches, so it reads about limit * N / m rows (~3 us each) while the id list
# costs ~6.5 us per id: break-even m^2 ~ 100 * N, i.e. ~1700 at 30k (measured
# 350 at 3.9k, ~1300 at an earlier 30k run). The cap is a conservative
# 7 * sqrt(N), never under _RARE_FLOOR. A fixed 300 left a tag with 301
# matches on 30k walking every row: 82 ms against 18 ms for 299.
_RARE_FLOOR = 300
_RARE_PER_ROOT = 7
# The id list (`list_ids`) must read every match, so the walk always costs a
# full N probes (~3 us each, ~100 ms at 30k) and the list wins up to about
# 0.47 * N matches; a third of N stays clear of the crossover.
_RARE_IDS_SHARE = 3


def _rare_cap(n_images: int, *, all_rows: bool) -> int:
    """The match count up to which a tag group drives the query by id.
    ``all_rows``: the caller reads every match (`list_ids`), not one page."""
    if all_rows:
        return max(_RARE_FLOOR, n_images // _RARE_IDS_SHARE)
    return max(_RARE_FLOOR, round(_RARE_PER_ROOT * math.sqrt(n_images)))


async def _image_count_estimate(conn) -> int:
    """An O(1) stand-in for the row count (the top rowid; deletions leave gaps,
    which only makes the cap a little generous)."""
    top = await conn.execute(
        sa.select(sa.func.max(sa.literal_column("rowid"))).select_from(t.images)
    )
    return int(top.scalar() or 0)


async def _drive_by_rarest(
    conn, f: FeedFilter, *, all_rows: bool = False
) -> FeedFilter:
    """``f`` driven by the ids of its rarest tag group or prompt term, when
    that is rare. SQLite walks ``images`` in sort order and probes each row's
    EXISTS filters, so a tag on 30 of 30k images costs a full walk; an
    ``_id IN (...)`` list of those 30 is a handful of lookups. Every group is
    ANDed into the filter, so its images are a superset of the result and the
    other conditions still apply."""
    if f.driver_ids is not None:
        return f
    # The same groups feed_where ANDs in, so the driver never prunes a match.
    # Under Match any across groups (a tag OR a lora...), no one group
    # bounds the result, so none drives.
    groups: list = []
    if not _any_of_search(f):
        it = t.image_tags.c
        groups += [(t.image_tags, it.tag.in_(grp)) for grp in _tag_groups(f)]
        groups += [(t.image_tags, it.base.in_(b)) for b in _base_groups(f)]
    if f.plogic == "and":
        for term in _pterms(f):
            groups.append((t.image_gen_terms, t.image_gen_terms.c.term == term))
    if not groups:
        return f
    cap = _rare_cap(await _image_count_estimate(conn), all_rows=all_rows)
    best: list[str] | None = None
    for tbl, cond in groups:
        # Distinct ids, capped: one query both sizes the group and, when it
        # is rare, is the id list itself.
        ids = list(
            (
                await conn.execute(
                    sa.select(tbl.c.image_id).where(cond).distinct().limit(cap + 1)
                )
            ).scalars()
        )
        if len(ids) <= cap and (best is None or len(ids) < len(best)):
            best = ids
            if len(ids) <= 1:
                break  # can't get rarer; skip probing the other groups
    if best is None:
        return f
    return replace(f, driver_ids=tuple(best))


# The most "Select all" picks at once (and so the most a bulk edit takes);
# more is a sign of a mistake.
SELECT_ALL_CAP = 20_000


async def list_ids(f: FeedFilter, *, limit: int) -> list[str]:
    """Every image ``f`` matches (up to ``limit``), in feed order."""
    async with async_conn() as conn:
        f = await _resolved(conn, f, all_rows=True)
        keys, _ = SORTS[f.sort]
        stmt = (
            sa.select(t.images.c._id)
            .where(feed_where(f))
            .order_by(*_directed([*keys, t.images.c._id], f.sort))
            .limit(limit)
        )
        return list((await conn.execute(stmt)).scalars())


# The most random picks one call returns.
RANDOM_RUN_CAP = 200


async def random_run(f: FeedFilter, *, limit: int, start: float) -> list[dict]:
    """Up to ``limit`` random images ``f`` matches ("I'm feeling lucky"): the
    shuffle order's run from ``start`` (a point in [0, 1)), wrapping round to
    the lowest keys once it runs out. The keys are random, so any run is a
    random sample; a new ``start`` makes another. Feed rows, whatever
    ``f.sort`` says.

    Not exactly uniform: the first image is the one after a random point,
    so one after a wide gap between keys comes first more often, and the
    run after it is the same until a reshuffle. Close enough for "show me
    something", and one index seek however large the library."""
    async with async_conn() as conn:
        f = await _resolved(conn, replace(f, sort="shuffle"))
        order = (SHUFFLE_KEY, t.images.c._id)
        base = sa.select(*FEED_COLUMNS).where(feed_where(f)).order_by(*order)
        # In one read transaction: a reshuffle committing between the run
        # and its wrap could otherwise return an image twice.
        parts = [base.where(SHUFFLE_KEY >= start), base.where(SHUFFLE_KEY < start)]
        rows = await _page_rows(conn, parts, limit)
    return [{k: r[k] for k in FEED_KEYS} for r in rows]


def _paged(stmt, f: FeedFilter, *, cursor: str | None, limit: int, offset: int) -> list:
    """``stmt`` (rows of ``images``) as one page in ``f.sort`` order: the rows
    after ``cursor`` (or ``offset`` rows in, without one), ``limit`` of them.
    Returned as the statements to run in turn (:func:`_page_rows`), each
    continuing where the one before it ends."""
    keys, desc = SORTS[f.sort]
    order = _directed([*keys, t.images.c._id], f.sort)
    if not cursor:
        stmt = stmt.order_by(*order).limit(limit)
        return [stmt.offset(offset) if offset else stmt]
    values, image_id = parse_cursor(cursor, f.sort)
    lits = [sa.literal(v) for v in values]

    def beyond(a, b):
        return a < b if desc else a > b

    def after(ks, vs):
        row = sa.tuple_(*ks, t.images.c._id)
        # SQLite won't seek an index from a row-value comparison, so a deep
        # page walked every row above it. The redundant range on the leading
        # key (implied by the row compare) lets it seek straight there.
        lead = ks[0] <= vs[0] if desc else ks[0] >= vs[0]
        return sa.and_(beyond(row, sa.tuple_(*vs, sa.literal(image_id))), lead)

    if len(keys) == 1:
        return [stmt.where(after(keys, lits)).order_by(*order).limit(limit)]
    # A leading key shared by many rows ("top": every unscored image ties)
    # would still be walked from its start by that range. Split on it: the
    # rest of the cursor's own tie (an equality, so the index seeks on the
    # next key), then everything past the tie. The tie's part leaves the
    # leading key out of its order: SQLite won't see an expression it holds
    # equal as constant, and would sort the tie instead of walking the index.
    rest = _directed([*keys[1:], t.images.c._id], f.sort)
    return [
        stmt.where(keys[0] == lits[0], after(keys[1:], lits[1:]))
        .order_by(*rest)
        .limit(limit),
        stmt.where(beyond(keys[0], lits[0])).order_by(*order).limit(limit),
    ]


async def _page_rows(conn, parts: list, limit: int) -> list[dict]:
    """Run :func:`_paged`'s statements in turn until ``limit`` rows. More
    than one runs in a read transaction, so a write landing between them
    can't skip or repeat a row within the page (the driver begins none for
    a SELECT)."""
    rows: list[dict] = []
    split = len(parts) > 1
    if split:
        await conn.exec_driver_sql("BEGIN")
    try:
        for stmt in parts:
            if len(rows) >= limit:
                break
            res = await conn.execute(stmt.limit(limit - len(rows)))
            # Column names once per result, not once per row.
            cols = tuple(res.keys())
            rows += [dict(zip(cols, r)) for r in res.fetchall()]
    finally:
        if split:
            await conn.rollback()
    return rows


async def list_feed(
    f: FeedFilter, *, cursor: str | None, limit: int, offset: int
) -> tuple[list[dict], str | None]:
    """The cursor-paged feed in ``f.sort`` order (see :data:`SORTS`): rows
    after ``cursor``, plus the cursor for the page after these (None when the
    page is empty)."""
    async with async_conn() as conn:
        f = await _resolved(conn, f)
    keys = SORTS[f.sort][0]
    stmt = sa.select(
        *FEED_COLUMNS, *(k.label(f"sort_{i}") for i, k in enumerate(keys))
    ).where(feed_where(f))
    parts = _paged(stmt, f, cursor=cursor, limit=limit, offset=offset)
    async with async_conn() as conn:
        rows = await _page_rows(conn, parts, limit)
    # A short page is the last: no cursor (the client pages on it alone).
    next_cursor = encode_cursor(rows[-1], f.sort) if len(rows) >= limit else None
    return [{k: r[k] for k in FEED_KEYS} for r in rows], next_cursor


def _sort_row(f: FeedFilter, table) -> tuple[list, sa.ColumnElement]:
    """``table``'s (an alias of ``images``, or the table) sort keys under
    ``f.sort`` and the full order row (sort keys..., _id)."""
    adapt = ClauseAdapter(table).traverse
    keys = [adapt(k) for k in SORTS[f.sort][0]]
    return keys, sa.tuple_(*keys, table.c._id)


# Each sort's batch index (schema.py): the batch, then the sort's own keys.
_GROUP_INDEX = {
    "newest": "ix_images_group_recent",
    "oldest": "ix_images_group_recent",
    "top": "ix_images_group_top",
    "shuffle": "ix_images_group_shuffle",
}


def _group_head(f: FeedFilter):
    """The row is its batch's representative under ``f``: ungrouped, or no
    member of its batch that matches ``f`` sorts before it. Each probe seeks
    ``ix_images_group_*`` at the batch and the row's own sort key, so the walk
    decides a row from its earlier members only, never the whole set."""
    g = t.images.alias("g")
    desc = SORTS[f.sort][1]
    g_keys, g_row = _sort_row(f, g)
    keys, row = _sort_row(f, t.images)
    # The range on the leading key is implied by the row compare; it is what
    # lets SQLite seek the index (it won't from a row value).
    if desc:
        before = sa.and_(g_row > row, g_keys[0] >= keys[0])
    else:
        before = sa.and_(g_row < row, g_keys[0] <= keys[0])
    earlier = (
        sa.select(1)
        .select_from(g)
        .where(
            g.c.gen_group_id == t.images.c.gen_group_id,
            before,
            ClauseAdapter(g).traverse(feed_where(f)),
        )
        # Pinned: the filter's own indexed terms (a library, a rare tag's id
        # list) tie with it for the planner, and a probe on one of those
        # reads everything before the row instead of its batch.
        .with_hint(g, f"INDEXED BY {_GROUP_INDEX[f.sort]}", "sqlite")
    )
    return sa.or_(t.images.c.gen_group_id.is_(None), ~sa.exists(earlier))


async def list_groups(
    f: FeedFilter, *, cursor: str | None, limit: int, offset: int = 0
) -> tuple[list[dict], str | None]:
    """Batch-collapsed view: images sharing a ``gen_group_id`` fold into one
    entry (the member first in ``f.sort`` order is the representative, plus
    the count of members matching ``f``). Ungrouped images stand alone.
    Batches order by their representative and page like :func:`list_feed`:
    the page walks the feed's sort index keeping only each batch's first
    member (:func:`_group_head`), so a batch whose members span pages still
    shows once, and the cursor is the last representative's (see
    :func:`encode_cursor`)."""
    async with async_conn() as conn:
        f = await _resolved(conn, f)
    keys = SORTS[f.sort][0]
    where = feed_where(f)
    stmt = sa.select(
        *FEED_COLUMNS,
        t.images.c.gen_group_id.label("group_id"),
        *(k.label(f"sort_{i}") for i, k in enumerate(keys)),
    ).where(where, _group_head(f))
    parts = _paged(stmt, f, cursor=cursor, limit=limit, offset=offset)
    async with async_conn() as conn:
        rows = await _page_rows(conn, parts, limit)
        # This page's batches' counts: every member matching the filter,
        # whichever page it would sort onto.
        gids = list({r["group_id"] for r in rows} - {None})
        counts: dict[str, int] = {}
        if gids:
            counted = await conn.execute(
                sa.select(t.images.c.gen_group_id, sa.func.count())
                .where(t.images.c.gen_group_id.in_(gids), where)
                .group_by(t.images.c.gen_group_id)
                .with_hint(t.images, "INDEXED BY ix_images_group_recent", "sqlite")
            )
            counts = {gid: n for gid, n in counted}
    # A short page is the last: no cursor (the client pages on it alone).
    next_cursor = encode_cursor(rows[-1], f.sort) if len(rows) >= limit else None
    out = [
        {
            **{k: r[k] for k in FEED_KEYS},
            "group_id": r["group_id"],
            "group_count": counts.get(r["group_id"], 1),
        }
        for r in rows
    ]
    return out, next_cursor
