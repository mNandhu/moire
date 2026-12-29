"""Character recipes: what the Generate composer's Character block writes.

A recipe is computed from the library, with the user's edits on top (the
``recipe_edits`` row; an edit wins, like the ``characters`` overrides):

- the character tag (the page key, the tagger's full name);
- identity tags: the character's signature (:func:`character_look.signature`)
  limited to body features (hair, eyes, ears, ...); attire belongs to the
  outfit, and scene, pose and expression tags to neither;
- the default outfit: the signature's attire tags (phase 4 shows it);
- a LoRA: one mostly used with this character, picked by the images where the
  character was prompted and the tagger confirmed it (else just prompted),
  scored images counting more, at its usual strength. A LoRA works on some base
  models only, so ``loras`` has a row for each: the user's pick for it (which
  may be none), else the best of the library's. Generate sends the one nearest
  its checkpoint's base model.

The pick is by stem (``image_loras.name``); the installed file it resolves to
comes from :mod:`services.generate.comfy_models`, so ComfyUI gets a name it has.
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Collection
from dataclasses import dataclass
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from ...database.db import async_conn, async_tx
from ...database import schema as t
from ..characters import attire, look as character_look, pages as characters
from . import comfy_models, model_profiles
from ..images import visibility as image_visibility
from ..tags import (
    categories as tag_categories,
    detail as tag_detail,
    index as tag_index,
    kinds as tag_kinds,
)
from ..metadata import base_models
from ..metadata.model_names import model_stem
from ..tags.names import unescape_parens
from ..tags.kinds import canonical_tag

# A LoRA counts as this character's when at least this share of the images it
# was used on are theirs: a style or detail LoRA used on everything never is.
OWN_SHARE = 0.5
# ... and on at least this many of their images (one image proves nothing).
MIN_IMAGES = 3
DEFAULT_STRENGTH = 1.0
IDENTITY_LIMIT = 12
OUTFIT_LIMIT = 12


@dataclass(frozen=True)
class LoraUse:
    """One LoRA over a character's images. ``confirmed`` / ``prompted`` are
    score-weighted image counts (an image counts 1 + its score)."""

    stem: str
    images: int  # this character's images that used it
    total: int  # every visible image that used it
    confirmed: float
    prompted: float
    strength: float | None


def _squash(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.lower())


def name_words(names: list[str]) -> list[str]:
    """The character's names as they'd appear in a LoRA file name, series
    dropped (``hu_tao_(genshin_impact)`` -> ``hutao``). Pure."""
    out = []
    for n in names:
        w = _squash(re.sub(r"_?\(.*\)$", "", n))
        if len(w) >= 3 and w not in out:
            out.append(w)
    return out


def lora_candidates(
    uses: list[LoraUse], names: list[str] = (), share: float = 0.0
) -> list[LoraUse]:
    """The LoRAs that are this character's, best first. One whose file name
    has the character's name always is; any other must be used mostly with
    them (``OWN_SHARE``) and well beyond how common they are in the library
    (``share``: a character on most images makes every LoRA look theirs).
    Named ones first, then confirmed weight, prompted weight, count. Pure."""
    words = name_words(list(names))

    def named(u: LoraUse) -> bool:
        return any(w in _squash(u.stem) for w in words)

    def own(u: LoraUse) -> bool:
        if u.total <= 0:
            return False
        here = u.images / u.total
        return u.images >= MIN_IMAGES and here >= OWN_SHARE and here >= 2 * share

    found = [u for u in uses if named(u) or own(u)]
    return sorted(
        found,
        key=lambda u: (not named(u), -u.confirmed, -u.prompted, -u.images, u.stem),
    )


def split_signature(sig: list[str]) -> tuple[list[str], list[str]]:
    """Signature tags as (identity, outfit): body features are identity,
    attire the outfit; scene, pose and expression tags are neither. Pure."""
    identity = [s for s in sig if attire.is_identity(s)][:IDENTITY_LIMIT]
    outfit = [s for s in sig if attire.is_attire(s)][:OUTFIT_LIMIT]
    return identity, outfit


def apply_edits(
    identity: list[str], edit: dict[str, Any] | None, added: list[str] = ()
) -> list[dict]:
    """Identity chips: the computed ones with their dropped flag, then the
    ones the user added. Pure."""
    dropped = set((edit or {}).get("dropped") or [])
    have = set(identity)
    return [
        *({"tag": s, "dropped": s in dropped, "added": False} for s in identity),
        *(
            {"tag": a, "dropped": False, "added": True}
            for a in dict.fromkeys(added)
            if a not in have
        ),
    ]


#: Among the user's picks: any base model without one of its own.
ANY = ""


@dataclass
class LoraRow:
    """A character's LoRA for some base models; none for them: ``stem``
    None. No ``bases``: for any not in another row."""

    bases: list[str]
    stem: str | None
    strength: float | None
    edited: bool


def lora_rows(
    picks: dict[str, dict[str, Any]],
    candidates: list[LoraUse],
    installed: Collection[str],
    bases: dict[str, list[str]],
) -> list[LoraRow]:
    """The user's picks, then what the library has for the base models they
    leave: those ComfyUI has, and its best even when gone from there, for a
    base model none of them is for. By base model, in the order those are listed. Pure."""
    usual = {c.stem: c.strength for c in candidates}

    def at(stem: str, strength: float | None) -> float:
        s = usual.get(stem) if strength is None else strength
        return round(DEFAULT_STRENGTH if s is None else s, 2)

    rows: list[LoraRow] = []
    for base, pick in picks.items():
        stem = pick["lora"] or None
        row = LoraRow(
            [base] if base else [],
            stem,
            at(stem, pick.get("strength")) if stem else None,
            True,
        )
        # One LoRA for two base models it says it is for is one row.
        own = bases.get(stem, []) if stem else []
        same = next(
            (
                r
                for r in rows
                if (r.stem, r.strength) == (row.stem, row.strength)
                and r.bases
                and {*r.bases, *row.bases} <= set(own)
            ),
            None,
        )
        if same and row.bases:
            same.bases += row.bases
        else:
            rows.append(row)
    found: list[LoraRow] = []
    # What ComfyUI has comes first; the most theirs, gone from it, only for
    # the base models none of those is for.
    have = [c for c in candidates if c.stem in installed]
    gone = [c for c in candidates[:1] if c.stem not in installed]
    for c in [*have, *gone] if ANY not in picks else []:
        own = bases.get(c.stem, [])
        left = [b for b in own if b not in picks]
        if own and not left:
            continue
        # One of an unknown base model is for those the user left; picked for
        # some, it is for those.
        if not own and any(p["lora"] == c.stem for p in picks.values()):
            continue
        if any(base_models.overlap(own, bases.get(r.stem, [])) for r in found):
            continue
        found.append(LoraRow(left, c.stem, at(c.stem, None), False))
    order = {b: i for i, b in enumerate(base_models.KNOWN)}
    last = len(order)
    return sorted(
        rows + found,
        key=lambda r: min((order.get(b, last) for b in r.bases), default=last + 1),
    )


def first_lora(rows: list[LoraRow], candidates: list[LoraUse]) -> LoraRow | None:
    """The one to go by where no base model says which: the one for any, or
    none where that says none; else the user's before the library's, then the
    most theirs. Pure."""
    for r in rows:
        if not r.bases:
            return r if r.stem else None
    rank = {c.stem: i for i, c in enumerate(candidates)}
    return min(
        (r for r in rows if r.stem),
        key=lambda r: (not r.edited, rank.get(r.stem, len(rank))),
        default=None,
    )


def _own_lora(conn: sa.Connection, tag: str) -> str | None:
    """The LoRA ``tag`` goes by with none picked (:func:`lora_candidates`),
    from its images alone: near enough for :func:`move_old_loras`."""
    it, il = t.image_tags, t.image_loras
    ids = sa.select(it.c.image_id).where(it.c.base == tag)
    count = sa.select(il.c.name, sa.func.count()).group_by(il.c.name)
    here = dict(conn.execute(count.where(il.c.image_id.in_(ids))).all())
    total = dict(conn.execute(count.where(il.c.name.in_(here))).all())
    uses = [LoraUse(s, n, total[s], n, n, None) for s, n in here.items()]
    return next((u.stem for u in lora_candidates(uses, [tag])), None)


def move_old_loras(conn: sa.Connection) -> None:
    """The picks of a database from before they were kept by base model: one
    LoRA with a strength, or a strength alone for the one it goes by, and (in
    some) others beside it."""
    e = t.recipe_edits
    had = {r[1] for r in conn.execute(sa.text("PRAGMA table_info(recipe_edits)"))}
    if not {"lora", "strength"} <= had:
        return
    others_too = "other_loras" if "other_loras" in had else "NULL"
    old = sa.text(
        f"SELECT tag, lora, strength, {others_too} FROM recipe_edits"
        " WHERE (lora IS NOT NULL OR strength IS NOT NULL) AND loras IS NULL"
    )
    for tag, lora, strength, others in conn.execute(old).fetchall():
        if lora is None and (lora := _own_lora(conn, tag)) is None:
            continue
        picks: dict[str, dict[str, Any]] = {}
        both = {lora: strength, **(json.loads(others or "null") or {})}
        for stem, n in both.items():
            base = base_models.guess(stem) or ANY
            picks.setdefault(base, {"lora": stem, "strength": n})
        conn.execute(sa.update(e).where(e.c.tag == tag).values(loras=picks))


class RecipeError(ValueError):
    pass


async def _edit(key: str) -> dict[str, Any] | None:
    async with async_conn() as conn:
        row = (
            await conn.execute(
                sa.select(t.recipe_edits).where(t.recipe_edits.c.tag == key)
            )
        ).first()
    return dict(row._mapping) if row else None


async def _gender(key: str) -> str | None:
    async with async_conn() as conn:
        return (
            await conn.execute(
                sa.select(t.recipe_genders.c.gender).where(
                    t.recipe_genders.c.tag == key
                )
            )
        ).scalar()


async def _added(key: str) -> list[str]:
    async with async_conn() as conn:
        tags = (
            await conn.execute(
                sa.select(t.recipe_additions.c.tags).where(
                    t.recipe_additions.c.tag == key
                )
            )
        ).scalar()
    return [x for x in tags or [] if isinstance(x, str)]


async def _uses(names: list[str]) -> list[LoraUse]:
    it, il, im = t.image_tags, t.image_loras, t.images
    ids = tag_detail.image_ids(names)
    prompted = (
        sa.select(it.c.image_id)
        .where(it.c.base.in_(names), it.c.tag.like(f"{tag_kinds.PROMPT_PREFIX}%"))
        .distinct()
        .scalar_subquery()
    )
    confirmed = (
        sa.select(it.c.image_id)
        .where(
            it.c.base.in_(names),
            ~it.c.tag.like(f"{tag_kinds.PROMPT_PREFIX}%"),
            ~it.c.tag.like(f"{tag_kinds.MANUAL_PREFIX}%"),
        )
        .distinct()
        .scalar_subquery()
    )
    weight = 1 + sa.func.coalesce(im.c.score, 0)
    is_p = il.c.image_id.in_(prompted)
    is_c = sa.and_(is_p, il.c.image_id.in_(confirmed))
    async with async_conn() as conn:
        rows = (
            await conn.execute(
                sa.select(
                    il.c.name,
                    sa.func.count().label("images"),
                    sa.func.sum(sa.case((is_c, weight), else_=0)).label("confirmed"),
                    sa.func.sum(sa.case((is_p, weight), else_=0)).label("prompted"),
                    sa.func.avg(sa.case((is_c, il.c.strength))).label("s_conf"),
                    sa.func.avg(il.c.strength).label("s_all"),
                )
                .select_from(il.join(im, im.c._id == il.c.image_id))
                .where(il.c.image_id.in_(ids))
                .group_by(il.c.name)
            )
        ).fetchall()
        if not rows:
            return []
        totals = dict(
            (
                await conn.execute(
                    sa.select(il.c.name, sa.func.count())
                    .select_from(il.join(im, im.c._id == il.c.image_id))
                    .where(
                        il.c.name.in_([r.name for r in rows]),
                        image_visibility.visible(),
                    )
                    .group_by(il.c.name)
                )
            ).fetchall()
        )
    return [
        LoraUse(
            stem=r.name,
            images=r.images,
            total=totals.get(r.name, r.images),
            confirmed=float(r.confirmed or 0),
            prompted=float(r.prompted or 0),
            strength=r.s_conf if r.s_conf is not None else r.s_all,
        )
        for r in rows
    ]


async def character_key(tag: str) -> tuple[str, list[str], dict, list] | None:
    """``characters.named`` for a character: in the library, made by hand, or
    only on the tagger's list (no images yet, so a recipe of just its name);
    None when ``tag`` isn't one. A name copied out of a prompt, or
    queued before New character unescaped it, keeps ComfyUI's paren escapes
    (``yuzuriha_\\(jigokuraku\\)``), which no character's tag has."""
    key, names, key_of, rows = await characters.named(unescape_parens(tag))
    if key in key_of or await characters.is_made(key, rows):
        return key, names, key_of, rows
    vocab = await tag_categories.load()
    if key not in vocab.names:
        return None
    # The library may know them by their bare name alone.
    bare = (tag_categories.character_parts(key) or ("",))[0]
    known = vocab.candidates.get(bare)
    if bare in key_of and known is not None and known.full == key:
        return await characters.named(bare)
    return key, names, key_of, rows


