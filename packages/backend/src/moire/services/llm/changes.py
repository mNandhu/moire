"""An edit's proposed changes, checked against the prompt and the tag lists: what
can be made, what stands in for a tag nobody knows, and the cast. No model call
here.
"""

from __future__ import annotations

import json
import re
from collections.abc import Sequence
from typing import Any

from ..characters import attire
from ..tags import sensitivity_filter
from ..tags.names import canonical_name
from . import client, weights, wording
from .open_suggestion import START_OVER
from .replies import mentions
from ..metadata.prompt_parse import prompt_pieces
from .vocab import Grounding, MIN_POSTS

#: Tags for how many people are in the image, filed with framing.
_COUNT = re.compile(r"(?:\d\+?|multiple_)(?:girl|boy|other)s?|solo")
_ONE = re.compile(r"1(?:girl|boy|other)")


def same_kind(before: str, after: str, tags: Sequence[str]) -> bool:
    """Whether ``after`` may replace ``before`` in a prompt of ``tags``: a
    count of people only by another, and the only person not by ``solo``; a
    framing tag only by another; otherwise unless both have a facet and they
    differ."""
    old, new = canonical_name(before), canonical_name(after)
    if _COUNT.fullmatch(old) or _COUNT.fullmatch(new):
        if not (_COUNT.fullmatch(old) and _COUNT.fullmatch(new)):
            return False
        others = {canonical_name(t) for t in tags} - {old, "solo"}
        return not (
            new == "solo"
            and _ONE.fullmatch(old)
            and not any(_COUNT.fullmatch(t) for t in others)
        )
    a, b = attire.facet_of(before), attire.facet_of(after)
    if a == "framing":
        return b == "framing"
    return a is None or b is None or a == b


def unknown_tags(changes: Any, g: Grounding) -> list[str]:
    """The tags in proposed changes the grounding can't place, in order."""
    out: list[str] = []
    for change in changes if isinstance(changes, list) else []:
        after = change.get("after") if isinstance(change, dict) else change
        if not isinstance(after, str):
            continue
        for name, kind, _ in prompt_pieces(after):
            if (
                kind == "tag"
                and name not in out
                and g.status(name)["status"] == "unknown"
            ):
                out.append(name)
    return out


def proposed_edits(out: dict[str, Any]) -> list:
    """Every tag change and negative tag one edit answer proposes."""
    changes, negative = out.get("changes"), out.get("negative_add")
    return [
        *(changes if isinstance(changes, list) else []),
        *(negative if isinstance(negative, list) else []),
    ]


def tag_options(g: Grounding, queries: list[str]) -> str:
    """Find usable alternatives, prioritizing shared words then post count."""
    words = wording.forms(" ".join(queries[:8]))
    if not words:
        return ""
    hits = []
    for tag, (category, count) in g.danbooru.tags.items():
        if category != 0 or (count < MIN_POSTS and tag not in g.tagger):
            continue
        overlap = words.intersection(re.split(r"[_-]", tag))
        if overlap and sensitivity_filter.allowed(tag) and not g.boilerplate(tag):
            hits.append((len(overlap), count, tag, overlap))
    hits.sort(key=lambda h: (-h[0], -h[1], h[2]))
    # Keep a common noun from crowding out less frequent modifiers.
    result = {}
    for word in sorted(words)[:16]:
        matching = [h for h in hits if word in h[3]]
        for _, count, tag, _ in matching[:8]:
            result[tag] = count
    return ", ".join(f"{tag} ({count})" for tag, count in result.items())


# Visual directions whose usual wording has little overlap with tag names.
_RECOVERY_TERMS = {
    "candid": ("walking", "mid_step", "looking_to_the_side", "looking_back"),
    "looking_away": ("looking_to_the_side", "looking_back", "looking_down"),
}


def recovery_options(g: Grounding, tag: str) -> list[str]:
    if "people" in wording.forms(tag):
        # A background or blur tag alone cannot carry the requested subject.
        candidates = ("people", "crowd")
    else:
        related = _RECOVERY_TERMS.get(tag, ())
        lexical = (item.split(" (", 1)[0] for item in tag_options(g, [tag]).split(", "))
        candidates = (*related, *lexical)
    return [
        name
        for name in dict.fromkeys(candidates)
        if name
        and g.status(name)["status"] == "known"
        and sensitivity_filter.allowed(name)
        and not g.boilerplate(name)
    ][:12]


