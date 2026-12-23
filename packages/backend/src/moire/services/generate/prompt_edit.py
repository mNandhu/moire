"""One edit of a prompt as written: a tag added, removed, swapped or weighed,
with every other character left as it is.

The browser makes the same edit when the user applies a suggestion
(``applyChanges`` in the frontend's ``promptChanges.ts``, over
``promptOutline.ts``); this is its twin for the runs the server makes by
itself. Both read ``tests/fixtures/mirrored/prompt_edits.json``. Pure.

A change is ``{before, after}``: ``before`` empty adds, ``after`` empty
removes. A weight (``(fog:1.1)``) on either side sets the tag's weight to
``after``'s, 1 when it has none; without one, a swap keeps the old weight.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Any

from ..metadata import prompt_parse as pp
from ..tags.names import canonical_name, display_tag, escape_parens

Change = dict[str, str]

#: The inputs a side of the prompt is written in: the layered composer's part
#: list and its own copy, and the text of a batch from before it.
SIDES = {
    "prompt": ("positive", "prompt", "base"),
    "negative": ("negative", "negative", "negative_base"),
}


@dataclass(frozen=True)
class Term:
    """A piece of a prompt and where it sits: ``start`` to ``end`` with its
    own emphasis, ``name_start`` to ``name_end`` the name alone."""

    name: str
    kind: str
    weight: float
    start: int
    end: int
    name_start: int
    name_end: int
    #: Shares a group with other terms, or sits in one left open.
    grouped: bool = False
    #: One side of a prompt edit (``[from:to:0.5]``), which goes whole.
    in_edit: bool = False


@dataclass(frozen=True)
class _Placed:
    term: Term
    #: The groups it is a member of, innermost first: not one around it alone.
    groups: tuple[Any, ...]


# --- Reading ------------------------------------------------------------------


def _chars(text: str, raw: pp.RawPiece) -> tuple[str, list[int], list[int]]:
    """A piece's characters with its escapes resolved, and where each came
    from. A backslash the scan dropped belongs to the character it borders."""
    start, end = raw.span
    if text[start:end] == raw.text and "\\" not in raw.text:
        whole = raw.text
        starts, ends = list(range(start, end)), list(range(start + 1, end + 1))
    elif text[start:end] == raw.text:
        # An emoticon or an embedding's path: whole, backslashes and all.
        return raw.text, list(range(start, end)), list(range(start + 1, end + 1))
    else:
        out: list[str] = []
        starts, ends = [], []
        i = start
        while i < end:
            if text[i] == "\\":
                if i + 1 < len(text) and text[i + 1] in "()":
                    out.append(text[i + 1])
                    starts.append(i)
                    ends.append(i + 2)
                    i += 2
                    continue
                if ends:
                    ends[-1] = i + 1
                i += 1
                continue
            out.append(text[i])
            starts.append(i)
            ends.append(i + 1)
            i += 1
        whole = "".join(out)
    if starts:
        j = starts[0]
        first = j
        while j > 0 and (text[j - 1] == "\\" or text[j - 1] in " \t\r\f\v"):
            j -= 1
            if text[j] == "\\":
                first = j
        starts[0] = first
        j = ends[-1]
        while (
            j < len(text)
            and text[j] == "\\"
            and text[j + 1 : j + 2]
            not in (
                "(",
                ")",
                ",",
            )
        ):
            j += 1
        ends[-1] = j
    return whole, starts, ends


def _read(text: str, raw: pp.RawPiece) -> Term | None:
    """A scanned piece as a term (``prompt_parse._clean`` with offsets)."""
    chars, starts, ends = _chars(text, raw)
    lo, hi = 0, len(chars)
    while lo < hi and chars[lo].isspace():
        lo += 1
    while hi > lo and chars[hi - 1].isspace():
        hi -= 1
    first, last = lo, hi

    def read() -> str:
        s = re.sub(r"\s+", " ", chars[lo:hi]).strip().lower()
        s = re.sub(r"\(\s+", "(", re.sub(r"\s+\)", ")", s))
        return pp._NEG_MARKER.sub("", s)

    name = re.sub(r"\s+", " ", chars[lo:hi]).lower()
    if not (name.startswith("<") or name in pp._EMOTICONS):
        lead = re.match(r"(?:and|or)\s+", chars[lo:hi], re.I) or re.match(
            r"negative\s+prompt\s*:\s*", chars[lo:hi], re.I
        )
        if lead:
            lo += lead.end()
        if not pp._SETTINGS_KEY.match(read()):
            tail = pp._WEIGHT_TAIL if raw.in_group else pp._DECIMAL_WEIGHT_TAIL
            if m := tail.search(chars[lo:hi]):
                hi = lo + m.start()
                # Inside a group the weight is the group's, not this piece's.
                if raw.in_group:
                    last = hi
            while lo < hi and chars[lo] in pp._EDGE_PUNCT:
                lo += 1
            while hi > lo and chars[hi - 1] in pp._EDGE_PUNCT:
                hi -= 1
        name = read() if lo < hi else ""
    if not name:
        return None
    piece = pp.Piece(name, pp.classify(name, raw.text), raw.groups)
    at = (starts[first], ends[last - 1], starts[lo], ends[hi - 1])
    named = text[at[2] : at[3]] if piece.kind == "network" else canonical_name(name)
    return Term(named, piece.kind, piece.weight("comfyui"), *at)


def _placed(text: str) -> list[_Placed]:
    read = [
        (term, raw.groups)
        for raw in pp._scan(text, comfy=True)
        if (term := _read(text, raw)) is not None
    ]
    members: dict[int, int] = {}
    for _, groups in read:
        for g in groups:
            members[id(g)] = members.get(id(g), 0) + 1
    out = []
    for term, groups in read:
        around = list(reversed(groups))
        edit = any(_edits(g) for g in around)
        start, end = term.start, term.end
        # A group around this term alone is part of its piece.
        while around and around[0].closed and members[id(around[0])] == 1:
            g = around.pop(0)
            start, end = g.open, g.close + 1
        term = replace(term, start=start, end=end, grouped=bool(around), in_edit=edit)
        out.append(_Placed(term, tuple(around)))
    return out


def _edits(g: Any) -> bool:
    """``[from:to:0.5]``: the scan's ``edit`` also marks ``[x:0.5]`` and
    ``[a|b]``, whose members stand alone here."""
    return g.edit and g.swaps


def terms(text: str) -> list[Term]:
    """Every term of a prompt, in order."""
    return [p.term for p in _placed(text)]


# --- Cutting ------------------------------------------------------------------


def _run_after(text: str, i: int) -> int:
    """Where the run of separators after ``i`` ends."""
    while i < len(text):
        if text[i].isspace() or text[i] in pp._SEPARATORS:
            i += 1
        elif text.startswith("\\,", i):
            i += 2
        elif n := pp._keyword_at(text, i):
            i += n
        else:
            break
    return i


def _run_before(text: str, i: int) -> int:
    """Where the run of separators before ``i`` starts."""
    while i > 0:
        if text[i - 1].isspace() or text[i - 1] in pp._SEPARATORS:
            i -= 1
            if text[i] == "," and i > 0 and text[i - 1] == "\\":
                i -= 1
            continue
        n = next(
            (
                len(k)
                for k in ("BREAK", "AND")
                if i >= len(k) and pp._keyword_at(text, i - len(k)) == len(k)
            ),
            0,
        )
        if not n:
            break
        i -= n
    return i


def _keyword(run: str) -> bool:
    return "BREAK" in run or "AND" in run


def _strength(run: str) -> int:
    """What a run keeps apart: a line, ``BREAK`` or ``AND`` most, then ``|``,
    then a comma."""
    if "\n" in run or _keyword(run):
        return 3
    return 2 if "|" in run else 1 if "," in run else 0


def _cut(text: str, s: int, e: int) -> str:
    """``text`` without ``[s, e)`` and the separators it owns: between two
    terms the weaker of the runs on its sides, at an edge the inner one."""
    b, a = _run_before(text, s), _run_after(text, e)
    before, after = text[b:s], text[e:a]
    first = b == 0 or (text[b - 1] in pp._OPEN and text[b - 2 : b - 1] != "\\")
    last = (
        a == len(text)
        or text[a] in pp._CLOSE
        or (text[a] == ":" and bool(pp._WEIGHT_AHEAD.match(text, a + 1)))
    )
    lead = len(before) - len(before.lstrip())
    trail = len(after) - len(after.rstrip())
    start, end = s, e
    if first:
        start, end = b + lead, a - trail if last else a
    elif last:
        start, end = b, a - trail if _keyword(after) else e
    elif _strength(before) >= _strength(after):
        end = a
    else:
        start = b
    return text[:start] + text[end:]


def remove(text: str, gone: Callable[[Term], bool]) -> str:
    """``text`` without the terms ``gone`` says, and the separators each
    owned. A group goes whole once every member goes; while one is left it
    keeps its weight. A prompt edit goes whole when either side does."""
    placed = _placed(text)
    hit = {i for i, p in enumerate(placed) if gone(p.term)}
    known: dict[int, bool] = {}

    def members(g: Any) -> list[int]:
        return [i for i, p in enumerate(placed) if any(x is g for x in p.groups)]

    def out(i: int, g: Any) -> bool:
        """The term goes, or a group around it (below ``g``) does."""
        if i in hit:
            return True
        for x in placed[i].groups:
            if x is g:
                return False
            if goes(x):
                return True
        return False

    def goes(g: Any) -> bool:
        if id(g) not in known:
            inside, edit = members(g), _edits(g)
            some = any if edit else all
            known[id(g)] = (
                (g.closed or not edit)
                and bool(inside)
                and some(out(i, g) for i in inside)
            )
        return known[id(g)]

    spans = []
    for i, p in enumerate(placed):
        whole = [g for g in p.groups if goes(g)]
        if whole:
            g = whole[-1]
            # One never closed ends with its last member.
            end = (
                g.close + 1 if g.closed else max(placed[j].term.end for j in members(g))
            )
            spans.append((g.open, end))
        elif i in hit:
            spans.append((p.term.start, p.term.end))
    fixed = []
    for s, e in spans:
        # A backslash the scan dropped goes with what it stood before.
        while s > 0 and text[s - 1] == "\\" and text[s : s + 1] not in ("(", ")"):
            s -= 1
        fixed.append((s, e))
    floor = None
    # From the end, so the earlier offsets still hold.
    for s, e in sorted(fixed, key=lambda x: (-x[0], -x[1])):
        if floor is not None and e > floor:
            continue
        text = _cut(text, s, e)
        floor = s
    return text


# --- Changes ------------------------------------------------------------------

_WEIGHTED = re.compile(r"\(.+:-?\d*\.?\d+\)", re.ASCII)


def word(name: str) -> str:
    """How a tag reads in a prompt: spaces, parens escaped."""
    return escape_parens(display_tag(name))


def number(weight: float) -> str:
    """A weight as a prompt says it: ``1.2``, ``2``."""
    return repr(int(weight)) if weight == int(weight) else repr(weight)


def _piece(name: str, weight: float, grouped: bool = False) -> str:
    """In a group a weight of 1 is written out: the group's would count."""
    if weight == 1 and not grouped:
        return word(name)
    return f"({word(name)}:{number(weight)})"