async def character_keys(tags: list[str]) -> list[str]:
    """The page keys of those of ``tags`` that are characters here (any of
    their names, or made by hand; not one only the tagger lists), each once,
    in order, reading the library's characters once."""
    _, key_of, rows = await characters.grouped()
    keys = []
    for tag in map(unescape_parens, tags):
        key = key_of.get(tag, tag)
        if key in key_of or await characters.is_made(key, rows):
            keys.append(key)
    return list(dict.fromkeys(keys))


async def wardrobe(tag: str) -> dict | None:
    """Just the default outfit of ``tag``'s recipe (no LoRA or file work):
    ``tag`` (page key), ``names``, ``count`` and ``outfit``. Kept until the
    next tag write (every outfit call and image view asks); each call gets
    its own lists."""
    gen = tag_index.current_generation()  # before reading what it is made of
    vocab = await tag_categories.load()
    # Looked up each time (from cached views): a character made by hand
    # writes no tag, so "not a character" can't be kept until the next write.
    found = await character_key(tag)
    if found is None:
        return None
    key, names, key_of, rows = found

    async def build() -> tuple[tag_categories.Vocab, tuple]:
        look = await characters.look_of(gen, key, names, key_of, rows)
        return vocab, (key, tuple(names), look.images, tuple(_split(look)[1]))

    _, (key, names, count, outfit) = await tag_index.cached(
        "derived", f"wardrobe:{tag}", build, valid=lambda v: v[0] is vocab, gen=gen
    )
    return {"tag": key, "names": list(names), "count": count, "outfit": list(outfit)}