def trace_line(lines: list[str], label: str, value: Any) -> None:
    """Bound the client-side diagnostic and never include messages or images."""
    if len(lines) >= 40:
        return
    raw = json.dumps(value, ensure_ascii=False) if not isinstance(value, str) else value
    lines.append(
        label
        + " · "
        + (raw[:500] if sensitivity_filter.text_allowed(raw) else "[hidden]")
    )


def pending_tags(asked: list, tags: list[str]) -> set[str]:
    """The tags an answer's changes add that the prompt doesn't have yet."""
    return {
        name
        for c in asked
        if isinstance(c, dict) and isinstance(c.get("after"), str)
        for name, kind, _ in prompt_pieces(c["after"])
        if kind == "tag" and name not in tags
    }


def rebase(out: dict[str, Any], earlier: set[str], tags: list[str]) -> set[str]:
    """``out``'s changes that edit a tag an earlier round only proposed
    (in ``earlier``, not in ``tags``) made additions, in place: the tags
    they named. So is a weight set on one: it isn't there to come out weak."""
    changes = out.get("changes")
    hit: set[str] = set()
    ops = out.get(weights.KEY)
    for op in [*ops] if isinstance(ops, list) else []:
        tag = str(op.get("tag") or "").strip() if isinstance(op, dict) else ""
        if tag in earlier and tag not in tags:
            ops.remove(op)
            if isinstance(changes, list) and tag not in pending_tags(changes, tags):
                changes.append({"before": "", "after": tag})
    for c in changes if isinstance(changes, list) else []:
        before = c.get("before") if isinstance(c, dict) else None
        if (
            isinstance(before, str)
            and before.strip() in earlier
            and before.strip() not in tags
        ):
            hit.add(before.strip())
            c["before"] = ""
    return hit


class EditGrounding:
    """The tag lists, a character found only by leaving out its ``_(series)``
    not taken from a plain word: ``misty`` weather isn't ``misty_(pokemon)``.
    It is when the message names it in full or as a character, or it is in the
    cast. An adjective no list has is the tag the message used: ``rainy``
    after "add rain" is ``rain``."""

    def __init__(self, g: Grounding, text: str, cast: list[str]):
        self._g, self._text, self._cast = g, text, set(cast)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._g, name)

    def status(self, name: str) -> dict[str, Any]:
        status = self._g.status(name)
        tag = status["tag"]
        if status["status"] == "unknown" and (noun := self._said(tag)):
            return {**noun, "from": tag}
        bare, qualifier, _ = tag.partition("_(")
        if not qualifier or tag == canonical_name(name):
            return status
        info = self._g.danbooru.tags.get(tag)
        if tag not in self._g.characters and (not info or info[0] != 4):
            return status
        named = re.escape(bare).replace("_", r"[ _]+")
        role = r"(?:characters?|cast|protagonist|hero(?:ine)?)"
        cast_request = re.search(
            rf"\b(?:{role}\s+(?:(?:named|called)\s+)?{named}"
            rf"|{named}\s+(?:as|to|in|from)\s+(?:the\s+)?{role})\b",
            self._text,
            re.I,
        )
        if tag in self._cast or mentions(self._text, tag) or cast_request:
            return status
        tag = canonical_name(name)
        return {
            "tag": tag,
            "status": "library" if tag in self._g.library else "unknown",
        }

    def _said(self, tag: str) -> dict[str, Any] | None:
        """The known tag of the message ``tag`` is the adjective of."""
        for word in set(re.findall(r"[a-z]{3,}", self._text.lower())):
            if tag in (f"{word}y", f"{word}{word[-1]}y"):
                noun = self._g.status(word)
                if noun["status"] != "unknown":
                    return noun
        return None


def raw_edits(out: dict) -> dict:
    return {
        key: out[key]
        for key in (
            START_OVER,
            "changes",
            weights.KEY,
            "negative_add",
            "cast_changes",
            "recommend_slot",
        )
        if out.get(key)
    }


def as_in(name: str, tags: list[str]) -> str:
    """``name`` as ``tags`` spells it (a model writes ``dynamic angle`` for
    ``dynamic_angle``), itself when they don't hold it exactly once."""
    if name in tags:
        return name
    meant = [t for t in tags if canonical_name(t) == canonical_name(name)]
    return meant[0] if len(meant) == 1 else name