def weighted(side: str) -> tuple[str, float] | None:
    """A change's side that carries a weight, read as the prompt would be."""
    if not _WEIGHTED.fullmatch(side):
        return None
    found = terms(side)
    if len(found) != 1 or found[0].kind != "tag":
        return None
    return found[0].name, found[0].weight


def _named_by(before: str) -> str:
    """The term ``before`` names: free text as the prompt names it."""
    found = terms(before)
    prose = len(found) == 1 and found[0].kind == "prose"
    return found[0].name if prose else before


def _repeats(found: list[Term]) -> bool:
    return len(found) > 1 and all(
        t.kind == "tag" and t.name == found[0].name for t in found
    )


def _copies(before: str, after: str) -> tuple[str, list[float]] | None:
    """A change of how often one tag is there: its name, and what each copy
    comes out at."""
    if not before or not after:
        return None
    old, now = terms(before), terms(after)
    if not _repeats(old) and not _repeats(now):
        return None
    if old and now and old[0].name == now[0].name:
        return old[0].name, [t.weight for t in now]
    return None


def _append(text: str, piece: str) -> str:
    head = re.sub(r"[,\s]*$", "", text)
    return f"{head}, {piece}" if head else piece


def _put(text: str, change: Change) -> str:
    """A swap or a change of weight."""
    before, after = change["before"], change["after"]

    def named(name: str, within: str) -> list[Term]:
        return [
            t
            for t in terms(within)
            if t.kind == "tag" and not t.in_edit and t.name == name
        ]

    if many := _copies(before, after):
        name, weights = many
        extra = {t.start for t in named(name, text)[1:]}
        one = remove(text, lambda t: t.start in extra and t.name == name)
        at = next(iter(named(name, one)), None)
        if at is None:
            return text
        pieces = ", ".join(_piece(name, w, at.grouped) for w in weights)
        return one[: at.start] + pieces + one[at.end :]
    old, now = weighted(before), weighted(after)
    found = named(old[0] if old else before, text)
    if (old or now) and len(found) > 1:
        # The one at ``before``'s weight; none when that can't tell them apart.
        found = [t for t in found if round(t.weight, 3) == (old[1] if old else 1)]
        if len(found) > 1:
            return text
    if not found:
        return text
    term = found[0]
    if not old and not now:
        return text[: term.name_start] + word(after) + text[term.name_end :]
    name, weight = now or (after, 1)
    # In a group too: ComfyUI reads a tag's own weight in place of the group's.
    return text[: term.start] + _piece(name, weight, term.grouped) + text[term.end :]