def _split(look: characters.Look) -> tuple[list[str], list[str]]:
    return split_signature([tag for tag, _ in look.signature])


async def looks_of(tags: list[str]) -> dict[str, list[str]]:
    """The identity tags of those of ``tags`` that are characters, as their
    recipe has them: the user's own additions in, what they dropped out.
    Empty for one with no look to speak of. The tags as given."""
    gen = tag_index.current_generation()
    out: dict[str, list[str]] = {}
    for tag in dict.fromkeys(tags):
        found = await character_key(tag)
        if found is None:
            continue
        key, names, key_of, rows = found
        look = await characters.look_of(gen, key, names, key_of, rows)
        chips = apply_edits(_split(look)[0], await _edit(key), await _added(key))
        out[tag] = [c["tag"] for c in chips if not c["dropped"]]
    return out


async def all_looks() -> dict[str, list[str]]:
    """:func:`looks_of` every character of the library's and those made by
    hand, by page key, reading what the user changed once. The first one
    after a tag write reads each character's images again."""
    gen = tag_index.current_generation()
    found, key_of, rows = await characters.grouped()
    made = await characters.made_tags(rows)
    e, a = t.recipe_edits, t.recipe_additions
    async with async_conn() as conn:
        dropped = dict((await conn.execute(sa.select(e.c.tag, e.c.dropped))).all())
        added = dict((await conn.execute(sa.select(a.c.tag, a.c.tags))).all())
    out: dict[str, list[str]] = {}
    for key, names in {**{m: [m] for m in made}, **found}.items():
        look = await characters.look_of(gen, key, names, key_of, rows)
        chips = apply_edits(
            _split(look)[0], {"dropped": dropped.get(key)}, added.get(key) or []
        )
        out[key] = [c["tag"] for c in chips if not c["dropped"]]
    return out


