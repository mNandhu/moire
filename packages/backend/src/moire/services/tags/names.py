"""Tag *names*: the one canonical spelling every tag kind is stored in.

Tags are stored Danbooru-style, with underscores between words
(``blue_eyes``, ``hu_tao_(genshin_impact)``), the WD tagger's own vocabulary.
``blue eyes`` and ``blue_eyes`` are the same tag, so every writer (the tagger,
prompt extraction, manual adds) and every reader that takes a tag from the
user (feed filter, prompt-term search, tag routes) passes names through
:func:`canonical_name` first. The UI shows underscores as spaces; that is a
display concern only (``features/tags/lib/tags.ts`` ``formatTag``).

Pure and dependency-free, so the pure prompt parser can share it with the
tag-state owner (:mod:`services.tags.image_tags`) without importing the database.
"""

from __future__ import annotations

import re

# WD tagger vocabulary entries whose underscore is part of the face, not a word
# separator. Displayed as-is (never as spaces); mirrored in `features/tags/lib/tags.ts`.
KAOMOJIS = frozenset(
    {
        "0_0",
        "(o)_(o)",
        "+_+",
        "+-",
        "._.",
        "<o>_<o>",
        "<|>_<|>",
        "=_=",
        ">_<",
        "3_3",
        "6_9",
        ">_o",
        "@_@",
        "^_^",
        "o_o",
        "u_u",
        "x_x",
        "|_|",
        "||_||",
    }
)

_WS = re.compile(r"\s+")


def canonical_name(name: str) -> str:
    """The stored spelling of a bare tag name: trimmed, each whitespace run one
    underscore. Idempotent. Case is kept (manual tags are the user's words).
    Lora tokens (``<lora:a b:0.8>``) are prompt syntax, not tag names, and pass
    through untouched."""
    s = name.strip()
    if s.startswith("<"):
        return s
    return _WS.sub("_", s)


def display_tag(name: str) -> str:
    """The display form of a tag name: underscores read as spaces, except in a
    kaomoji, whose underscore is part of the face. Backend twin of
    ``features/tags/lib/tags.ts`` ``formatTag``."""
    return name if name in KAOMOJIS else name.replace("_", " ")


_PAREN_ESCAPE = re.compile(r"\\([()])")
# What ends a weighted group's inside: ``:1.4`` in ``(x:1.4)``.
_GROUP_WEIGHT_END = re.compile(r":\s*-?[0-9]*\.?[0-9]+\s*$")


def _is_weighted(inside: str) -> bool:
    m = _GROUP_WEIGHT_END.search(inside)
    return bool(m and inside[: m.start()].strip())


def escape_parens(text: str) -> str:
    """``nahida_(genshin_impact)`` -> ``nahida_\\(genshin_impact\\)``: parens
    escaped so ComfyUI doesn't read a name's qualifier as emphasis. A weighted
    group (``(x:1.4)``, ``(a_(b):1.2)``) is prompt syntax, not part of a name:
    its own pair is kept and only the parens inside it are escaped. A paren
    already escaped is left as it is. Pure. Twin of
    ``features/tags/lib/tags.ts`` ``escapeParens``; both read
    ``tests/fixtures/mirrored/escape_parens.json``."""
    bare: list[int] = []
    keep: set[int] = set()
    opens: list[int] = []
    i = 0
    while i < len(text):
        ch = text[i]
        if ch == "\\":
            i += 2
            continue
        if ch in "()":
            bare.append(i)
            if ch == "(":
                opens.append(i)
            elif opens:
                start = opens.pop()
                if _is_weighted(text[start + 1 : i]):
                    keep.update((start, i))
        i += 1
    out = list(text)
    for j in bare:
        if j not in keep:
            out[j] = "\\" + text[j]
    return "".join(out)


def unescape_parens(name: str) -> str:
    """``yuzuriha_\\(jigokuraku\\)`` -> ``yuzuriha_(jigokuraku)``: a name
    copied out of a prompt keeps ComfyUI's paren escapes, which no stored tag
    has (the prompt parser drops them). Pure."""
    return _PAREN_ESCAPE.sub(r"\1", name)
