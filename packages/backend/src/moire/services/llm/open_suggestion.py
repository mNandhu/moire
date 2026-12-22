"""A suggestion the user hasn't applied yet, and a message sent over it.

The client sends the prompt as it would be with the suggestion taken, and the
suggestion itself as data. So the model makes an ordinary small edit of what
the user is looking at, and what it doesn't mention is kept here rather than
by its repeating it. :meth:`OpenSuggestion.with_edit` then puts the two
together, as one suggestion for the user's own draft.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, Field

from ..tags.names import canonical_name, escape_parens
from .vocab import prompt_pieces

Pair = dict[str, str]

#: The edit answer's field for a message that wants none of the suggestion.
START_OVER = "start_over"


class Change(BaseModel):
    field: Literal["Prompt", "Negative", "Characters"]
    before: str = Field(default="", max_length=1000)
    after: str = Field(default="", max_length=1000)

    def said(self) -> str:
        if not self.before:
            change = "+" + self.after
        elif not self.after:
            change = "−" + self.before
        else:
            change = f"{self.before} → {self.after}"
        return change if self.field == "Prompt" else f"{self.field} {change}"


#: What the message made of the suggestion, on each answer (``outcome``): a
#: plain reply that leaves it open, an edit of it (to nothing, maybe), or a
#: start over that drops it, whatever it proposes instead.
REPLY, REFINED, RESTARTED = "reply", "refined", "restarted"


def _name(side: str) -> str:
    """The tag one side of a change names, without its weight."""
    pieces = prompt_pieces(side)
    return pieces[0][0] if len(pieces) == 1 else canonical_name(side)


#: A side written with a weight, ``(fog:1.2)``: as the browser tells one
#: (``promptChanges.weighted``).
_WEIGHTED = re.compile(r"\(.+:-?\d*\.?\d+\)")


def weights_of(prompt: str) -> dict[str, float]:
    """``tag -> weight`` for each tag of a prompt, 1 included."""
    out: dict[str, float] = {}
    for name, kind, weight in prompt_pieces(prompt):
        if kind == "tag":
            out.setdefault(name, round(weight, 3))
    return out


def _weighed(name: str, weight: float) -> str:
    return name if weight == 1 else f"({escape_parens(name)}:{weight:g})"


class Draft(BaseModel):
    """The user's own draft, without the suggestion."""

    current: str = Field(default="", max_length=4000)
    tags: list[str] = Field(default_factory=list, max_length=1000)
    negative_tags: list[str] = Field(default_factory=list, max_length=1000)
    characters: list[str] = Field(default_factory=list, max_length=8)


class OpenSuggestion(BaseModel):
    #: What is on, so in the prompt sent with it, and what was turned off.
    on: list[Change] = Field(default_factory=list, max_length=1000)
    off: list[Change] = Field(default_factory=list, max_length=1000)
    draft: Draft

    def note(self) -> str:
        """What the model is told of it, beside the request."""
        own = ", ".join(self.draft.tags) or "empty"
        lines = [
            "Your last suggestion is still open: the user has not applied it yet, and "
            "the prompt above is what it would make. It is made of these changes: "
            + (", ".join(c.said() for c in self.on) or "none left")
            + ".",
        ]
        if self.off:
            lines.append(
                "The user turned these down, so they are not in it and stay out unless "
                "the request names them: " + ", ".join(c.said() for c in self.off) + "."
            )
        lines.append(
            "Edit that prompt as the request asks. Return only the edits this request "
            "needs: everything else stays as it is, the suggestion's own tags too, "
            "without your repeating it. Something new has an empty before; name a tag "
            "there only when the new one takes its place (another hair colour, another "
            "time of day). To drop a part of the suggestion, remove its tag; to undo a "
            "removal, add the tag again, with an empty before. A question, even one about a tag, asks for no edit: "
            f"leave changes empty and answer it. {START_OVER} is true only when the "
            "request rejects the whole suggestion or wants a different picture in its "
            f"place. The suggestion is then gone, the user's own prompt is back ({own}), "
            "and changes are the edits of that one: only what is wanted now, nothing of "
            "the suggestion."
        )
        if self._of("Negative"):
            negative = ", ".join(self.draft.negative_tags) or "none"
            lines.append(f"The negative tags are then the user's own too: {negative}.")
        if self._of("Characters"):
            slots = dict(enumerate(self.draft.characters, 1)) or "none"
            lines.append(f"Character slots are then those of the user's own: {slots}.")
        return " ".join(lines)

    def _of(self, field: str) -> list[Change]:
        return [c for c in self.on if c.field == field]

    def edited_by(self, changes: Any) -> bool:
        """Whether ``changes`` take out or swap a tag only the suggestion has:
        an answer that does is an edit of it, whatever else it says."""
        mine = self._of("Prompt")
        theirs = {_name(c.after) for c in mine if c.after}
        theirs -= {_name(c.before) for c in mine if c.before}
        return any(
            isinstance(c, dict) and str(c.get("before") or "").strip() in theirs
            for c in (changes if isinstance(changes, list) else [])
        )

    def brought_back(self, changes: Any, tags: list[str]) -> Any:
        """``changes`` with a tag the suggestion removed, returned as itself
        (``hat`` for ``hat``), read as adding it: it isn't in ``tags`` to edit."""
        gone = {_name(c.before) for c in self._of("Prompt") if c.before} - set(tags)
        return (
            [
                {**c, "before": ""}
                if isinstance(c, dict)
                and c.get("before") in gone
                and c.get("after") == c["before"]
                else c
                for c in changes
            ]
            if isinstance(changes, list)
            else changes
        )

    def with_edit(
        self,
        variant: dict[str, Any],
        current: str,
        cast: list[str],
        *,
        section: Callable[[str], str] | None = None,
    ) -> dict[str, Any]:
        """One answer's ``variant``, an edit of the prompt with the suggestion
        taken (``current``, and its ``cast``), as the whole suggestion for the
        user's own draft, with its ``outcome``. One that edits nothing proposes
        nothing: a question leaves the suggestion alone. ``section``: a tag's
        part of the scene, to tell a swap taken back from one replaced by
        something else; without it nothing is brought back by itself."""
        changes, negative = variant.get("changes") or [], variant.get("negative") or []
        if not changes and not negative and variant.get("characters", cast) == cast:
            return {
                **variant,
                "characters": self.draft.characters,
                "outcome": REPLY,
            }
        wanted = {_name(c["after"]) for c in changes if c.get("after")}
        out = {_name(c.before) for c in self._of("Negative") if not c.after}
        back = {_name(c["after"]) for c in negative} & out
        return {
            **variant,
            "changes": merged(
                self._of("Prompt"),
                changes,
                weights_of(self.draft.current),
                weights_of(current),
                section,
            ),
            # An edit only adds to the negative prompt; asking for a tag it
            # was kept out by takes that back.
            "negative": [
                *(
                    {"before": c.before, "after": c.after}
                    for c in self._of("Negative")
                    if _name(c.after or c.before) not in (wanted if c.after else back)
                ),
                *(c for c in negative if _name(c["after"]) not in back),
            ],
            "outcome": REFINED,
        }