async def edits_of(tags: list[str]) -> list[Any]:
    """What the user changed in the recipes of those of ``tags`` that are
    characters: the same until they change one again."""
    out = []
    for tag in sorted(set(tags)):
        if found := await character_key(tag):
            edit = await _edit(found[0]) or {}
            out.append([tag, edit.get("dropped"), await _added(found[0])])
    return out


async def recipe(tag: str) -> dict | None:
    """The Character block for ``tag`` (any of the character's names), or
    ``None`` when it isn't a character in the library."""
    gen = tag_index.current_generation()
    found = await character_key(tag)
    if found is None:
        return None
    key, names, key_of, rows = found
    look = await characters.look_of(gen, key, names, key_of, rows)
    count, sig_images, read = look.images, look.counted, look.gender
    set_gender = await _gender(key)
    identity, outfit = _split(look)
    async with async_conn() as conn:
        total = await tag_detail.visible_count(conn)
    candidates = lora_candidates(
        await _uses(names), names, count / total if total else 0.0
    )
    edit = await _edit(key)
    chips = apply_edits(identity, edit, await _added(key))
    picks = (edit or {}).get("loras") or {}
    stems = [*(p["lora"] for p in picks.values() if p["lora"])]
    stems += [c.stem for c in candidates]
    files = await _files(stems)
    bases = await model_profiles.lora_bases(stems)
    have = {s for s in stems if files.get(s)}
    rows = lora_rows(picks, candidates, have, bases)
    used = {c.stem: c for c in candidates}

    def shown(r: LoraRow) -> dict[str, Any]:
        return {
            "stem": r.stem,
            "file": files.get(r.stem) if r.stem else None,
            "strength": r.strength,
            "images": used[r.stem].images if r.stem in used else 0,
            "bases": r.bases,
            "edited": r.edited,
        }

    first = first_lora(rows, candidates)
    return {
        "tag": key,
        "aliases": names[1:],
        "count": count,
        "identity": chips,
        # The images identity was read from: few means it's a guess.
        "identity_images": sig_images,
        # girl / boy / other: the user's, else from their images' count
        # tags (``gender_read``); None when unclear and not set.
        "gender": set_gender or read,
        "gender_read": read,
        "gender_set": set_gender is not None,
        "outfit": outfit,
        # Where no base model says which.
        "lora": shown(first) if first else None,
        # A row for each base model there is one, or a no, for.
        "loras": [shown(r) for r in rows],
        "candidates": [
            {
                "stem": c.stem,
                "file": files.get(c.stem),
                "images": c.images,
                "strength": None if c.strength is None else round(c.strength, 2),
                "bases": bases.get(c.stem, []),
            }
            for c in candidates
        ],
    }


