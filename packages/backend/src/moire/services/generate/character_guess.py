"""Who a prompt is of, for the composer to offer as its Character: those it
names, else the one whose identity tags it has.

A look is a guess, so it is offered and never taken unasked. It is one only
when the prompt has several of the character's identity tags, counted by how
few characters share each (``short_hair`` says little, ``symbol-shaped_pupils``
a lot), says no other hair or eye colour, and fits nobody else nearly as well.
On a real library of 150 characters that was right for 95% of the guesses on
prompts that named someone (their name left out).
"""

from __future__ import annotations

import math
import re
from collections import Counter
from collections.abc import Collection
from typing import Any

from ..characters import pages as characters
from ..characters.look import GENDERS, slot_of
from ..metadata.prompt_parse import parse_prompt
from ..tags import categories as tag_categories
from ..tags.names import canonical_name
from . import recipes, remix

#: Of a character's identity tags, how many the prompt must have.
MIN_TAGS = 3
#: ... and the share of their weight.
MIN_SHARE = 0.6
#: The weight they must add up to, in tags only one character has.
MIN_WEIGHT = 1.2
#: How far ahead of the next best the guess must be.
LEAD = 1.5
#: Count tags of two or more people: the look may be a mix of theirs.
_SEVERAL = frozenset(tag for tags in GENDERS.values() for tag in tags[1:])


def _colours(tags: set[str]) -> dict[str, set[str]]:
    out: dict[str, set[str]] = {}
    for tag in tags:
        if (slot := slot_of(tag)) in ("hair", "eyes"):
            out.setdefault(slot, set()).add(tag)
    return out


def by_look(
    prompt: set[str], looks: dict[str, list[str]]
) -> tuple[str, list[str]] | None:
    """The character ``prompt`` (its tags) describes and the identity tags
    that say so, or None. ``looks``: each character's identity tags. Pure."""
    if len(prompt) < MIN_TAGS or prompt & _SEVERAL:
        return None
    own = {key: {x.lower() for x in tags} for key, tags in looks.items() if tags}
    shared = Counter(x for tags in own.values() for x in tags)
    weight = {x: math.log((len(own) + 1) / n) for x, n in shared.items()}
    least = MIN_WEIGHT * math.log(len(own) + 1)
    said = _colours(prompt)
    found: list[tuple[float, str]] = []
    for key, tags in own.items():
        hit = tags & prompt
        if len(hit) < MIN_TAGS:
            continue
        theirs = _colours(tags)
        if any(slot in theirs and not theirs[slot] & said[slot] for slot in said):
            continue
        got, whole = sum(weight[x] for x in hit), sum(weight[x] for x in tags)
        if got >= least and got >= MIN_SHARE * whole:
            found.append((got * got / whole, key))
    found.sort(key=lambda f: (-f[0], f[1]))
    if not found or (len(found) > 1 and found[0][0] < LEAD * found[1][0]):
        return None
    key = found[0][1]
    return key, [x for x in looks[key] if x.lower() in prompt]


def mentioned(
    text: str, tags: set[str], vocab: tag_categories.Vocab, have: Collection[str]
) -> dict[str, str]:
    """The library's characters (``have``) the prompt may name, by full name
    with the name as written: one word that is a tag of its own (``hestia``),
    or a longer name anywhere, a sentence included. Pure."""
    out: dict[str, str] = {}
    lowered = text.lower()
    for bare, c in vocab.candidates.items():
        if c.full not in have:
            continue
        parts = bare.split("_")
        if len(parts) == 1:
            if bare in tags:
                out[c.full] = bare
        elif parts[0] in lowered:
            name = r"[\s_-]*".join(map(re.escape, parts))
            if re.search(rf"(?<!\w){name}(?!\w)", lowered):
                out[c.full] = bare
    return out


async def guess(prompt: str, picked: list[str]) -> list[dict[str, Any]]:
    """The characters to offer beside those ``picked``: ``tag``, ``by``
    ("name" or "look") and the ``words`` their block says instead of the
    prompt. By look only while nobody is picked or named."""
    out = [
        {"tag": r["tag"], "by": "name", "words": sorted(words)}
        for r, words in await remix.named_characters(prompt)
    ]
    tags = {
        canonical_name(p.text).lower()
        for p in parse_prompt(prompt, "comfyui")
        if p.kind == "tag"
    }
    _, key_of, _ = await characters.grouped()
    vocab = await tag_categories.load()
    for full, bare in mentioned(prompt, tags, vocab, key_of).items():
        key = key_of[full]
        if all(key != had["tag"] for had in out):
            out.append({"tag": key, "by": "name", "words": [full, bare]})
    if out or picked:
        return [g for g in out if g["tag"] not in picked]
    if len(tags) < MIN_TAGS:
        return []
    found = by_look(tags, await recipes.all_looks())
    return [{"tag": found[0], "by": "look", "words": found[1]}] if found else []
