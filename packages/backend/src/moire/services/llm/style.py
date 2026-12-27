"""The user's own style, for a prompt written from a description: what the
library says they like, and settings and looks drawn at random for a request
that leaves them open.
"""

from __future__ import annotations

import math
import random
import re
from typing import Any

from ..characters import attire
from ..tags import sensitivity as tag_sensitivity, sensitivity_filter
from .vocab import Grounding


def taste(g: Grounding) -> dict[str, list[str]]:
    """What sets the user's liked images apart, by facet: how they are shot
    (framing, scene, light) is safe to apply to any request; who and what is
    in them (look, outfit, pose) only fills in what a request leaves open;
    adult tags only when the request is adult."""

    def cat(tag: str) -> int | None:
        hit = g.danbooru.tags.get(tag)
        return hit[0] if hit else None

    chars = [
        t for t, _ in g.liked.most_common(400) if t in g.characters or cat(t) == 4
    ][:12]
    artists = [
        t for t, _ in g.liked.most_common(800) if t.startswith("artist:") or cat(t) == 1
    ][:8]
    skip = set(chars) | set(artists)
    n_l, n_a = max(1, g.liked_images), max(1, g.all_images)
    lift = {
        t: (c / n_l) / ((g.library[t] + 1) / n_a)
        for t, c in g.liked.items()
        if c >= 4
        and t not in skip
        and not g.boilerplate(t)
        and ":" not in t
        and "(" not in t
    }
    # A tag every image carries (1girl, solo) says nothing about taste.
    ranked = sorted(
        (t for t in lift if lift[t] >= 1.2),
        key=lambda t: -math.log(g.liked[t]) * min(lift[t], 5),
    )
    out: dict[str, list[str]] = {
        "shot": [],
        "subject": [],
        "adult": [],
        "characters": chars,
        "artists": artists,
    }
    for t in ranked:
        if tag_sensitivity.level_of(t) >= 2:
            out["adult"].append(t)
        elif (facet := attire.facet_of(t)) in ("look", "outfit", "pose"):
            out["subject"].append(t)
        elif facet in ("framing", "scene") and tag_sensitivity.level_of(t) == 0:
            out["shot"].append(t)
    for k in out:
        out[k] = [t for t in out[k] if sensitivity_filter.allowed(t)][:30]
    return out


def profile_text(taste: dict[str, list[str]]) -> str:
    """Taste as a tie-breaker. Told to fill what a request leaves open, the
    model filled a vague one ("get creative") with the whole list."""
    return (
        "The user's taste, from images they rated 4-5 stars. It is a tie-breaker, not a source of content: "
        "decide the picture from the request first, then use AT MOST TWO of these where the picture already "
        'has a gap they fit. A vague request ("get creative", "something else") asks for a fresh idea, '
        "not for their usual tags.\n"
        f"- how they like images shot: {', '.join(taste['shot'][:15])}\n"
        f"- subjects they favour: {', '.join(taste['subject'][:15])}\n"
        + (
            f"- adult themes they like (ONLY when the request is sexual or suggestive; at most two): {', '.join(taste['adult'][:10])}\n"
            if taste["adult"]
            else ""
        )
        + f"- artist tags they use: {', '.join(taste['artists'])}\n"
        f"- characters they like (ONLY when the request names a character or asks for a favourite): {', '.join(taste['characters'])}"
    )


#: Common general tags by pool, built once per Danbooru list:
#: ``pool -> (the list, its tags)``.
_pools: dict[str, tuple[Any, list[str]]] = {}
#: Scene-facet tags that are no setting (a background style, an occasion).
_NOT_A_PLACE = re.compile(
    r"background|^dark$|^light$|milestone|celebration|anniversary|border|frame|^no_|theme$"
)
HAIR_COLOUR = re.compile(
    r"^(?:black|blonde|brown|blue|pink|white|grey|purple|red|green|orange|aqua"
    r"|silver|light_[a-z]+|dark_[a-z]+|multicolored|two-tone|gradient|streaked)_hair$"
)
_HAIRSTYLE = re.compile(
    r"ponytail|twintails|braid|hair_bun|double_bun|bob_cut|hime_cut|drill_hair"
    r"|side_up|half_updo|wavy_hair|curly_hair|messy_hair|short_hair|medium_hair"
)
_GARMENT = re.compile(
    r"(?:^|_)(?:dress|sundress|kimono|yukata|uniform|serafuku|sweater|hoodie|coat"
    r"|jacket|cardigan|overalls|blazer|robe|cloak|cape|apron|vest)$"
)


def _pool(g: Grounding, name: str, keep, min_posts: int) -> list[str]:
    """The general tags with ``min_posts`` posts that ``keep`` takes, from
    the Danbooru list in use: built again only when the list is reloaded."""
    hit = _pools.get(name)
    if hit is None or hit[0] is not g.danbooru:
        tags = [
            t
            for t, (category, count) in g.danbooru.tags.items()
            if category == 0 and count >= min_posts and keep(t)
        ]
        hit = _pools[name] = (g.danbooru, tags)
    return hit[1]


def _draw(pool: list[str], k: int) -> list[str]:
    """``k`` of ``pool`` at random, general ones inside the sensitivity
    filter only (a library's own levels change at run time: checked here)."""
    allowed = [
        t
        for t in pool
        if tag_sensitivity.level_of(t) == 0 and sensitivity_filter.allowed(t)
    ]
    return random.sample(allowed, min(k, len(allowed)))


def sparks(g: Grounding, k: int = 3) -> list[str]:
    """``k`` random common settings, for a fresh picture: without them every
    vague request ("get creative") came back as the model's one favourite."""
    place = _pool(
        g,
        "place",
        lambda t: attire.facet_of(t) == "scene" and not _NOT_A_PLACE.search(t),
        1500,
    )
    return _draw(place, k)


def look_sparks(g: Grounding) -> list[str]:
    """A random look for a fresh picture with no character: a hair colour,
    a hairstyle and an outfit. With settings alone, vague requests still
    drew the same hair every time."""
    out: list[str] = []
    for name, pattern, facet in (
        ("hair_colour", HAIR_COLOUR, "look"),
        ("hairstyle", _HAIRSTYLE, "look"),
        ("outfit", _GARMENT, "outfit"),
    ):
        pool = _pool(
            g,
            name,
            lambda t, p=pattern, f=facet: bool(p.search(t)) and attire.facet_of(t) == f,
            5000,
        )
        out.extend(_draw(pool, 1))
    return out


SPARKS = (
    "For a fresh idea, one of these settings may help; use one, or ignore them all if the "
    "request already says where: "
)
LOOK_SPARKS = (
    "For a fresh look, this random one may help; use any of it, or ignore it if the "
    "request already says how they look or names a character: "
)