async def _files(stems: list[str]) -> dict[str, str | None]:
    """Each stem's installed file (None: not installed, or two files share
    it and no pick was made)."""
    async with async_conn() as conn:
        rows = (
            await conn.execute(sa.select(t.lora_choices.c.stem, t.lora_choices.c.name))
        ).fetchall()
    loras = (await comfy_models.installed())["lora"]
    table = comfy_models.match_table(
        [(s, 0) for s in dict.fromkeys(stems)], loras, {r.stem: r.name for r in rows}
    )
    return {r["stem"]: r["name"] for r in table}


def clean(patch: dict) -> dict:
    """A recipe edit from the API. ``dropped`` a list of tags; ``added`` the
    identity tags the user added (replaces the list); ``loras`` the base
    models to change ("" = any without its own), each a ``lora`` (a stem or
    file name, "" = none) with its ``strength`` (null = the usual), or null
    (back to the computed pick); ``gender`` girl, boy or other, or null (back
    to the one their images say)."""
    out: dict[str, Any] = {}
    if "gender" in patch:
        g = patch["gender"]
        if g is not None and g not in character_look.GENDERS:
            raise RecipeError("gender must be girl, boy, other or null")
        out["gender"] = g
    if "dropped" in patch:
        d = patch["dropped"]
        if not isinstance(d, list) or not all(isinstance(x, str) for x in d):
            raise RecipeError("dropped must be a list of tags")
        out["dropped"] = sorted({x for x in d if x.strip()})
    if "added" in patch:
        a = patch["added"]
        if not isinstance(a, list) or not all(isinstance(x, str) for x in a):
            raise RecipeError("added must be a list of tags")
        out["added"] = list(dict.fromkeys(canonical_tag(x) for x in a if x.strip()))[
            :40
        ]
    if "loras" in patch:
        picks = patch["loras"]
        if not isinstance(picks, dict):
            raise RecipeError("loras must have a LoRA for each base model")
        out["loras"] = {}
        for name, pick in picks.items():
            base = base_models.clean_name(name) if name else ANY
            if base is None:
                raise RecipeError("a base model needs a name")
            out["loras"][base] = None if pick is None else _clean_pick(pick)
    return out


