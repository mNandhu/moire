"""The words of a message, an entry or a tag, as they are compared: what they
name, whether they speak against it, and the clauses they come in.
"""

from __future__ import annotations

import re
from typing import Any


def flat(text: str) -> str:
    """``text`` on one line, for the block's layout."""
    return re.sub(r"\s+", " ", text).strip()


STOP = frozenset(
    "a an the of in on at to for with and or but by from as is are be was were it its "
    "it's this that these those them they their there here her his him she he i me my "
    "we our you your some any more most less very too so just really quite bit little "
    "lot lots kind sort feel feels feeling look looks looking like keep lose make made "
    "want wants don't dont do does not no never without please".split()
)
#: Words that, in the clause naming a thing, ask for it to go.
AGAINST = frozenset(
    "no not never without lose losing lost remove removing drop dropping avoid avoiding "
    "less fewer don't dont stop ditch cut rid minus exclude skip nothing nor".split()
)
#: Words that make a statement one against what it names ("too glossy",
#: "doesn't feel like an ad"): what an avoid entry's words carry.
_NEGATIVE = AGAINST | frozenset(
    "too doesn't isn't aren't won't hate dislike away instead overdone".split()
)
#: And those that allow a kept thing to change.
TOUCH = AGAINST | frozenset("replace swap change switch instead different".split())


def tokens(text: str) -> list[str]:
    return re.findall(r"[^\W_]+(?:'[^\W_]+)?", text.lower().replace("’", "'"))


def _stem(word: str) -> str:
    """A rough singular, without -ing: ``lights``, ``lighting`` → ``light``."""
    w = word.removesuffix("'s")
    if len(w) > 5 and w.endswith("ing"):
        w = w[:-3]
    if len(w) > 4 and w.endswith("ies"):
        return w[:-3] + "y"
    if len(w) > 4 and w.endswith(("ches", "shes", "sses", "xes")):
        return w[:-2]
    if len(w) > 3 and w.endswith("s") and not w.endswith(("ss", "us", "is")):
        return w[:-1]
    return w


def content(text: str) -> list[str]:
    """The words of ``text`` that name something, stemmed, in order."""
    return [_stem(w) for w in tokens(text) if w not in STOP and not w.isdigit()]


def tag_words(tag: str) -> set[str]:
    """A tag's words (``transparent_umbrella`` → transparent, umbrella)."""
    return set(content(re.sub(r"[_()]+", " ", tag)))


def support(text: str, said: str) -> float:
    """How much of ``text`` the words ``said`` name: the share of its words
    found there."""
    words = content(text)
    if not words:
        return 0.0
    there = set(content(said))
    return sum(w in there for w in words) / len(words)


def clauses(message: str) -> list[str]:
    """``message`` in clauses: sentences, cut again at commas and ``but``."""
    parts = re.split(
        r"[.;:!?,\n]+|\s+(?:but|though|although|even though|while)\s+", message
    )
    return [flat(p) for p in parts if p and p.strip()]


def plain(text: str) -> str:
    """``text`` for a quote match: lowercase words, quotes and punctuation
    gone, spaces collapsed."""
    return " ".join(tokens(text))


def quotes(said: Any, message: str) -> bool:
    """Whether ``said`` is the user's own words: all of it
    found in ``message``, three letters or more."""
    if not isinstance(said, str):
        return False
    words = plain(said)
    return len(words.split()) >= 3 and f" {words} " in f" {plain(message)} "


def against(text: str) -> bool:
    """Whether ``text`` speaks against what it names ("too glossy")."""
    return bool(_NEGATIVE & set(tokens(text)))


def _root(word: str) -> str:
    """``word`` without its ending, for what its other forms start with:
    standing and stands, rainy and raining. Not a word itself (:func:`_stem`
    gives one, to compare as a whole)."""
    stem = re.sub(r"(?:ing|ed|es|s|y|e)$", "", word)
    if len(stem) > 3 and stem[-1] == stem[-2] and stem[-1] not in "ls":
        stem = stem[:-1]
    return stem if len(stem) >= 3 else word


def named_in(text: str, tag: str) -> bool:
    """Whether ``text`` speaks of ``tag``, in any form and in compounds of it:
    nighttime and midnight of night, "a black and a white dress" of
    black_dress."""
    said = re.findall(r"[a-z0-9]+", text.lower())
    return all(
        any(
            w == part
            or (len(part) > 2 and w.startswith(_root(part)))
            or (len(part) > 4 and w.endswith(part))
            for w in said
        )
        for part in re.findall(r"[a-z0-9]+", tag.lower())
    )


def forms(text: str) -> set[str]:
    """Lowercase words with their singular too, so ``ribbons`` finds
    ``hair_ribbon``."""
    words = set(re.findall(r"[a-z0-9]+", text.lower()))
    for w in list(words):
        if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
            words.add(w[:-1])
            if w.endswith("es"):
                words.add(w[:-2])
    return words