def apply_changes(text: str, changes: list[Change]) -> str:
    """``text`` with ``changes`` made: swaps and weights, then what goes, then
    what is added, at the end. One that doesn't fit the text does nothing."""
    gone = set()
    for c in changes:
        if c["before"] and c["after"]:
            text = _put(text, c)
        elif c["before"]:
            gone.add(_named_by(c["before"]))
    if gone:
        text = remove(
            text, lambda t: t.kind != "noise" and not t.in_edit and t.name in gone
        )
    for c in changes:
        if c["before"] or not c["after"]:
            continue
        now = weighted(c["after"])
        text = _append(text, _piece(*now) if now else word(c["after"]))
    return text


# --- A queue body -------------------------------------------------------------


def text_of(body: dict[str, Any], side: str) -> str:
    """The user's own text of a side (``prompt`` or ``negative``) of a queue
    body, without what presets and characters add."""
    parts, _, flat = SIDES[side]
    if body.get(parts) is None:
        return body.get(flat) or ""
    return next(
        (p.get("text") or "" for p in body[parts] if p.get("role") == "prompt"), ""
    )


def with_changes(
    body: dict[str, Any], side: str, changes: list[Change]
) -> dict[str, Any]:
    """The queue ``body`` with ``changes`` made to a side's own text: in the
    parts that are sent and in the composer's copy, which must read the same
    when the batch is opened again."""
    parts, kept, flat = SIDES[side]
    text = apply_changes(text_of(body, side), changes)
    if body.get(parts) is None:
        return {**body, flat: text}
    if not any(p.get("role") == "prompt" for p in body[parts]):
        # Nowhere to put it: the composer's copy alone would not be sent.
        return body
    made = [
        {**p, "text": text} if p.get("role") == "prompt" else p for p in body[parts]
    ]
    composer = body.get("composer")
    if isinstance(composer, dict):
        composer = {**composer, kept: text}
    return {**body, parts: made, "composer": composer}