def validated_changes(
    changes: Any, tags: list[str], g: Grounding, trace: list[str] | None = None
) -> list[dict[str, str]]:
    if not isinstance(changes, list):
        raise client.LlmError("Expected a list of prompt changes")

    def reject(reason, value):
        if trace is not None:
            trace_line(trace, "Rejected (" + reason + ")", value)

    result = []
    used: set[str] = set()
    present = set(tags)
    # What the bundle takes out, wherever it says so: the last person left
    # is the last one in any order of the edits.
    leaving = {
        as_in(c["before"].strip(), tags)
        for c in changes
        if isinstance(c, dict)
        and isinstance(c.get("before"), str)
        and isinstance(c.get("after"), str)
        and not c["after"].strip()
    }
    for change in changes:
        if not isinstance(change, dict):
            reject("invalid edit", change)
            continue
        before, after = change.get("before"), change.get("after")
        if not isinstance(before, str) or not isinstance(after, str):
            reject("invalid fields", change)
            continue
        before, after = as_in(before.strip(), tags), after.strip()
        if before and (before in used or tags.count(before) != 1):
            reject("source already changed, ambiguous or not editable", before)
            continue
        if not after:
            if before:
                used.add(before)
                result.append({"before": before, "after": ""})
            continue

        # A small model sometimes appends several tags to an existing one. A repeated
        # source anywhere in the bundle means keep it (including its weight).
        parts = [
            g.status(name) for name, kind, _ in prompt_pieces(after) if kind == "tag"
        ]
        keep = any(part["tag"] == before for part in parts)
        for index, part in enumerate(parts):
            tag = part["tag"]
            if part["status"] == "unknown":
                reject("unknown tag", tag)
                continue
            if not tag or "," in tag:
                reject("invalid tag", tag)
                continue
            if tag in present:
                reject("already present or duplicate", tag)
                continue
            if g.boilerplate(tag):
                reject("boilerplate", tag)
                continue
            if not sensitivity_filter.allowed(tag):
                reject("sensitivity filter", "[hidden]")
                continue
            if trace is not None and part.get("from"):
                trace_line(trace, "Normalized", [part["from"], tag])
            # Never promote an extra addition to a rejected replacement, and
            # never let a tag stand in for one of another kind: a small model reads
            # "put her in a raincoat" as 1girl -> raincoat.
            source = before if index == 0 and not keep else ""
            if source and not same_kind(
                source, tag, [t for t in tags if t not in used and t not in leaving]
            ):
                source = ""
            if source:
                used.add(source)
            present.add(tag)
            result.append({"before": source, "after": tag})
    return result


def resolve_cast(characters: list[str], ops: list[dict], rows: list[dict]) -> list[str]:
    """The cast after ``ops`` (``{slot, name}``): a name in a taken slot
    replaces it, in slot 0 or past the last it is added, and an empty name
    removes the slot. Names match library names and aliases; the other
    slots keep their order."""

    def key(name: str) -> str:
        return "_".join(name.lower().split())

    def match(name: str) -> str:
        target = key(name)
        matches = set()
        for row in rows:
            names = [row["tag"], *row["aliases"], row.get("name") or ""]
            if target and any(target in (key(n), key(n).split("_(")[0]) for n in names):
                matches.add(row["tag"])
        if not matches:
            raise client.LlmError(
                "Character not found. Use the name from the Character picker."
            )
        if len(matches) > 1:
            raise client.LlmError(
                "Several characters match. Include the series in parentheses."
            )
        return matches.pop()

    result = characters.copy()
    added: list[str] = []
    for op in ops:
        if not isinstance(op, dict) or not isinstance(op.get("name"), str):
            raise client.LlmError(
                "Invalid character change. Try naming the characters."
            )
        slot, name = op.get("slot"), op["name"].strip()
        if type(slot) is not int or slot < 0:
            raise client.LlmError(
                "Invalid character change. Try naming the characters."
            )
        taken = 1 <= slot <= len(characters)
        if not name:
            if not taken:
                raise client.LlmError("Choose a character to remove first.")
            result[slot - 1] = ""
            continue
        tag = match(name)
        if taken:
            result[slot - 1] = tag
        elif tag not in result and tag not in added:
            added.append(tag)
    cast = [c for c in [*result, *added] if c]
    if len(set(cast)) != len(cast):
        raise client.LlmError("That character is already selected.")
    return cast
