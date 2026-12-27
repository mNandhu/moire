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

import dataclasses
import re
from collections import Counter
from dataclasses import dataclass
from typing import Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from ..generate.image_batch import not_run_image
from ..generate.prompt_board import place
from ..images import visibility as image_visibility
from ..metadata.prompt_parse import parse_prompt
from ..tags import (
    canon,
    categories as tag_categories,
    danbooru,
    index as tag_index,
    sensitivity_filter,
)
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

    def section(self, tag: str) -> str:
        """The prompt part ``tag`` belongs to, as "Tags by part" places it."""
        return place(tag, self.danbooru, self.characters)["section"]

    def status(self, name: str) -> dict[str, Any]:
        """``{tag, status, from?}``; status is known, library, fixed or
        unknown."""
        tag = canonical_name(name)
        real = self.danbooru.resolve(tag)
        hit = self.danbooru.tags.get(real)
        if (
            real in self.tagger
            or real in self.characters
            or (hit and (hit[1] >= MIN_POSTS or hit[0] == 4))
        ):
            # An alias (tshirt) is read as its tag, and says so.
            if real != tag.lower():
                return {"tag": real, "status": "fixed", "from": tag}
            return {"tag": real, "status": "known"}
        # A plural Danbooru spelling beats a library-only one: ``indoor`` is a
        # prompt habit, ``indoors`` is what the checkpoint learned.
        plural = self.plural(tag)
        if plural:
            return {"tag": plural, "status": "fixed", "from": tag}
        if tag in self.library:
            return {"tag": tag, "status": "library"}
        s = self.resolver.suggest(tag)
        if s and s.to:
            return {"tag": ", ".join(s.to), "status": "fixed", "from": tag}
        return {"tag": tag, "status": "unknown"}

    def plural(self, tag: str) -> str | None:
        """The common general tag that is ``tag`` with its last word plural
        (``glove`` -> ``gloves``), when ``tag`` isn't a tag."""
        if tag in self.danbooru.tags or tag.endswith("s"):
            return None
        for end in ("s", "es"):
            hit = self.danbooru.tags.get(tag + end)
            if hit and hit[0] == 0 and hit[1] >= MIN_POSTS:
                return tag + end
        return None


def prompt_pieces(text: str) -> list[tuple[str, str, float]]:
    """``(name, kind, weight)`` for each piece of prompt text an LLM wrote,
    read the way Generate reads its own prompts (ComfyUI's escapes):
    ``(red_dress:1.2)`` is red_dress at 1.2 and ``hu_tao_\\(genshin_impact\\)``
    keeps its qualifier. Kind is ``tag`` or ``prose``; lora tokens and
    leaked settings are left out. Pure."""
    return [
        (
            canonical_name(p.text) if p.kind == "tag" else p.text,
            p.kind,
            p.weight("comfyui"),
        )
        for p in parse_prompt(text, "comfyui")
        if p.kind in ("tag", "prose") and p.text
    ]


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


async def grounding() -> Grounding:
    """The tag lists a term is checked against, as a tag view: rebuilt behind
    tag writes and past the views' TTL while the last one is served. The
    boilerplate list is read fresh, so a settings change shows at once."""
    # The liked images and the library counts are read inside the
    # sensitivity filter, so a taste profile never carries what it hides.
    core = await tag_index.cached(
        "views", ("llm_grounding", sensitivity_filter.max_level()), _build
    )
    settings = await get_tag_settings()
    return dataclasses.replace(
        core, boilerplate=boilerplate_matcher(settings["boilerplate"])
    )


async def _build() -> Grounding:
    tags = await danbooru.load_present()
    vocab = await tag_categories.load()
    it, im = t.image_tags, t.images
    # A run repeats one prompt on purpose: none of the user's habits.
    habits = (image_visibility.visible(), not_run_image(im.c._id))
    base = (
        sa.select(it.c.base, sa.func.count())
        .select_from(it.join(im, im.c._id == it.c.image_id))
        .where(it.c.tag.like("prompt:%"), *habits)
        .group_by(it.c.base)
    )
    async with async_conn() as conn:
        library = Counter(dict((await conn.execute(base)).all()))
        liked = Counter(dict((await conn.execute(base.where(im.c.score >= 4))).all()))
        liked_n = (
            await conn.execute(
                sa.select(sa.func.count()).where(
                    im.c.score >= 4, im.c.has_prompt_tags, *habits
                )
            )
        ).scalar_one()
        all_n = (
            await conn.execute(
                sa.select(sa.func.count()).where(im.c.has_prompt_tags, *habits)
            )
        ).scalar_one()
    return Grounding(
        danbooru=tags,
        tagger=frozenset(vocab.general),
        characters=frozenset(vocab.names),
        library=library,
        liked=liked,
        liked_images=liked_n,
        all_images=all_n,
        boilerplate=boilerplate_matcher([]),
        resolver=canon.Resolver(tags),
    )
