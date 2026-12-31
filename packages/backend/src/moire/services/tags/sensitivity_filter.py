"""The Global Sensitivity Filter: the highest level the app shows, or off.

One setting for the whole server (``app_settings`` row "sensitivity_filter"),
so every device and remote access gets it. Levels are the ones in
:mod:`services.tags.sensitivity` (0 general .. 3 explicit). The filter is a
maximum of general, sensitive or questionable; showing everything is "off".

While it is on, an image is shown only when its level is known and within
the maximum (:mod:`services.images.visibility`), and a tag name only when its
own level is (:func:`allowed`). The value is kept in memory, since every
visibility clause reads it; :func:`load_sync` at startup.
"""

from __future__ import annotations

import asyncio
import re
from typing import Any

from .. import app_settings
from . import index as tag_index, sensitivity as tag_sensitivity
from .names import canonical_name

_ROW = "sensitivity_filter"

# The maxima the filter can be set to; anything higher is off.
CHOICES = tag_sensitivity.LEVELS[:3]

_max: int | None = None
# Whether the viewer blurs prompt words above the maximum (on by default).
_blur = True
# Both settings share one row: a write reads the other's current value, so
# writes take turns, and the memory copy changes only once the row is saved.
_write_lock = asyncio.Lock()


def _parse(doc: dict[str, Any] | None) -> int | None:
    name = (doc or {}).get("max_level")
    return tag_sensitivity.LEVEL_OF[name] if name in CHOICES else None


def max_level() -> int | None:
    """The highest level shown, or None when the filter is off."""
    return _max


# While the filter is on, AI tagging can change whether an image shows: the
# tag views must not be served stale past such a write (tag_index.invalidate).
tag_index.refresh_allowed_when(lambda: _max is None)


def _parse_blur(doc: dict[str, Any] | None) -> bool:
    return (doc or {}).get("blur_prompts") is not False


def load_sync() -> None:
    global _max, _blur
    doc = app_settings.read_sync(_ROW)
    _max = _parse(doc)
    _blur = _parse_blur(doc)


def state() -> dict[str, Any]:
    return {"max_level": tag_sensitivity.level_name(_max), "blur_prompts": _blur}


async def set_blur_prompts(on: bool) -> dict[str, Any]:
    """Whether the viewer blurs prompt words above the maximum."""
    global _blur
    async with _write_lock:
        doc = {"max_level": tag_sensitivity.level_name(_max), "blur_prompts": bool(on)}
        await app_settings.write(_ROW, doc)
        _blur = doc["blur_prompts"]
    return state()


async def set_max_level(name: str | None) -> dict[str, Any]:
    """Set the maximum (a name from :data:`CHOICES`), or turn the filter off
    (None, or "explicit": everything shows)."""
    global _max
    if name is not None and name not in tag_sensitivity.LEVEL_OF:
        raise ValueError(f"unknown level {name!r}")
    async with _write_lock:
        doc = {"max_level": name if name in CHOICES else None, "blur_prompts": _blur}
        await app_settings.write(_ROW, doc)
        _max = _parse(doc)
    # Every cached tag list and count was built for the old maximum.
    tag_index.invalidate()
    return state()


def allowed(tag: str) -> bool:
    """Whether a tag name may be shown: always while the filter is off, else
    when the tag's own level is within the maximum."""
    return _max is None or tag_sensitivity.level_of(tag) <= _max


def blurred(tag: str) -> bool:
    """Whether a prompt's ``tag`` (its base name) is shown blurred: the
    filter hides it and blurring is on."""
    return _blur and not allowed(tag)


def text_allowed(text: str | None) -> bool:
    """Whether free text (an LLM's title or note, a trial's change) names no
    tag the filter hides: every run of one to three words is read as a tag
    name, with the qualifier after it too (``mist (series)``). Always while
    the filter is off."""
    if _max is None or not text:
        return True
    text = text.lower()
    words = _words(text)
    return all(
        allowed("_".join(words[i : i + n]))
        for n in (1, 2, 3)
        for i in range(len(words) - n + 1)
    ) and all(
        allowed("_".join(head[-n:]) + f"_({'_'.join(m[1].split())})")
        for m in _QUALIFIER.finditer(text)
        for head in [_words(text[max(0, m.start() - 100) : m.start()])]
        for n in range(1, min(len(head), 4) + 1)
    )


#: A tag's qualifier, escaped or not.
_QUALIFIER = re.compile(r"\\?\(([^()\\:]{1,80})\\?\)")


def _words(text: str) -> list[str]:
    """The words of ``text``, without the marks a change puts at their ends
    (``-fog``)."""
    return [w for x in re.findall(r"[\w'-]+", text) if (w := x.strip("-'_"))]


def allowed_keys(by_tag: dict[str, Any]) -> dict[str, Any]:
    """``by_tag`` without the tags the filter hides (as is while it is off)."""
    if _max is None:
        return by_tag
    return {tag: v for tag, v in by_tag.items() if allowed(tag)}


def hidden_prompt_spans(text: str | None, source: str | None) -> list[list[int]]:
    """Where ``text`` holds a tag the filter hides: ``[start, end]`` ranges
    in UTF-16 code units (a JavaScript string's indices), in order; none
    while the filter is off. Read the way prompt tags are, as ``source``
    (``gen.source``) escapes them, by base name, so the viewer blurs exactly
    what this parse found rather than re-reading the text itself. None
    either while blurring is turned off."""
    if _max is None or not _blur or not text:
        return []
    from ..metadata.prompt_parse import parse_prompt

    out: list[list[int]] = []
    for piece in parse_prompt(text, source):
        if piece.kind != "tag":
            continue
        name = canonical_name(piece.text)
        if not name or allowed(name):
            continue
        a, b = piece.span
        if b > a:
            out.append([_utf16_len(text[:a]), _utf16_len(text[:b])])
    return out


def _utf16_len(s: str) -> int:
    return len(s.encode("utf-16-le")) // 2


def reset_for_tests() -> None:
    global _max, _blur
    _max = None
    _blur = True