def _clean_pick(pick: Any) -> dict[str, Any]:
    lora = pick.get("lora") if isinstance(pick, dict) else None
    if not isinstance(lora, str):
        raise RecipeError('lora must be a name, or "" for none')
    s = pick.get("strength")
    if s is not None and (
        isinstance(s, bool) or not isinstance(s, (int, float)) or not -4 <= s <= 4
    ):
        raise RecipeError("strength must be a number from -4 to 4, or null")
    return {
        "lora": model_stem(lora) if lora.strip() else "",
        "strength": None if s is None else float(s),
    }


async def _placed(
    picks: dict[str, dict[str, Any] | None],
) -> dict[str, dict[str, Any] | None]:
    """A LoRA picked for any base model goes to those it is for, once that
    is known: elsewhere it would be sent where it doesn't work."""
    pick = picks.get(ANY)
    if not pick or not pick["lora"]:
        return picks
    own = (await model_profiles.lora_bases([pick["lora"]]))[pick["lora"]]
    if not own:
        return picks
    rest = {b: p for b, p in picks.items() if b != ANY}
    # What was there for any gives way to it.
    return {ANY: None, **{b: pick for b in own}, **rest}


async def update(tag: str, patch: dict) -> dict | None:
    found = await character_key(tag)
    if found is None:
        return None
    key = found[0]
    values = clean(patch)
    added = values.pop("added", None)
    has_gender = "gender" in values
    gender = values.pop("gender", None)
    now = time.time()
    asked = values.pop("loras", {})
    picks = await _placed(asked)
    async with async_tx() as conn:
        if has_gender:
            g = t.recipe_genders
            if gender is None:
                await conn.execute(sa.delete(g).where(g.c.tag == key))
            else:
                row = {"gender": gender, "updated_at": now}
                stmt = sqlite_insert(g).values(tag=key, **row)
                await conn.execute(
                    stmt.on_conflict_do_update(index_elements=["tag"], set_=row)
                )
        if picks:
            e = t.recipe_edits
            before = (
                await conn.execute(sa.select(e.c.loras).where(e.c.tag == key))
            ).scalar()
            kept = {**(before or {}), **picks}
            values["loras"] = {b: p for b, p in kept.items() if p} or sa.null()
        if values:
            values["updated_at"] = now
            stmt = sqlite_insert(t.recipe_edits).values(tag=key, **values)
            await conn.execute(
                stmt.on_conflict_do_update(index_elements=["tag"], set_=values)
            )
        if added is not None:
            row = {"tags": added, "updated_at": now}
            stmt = sqlite_insert(t.recipe_additions).values(tag=key, **row)
            await conn.execute(
                stmt.on_conflict_do_update(index_elements=["tag"], set_=row)
            )
    got = await recipe(key)
    # The pick took the place of the library's for any, which would be back.
    moved = asked.get(ANY) and not picks.get(ANY)
    if got and moved and any(r["stem"] and not r["bases"] for r in got["loras"]):
        return await update(key, {"loras": {ANY: {"lora": ""}}})
    return got
