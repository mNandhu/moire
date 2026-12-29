"""Merge one character's page into another's (the Character page's Merge).

A merge is a fold, read where pages are grouped (:func:`pages.groups`): the
merged page's names count as the target's aliases, so every image under them
(AI, prompt and manual tags alike) shows on the target's page. No tag is
rewritten, so an unmerge brings the page back as it was. The merged page's
own settings (name, recipe, avatar) stay under its key unused meanwhile; its
own outfits move to the target, and back on an unmerge.
"""

from __future__ import annotations

import time

import sqlalchemy as sa

from ...database.db import async_conn, async_tx
from ...database import schema as t
from ..tags import categories as tag_categories, index as tag_index
from . import pages


class MergeError(ValueError):
    """An invalid merge (HTTP 422)."""


async def _plan(tag: str, into: str) -> dict:
    """What merging ``tag``'s page into ``into``'s would do, without doing it."""
    found, key_of, _ = await pages.grouped()
    key, into_key = key_of.get(tag), key_of.get(into)
    if key is None:
        raise MergeError(f"No image has {tag} as a character")
    if into_key is None:
        raise MergeError(f"No image has {into} as a character")
    if into_key == key:
        raise MergeError("A character can't be merged into itself")
    it = t.image_tags
    # Images under both pages show on the target's already.
    there = sa.select(it.c.image_id).where(it.c.base.in_(found[into_key]))
    async with async_conn() as conn:
        images = (
            await conn.execute(
                sa.select(sa.func.count(sa.distinct(it.c.image_id))).where(
                    it.c.base.in_(found[key]), it.c.image_id.not_in(there)
                )
            )
        ).scalar_one()
    return {"from": key, "into": into_key, "images": images}


async def preview(tag: str, into: str) -> dict:
    """``{from, into, images}``: the page keys, and how many images move."""
    return await _plan(tag, into)


async def merge(tag: str, into: str) -> dict:
    """Merge ``tag``'s page into ``into``'s; returns the preview's counts."""
    plan = await _plan(tag, into)
    await _fold(plan["from"], plan["into"])
    return plan


async def names_to_adopt(tag: str, others: list[str]) -> list[str]:
    """The pages to merge into the new character ``tag`` of those the user
    named beside it (:func:`adopt`): each a character of the library's, made
    by hand or on the tagger's list."""
    vocab = await tag_categories.load()
    _, key_of, rows = await pages.grouped()
    out: list[str] = []
    for other in others:
        key = key_of.get(other, other)
        if key == tag or key in out:
            continue
        known = key in key_of or key in vocab.names or await pages.is_made(key, rows)
        if not known:
            raise MergeError(f"{other} isn't a character")
        out.append(key)
    return out


async def adopt(tag: str, keys: list[str]) -> None:
    """Merge ``keys`` (from :func:`names_to_adopt`) into the character
    ``tag``, just made: also those neither has an image of yet, to hold once
    there are."""
    for key in keys:
        await _fold(key, tag)


async def _fold(old: str, new: str) -> None:
    o, f = t.outfits, t.character_folds
    async with async_tx() as conn:
        # Its outfits go along (not shared ones, which every character lists).
        own = sa.and_(o.c.character == old, o.c.shared.isnot(True))
        moved = list((await conn.execute(sa.select(o.c._id).where(own))).scalars())
        await conn.execute(sa.update(o).where(own).values(character=new))
        await conn.execute(sa.delete(f).where(f.c.from_tag == old))
        await conn.execute(
            sa.insert(f).values(
                from_tag=old, into_tag=new, outfit_ids=moved, created_at=time.time()
            )
        )
    tag_index.invalidate()


async def unmerge(tag: str) -> dict:
    """Undo merging ``tag``'s page: its names are its own page again, and the
    outfits the merge moved (still the target's) come back."""
    f, o = t.character_folds, t.outfits
    async with async_tx() as conn:
        row = (await conn.execute(sa.select(f).where(f.c.from_tag == tag))).first()
        if row is None:
            raise MergeError(f"{tag} isn't merged into another character")
        ids = list(row.outfit_ids or [])
        if ids:
            # A merge of the target since took them a step further along.
            ahead = dict(
                (await conn.execute(sa.select(f.c.from_tag, f.c.into_tag))).all()
            )
            chain, at = [row.into_tag], row.into_tag
            while (at := ahead.get(at)) is not None and at not in chain:
                chain.append(at)
            back = sa.and_(o.c._id.in_(ids), o.c.character.in_(chain))
            await conn.execute(sa.update(o).where(back).values(character=tag))
        await conn.execute(sa.delete(f).where(f.c.from_tag == tag))
    tag_index.invalidate()
    return {"tag": tag, "into": row.into_tag}


async def make_main(tag: str) -> dict:
    """Swap a merge round: ``tag``'s page, merged into another, becomes the
    page that one is merged into. Its outfits come back with the unmerge and
    the other's go over with the merge."""
    async with async_conn() as conn:
        f = t.character_folds
        into = (
            await conn.execute(sa.select(f.c.into_tag).where(f.c.from_tag == tag))
        ).scalar()
    if into is None:
        raise MergeError(f"{tag} isn't merged into another character")
    _, key_of, rows = await pages.grouped()
    if tag not in {r["tag"] for r in rows}:
        raise MergeError(f"No image has {tag} yet")
    await unmerge(tag)
    try:
        if into not in key_of or not any(r["tag"] == into for r in rows):
            # Made by hand, with no image of its own to move.
            await _fold(into, tag)
            return {"from": into, "into": tag, "images": 0}
        return await merge(into, tag)
    except Exception:
        await _fold(tag, into)  # as it was, not left half swapped
        raise