#: Sections too broad to say that one tag stands in for another.
VAGUE = {"other", "unknown", "library"}


_SIDES = ("before", "after")


@dataclass
class _Tag:
    """What becomes of one tag of the draft (``own``), or a new one."""

    own: str | None
    now: str | None
    weight: float
    #: The change as it was, until an edit touches it.
    was: Pair | None = None

    def change(self, draft: dict[str, float]) -> Pair | None:
        if self.was:
            return self.was
        if not self.own:
            after = _weighed(self.now, self.weight) if self.now else ""
            return {"before": "", "after": after} if after else None
        if not self.now:
            return {"before": self.own, "after": ""}
        own = draft.get(self.own, 1)
        if own != self.weight:
            return {
                "before": _weighed(self.own, own),
                "after": _weighed(self.now, self.weight),
            }
        if self.own == self.now:
            return None
        return {"before": self.own, "after": self.now}


def merged(
    on: list[Change],
    edits: list[Pair],
    draft: dict[str, float],
    taken: dict[str, float],
    section: Callable[[str], str] | None = None,
) -> list[Pair]:
    """``on`` (changes of a draft) followed by ``edits`` (of the prompt they
    make), as changes of the draft: taking them gives that prompt edited, tag
    for tag at the same weight (``draft`` and ``taken``: each prompt's). Only
    a tag of the draft that ``on`` took out and an edit wants again comes back
    as the draft has it, not as a new one. Pure."""
    kept = [
        _Tag(
            _name(c.before) if c.before else None,
            name,
            taken.get(name, 1) if name else 1,
            {"before": c.before, "after": c.after},
        )
        for c in on
        for name in [_name(c.after) if c.after else None]
    ]
    parts = {section(_name(e["after"])) for e in edits if e["after"]} if section else ()

    for edit in edits:
        before, after = (_name(edit[k]) if edit[k] else None for k in _SIDES)
        weighted = any(_WEIGHTED.fullmatch(edit[k]) for k in _SIDES)
        # What the edit says of the weight; else a swap keeps the tag's.
        weight = weights_of(edit["after"]).get(after or "", 1) if weighted else None
        tag = next((k for k in kept if before and k.now == before), None)
        if before and not tag:
            tag = _Tag(before, before, taken.get(before, 1))
            kept.append(tag)
        if tag and not after and section and tag.own and tag.own != before:
            part = section(tag.own)
            # Dropping a swap brings back what it replaced, unless something
            # else of its kind comes in its place.
            if part in VAGUE or part not in parts:
                kept.remove(tag)
                continue
        own = next((k for k in kept if after and k.own == after and k is not tag), None)
        if own and own.now != after:
            # The draft's own tag, wanted after all: as the draft has it.
            if own.now:
                own.own, own.was = None, None
            else:
                kept.remove(own)
            if weight is not None and weight != draft.get(after, 1):
                kept.append(_Tag(after, after, weight))
            after = None
        elif tag and tag.own and after == tag.own and before != after:
            weight = draft.get(after, 1) if weight is None else weight
        if tag:
            tag.now, tag.was = after, None
            tag.weight = tag.weight if weight is None else weight
        elif after:
            kept.append(_Tag(None, after, 1 if weight is None else weight))
    return [c for k in kept if (c := k.change(draft))]
