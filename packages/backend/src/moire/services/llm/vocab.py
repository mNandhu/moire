"""Which tag names an image model can act on.

LLMs invent plausible tags (``hair_shining_like_sun``) and abstract moods
(``melancholy``) that no checkpoint was trained on. A term is grounded when
the tagger's word list or Danbooru's list (with enough posts) has it: both
come from the Danbooru captions these checkpoints learned. A name only the
library's prompts use is weaker: those prompts were partly written by LLMs
too. Anything else goes through the suggested-merge resolver
(``tags/canon.py``: alias, respelling, colour, split, strip), and what that
can't place is marked unknown, never swapped for a lookalike.
"""

from __future__ import annotations

import re
import time
from collections import Counter
from dataclasses import dataclass
from typing import Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from ..images import visibility as image_visibility
from ..tags import canon, categories as tag_categories, danbooru, sensitivity_filter
from ..tags.names import canonical_name
from ..tags.settings import get_tag_settings

#: Danbooru tags rarer than this are likely unknown to a checkpoint.
MIN_POSTS = 200


@dataclass
class Grounding:
    danbooru: danbooru.TagList
    tagger: frozenset[str]
    characters: frozenset[str]
    library: Counter
    liked: Counter
    liked_images: int
    all_images: int
    boilerplate: Any
    resolver: canon.Resolver

    def status(self, name: str) -> dict[str, Any]:
        """``{tag, status, from?}``; status is known, library, fixed or
        unknown."""
        tag = canonical_name(name)
        real = self.danbooru.resolve(tag)
        if real in self.tagger or real in self.characters:
            return {"tag": real, "status": "known"}
        hit = self.danbooru.tags.get(real)
        if hit and (hit[1] >= MIN_POSTS or hit[0] == 4):
            return {"tag": real, "status": "known"}
        if tag in self.library:
            return {"tag": tag, "status": "library"}
        s = self.resolver.suggest(tag)
        if s and s.to:
            return {"tag": ", ".join(s.to), "status": "fixed", "from": tag}
        return {"tag": tag, "status": "unknown"}


def _norm(s: str) -> str:
    return re.sub(r"[\s_]+", " ", s.strip().lower())


def boilerplate_matcher(entries: list[str]):
    exact: set[str] = set()
    globs: list[re.Pattern] = []
    norm = _norm
    for e in entries:
        n = norm(e)
        if "*" in n:
            globs.append(
                re.compile("^" + ".*".join(map(re.escape, n.split("*"))) + "$")
            )
        elif n:
            exact.add(n)
    return lambda tag: norm(tag) in exact or any(g.match(norm(tag)) for g in globs)


_cache: tuple[float, Any, Grounding] | None = None


async def grounding() -> Grounding:
    global _cache
    # The liked images and the library counts are read inside the
    # sensitivity filter, so a taste profile never carries what it hides.
    level = sensitivity_filter.max_level()
    if _cache and _cache[1] == level and time.time() - _cache[0] < 600:
        return _cache[2]
    tags = await danbooru.load_present()
    vocab = await tag_categories.load()
    it, im = t.image_tags, t.images
    base = (
        sa.select(it.c.base, sa.func.count())
        .select_from(it.join(im, im.c._id == it.c.image_id))
        .where(it.c.tag.like("prompt:%"), image_visibility.visible())
        .group_by(it.c.base)
    )
    async with async_conn() as conn:
        library = Counter(dict((await conn.execute(base)).all()))
        liked = Counter(dict((await conn.execute(base.where(im.c.score >= 4))).all()))
        liked_n = (
            await conn.execute(
                sa.select(sa.func.count()).where(
                    im.c.score >= 4, im.c.has_prompt_tags, image_visibility.visible()
                )
            )
        ).scalar_one()
        all_n = (
            await conn.execute(
                sa.select(sa.func.count()).where(
                    im.c.has_prompt_tags, image_visibility.visible()
                )
            )
        ).scalar_one()
    settings = await get_tag_settings()
    g = Grounding(
        danbooru=tags,
        tagger=frozenset(vocab.general),
        characters=frozenset(vocab.names),
        library=library,
        liked=liked,
        liked_images=liked_n,
        all_images=all_n,
        boilerplate=boilerplate_matcher(settings["boilerplate"]),
        resolver=canon.Resolver(tags),
    )
    _cache = (time.time(), level, g)
    return g
