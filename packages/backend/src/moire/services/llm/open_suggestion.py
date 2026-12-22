"""A suggestion the user hasn't applied yet, and a message sent over it.

The client sends the prompt as it would be with the suggestion taken, and the
suggestion itself as data. So the model makes an ordinary small edit of what
the user is looking at, and what it doesn't mention is kept here rather than
by its repeating it. :meth:`OpenSuggestion.with_edit` then puts the two
together, as one suggestion for the user's own draft.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, Literal

from pydantic import BaseModel, Field

from ..tags.names import canonical_name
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


def _name(side: str) -> str:
    """The tag one side of a change names, without its weight."""
    pieces = prompt_pieces(side)
    return pieces[0][0] if len(pieces) == 1 else canonical_name(side)


class OpenSuggestion(BaseModel):
    #: What is on, so in the prompt sent with it, and what was turned off.
    on: list[Change] = Field(default_factory=list, max_length=1000)
    off: list[Change] = Field(default_factory=list, max_length=1000)

    def note(self, tags: list[str]) -> str:
        """What the model is told of it, beside the request. ``tags``: the
        prompt with it taken."""
        own = ", ".join(self.draft_tags(tags)) or "empty"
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
        return " ".join(lines)

    def _of(self, field: str) -> list[Change]:
        return [c for c in self.on if c.field == field]

    def draft_tags(self, tags: list[str]) -> list[str]:
        """The user's own tags, from those of the prompt with it taken."""
        mine = self._of("Prompt")
        added = {_name(c.after) for c in mine if c.after}
        own = [_name(c.before) for c in mine if c.before]
        return [t for t in tags if t not in added] + [t for t in own if t not in tags]

    def draft_cast(self, cast: list[str]) -> list[str]:
        """The user's own characters, from the cast with it taken."""
        result = list(cast)
        for c in self._of("Characters"):
            if c.after in result and c.after:
                at = result.index(c.after)
                result[at : at + 1] = [c.before] if c.before else []
            elif not c.after and c.before not in result:
                result.append(c.before)
        return result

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
        cast: list[str],
        *,
        section: Callable[[str], str] | None = None,
    ) -> dict[str, Any]:
        """One answer's ``variant``, an edit of the prompt with the suggestion
        taken (and of its ``cast``), as the whole suggestion for the user's
        own draft. One that edits nothing proposes nothing: a question leaves
        the suggestion alone. ``section``: a tag's part of the scene, to tell
        a swap taken back from one replaced by something else; without it
        nothing is brought back by itself."""
        changes, negative = variant.get("changes") or [], variant.get("negative") or []
        if not changes and not negative and variant.get("characters", cast) == cast:
            return {**variant, "characters": self.draft_cast(cast)}
        added = {_name(c["after"]) for c in changes if c.get("after")}
        return {
            **variant,
            "changes": merged(self._of("Prompt"), changes, section),
            # An edit only adds to the negative prompt; asking for a tag it
            # was kept out by takes that back.
            "negative": [
                *(
                    {"before": c.before, "after": c.after}
                    for c in self._of("Negative")
                    if not c.after or _name(c.after) not in added
                ),
                *negative,
            ],
        }


#: Sections too broad to say that one tag stands in for another.
VAGUE = {"other", "unknown", "library"}


def merged(
    on: list[Change], edits: list[Pair], section: Callable[[str], str] | None = None
) -> list[Pair]:
    """``on`` (changes of a draft) followed by ``edits`` (of the prompt they
    make), as changes of the draft. Pure."""
    kept: list[Pair] = [{"before": c.before, "after": c.after} for c in on]
    #: Draft tags a dropped change had taken out: they are there again.
    back: set[str] = set()
    parts = {section(_name(e["after"])) for e in edits if e["after"]} if section else ()

    def find(side: str, name: str) -> Pair | None:
        return next((k for k in kept if k[side] and _name(k[side]) == name), None)

    for edit in edits:
        before, after = edit["before"], edit["after"]
        place = len(kept)
        mine = find("after", _name(before)) if before else None
        if mine:
            place = kept.index(mine)
            kept.remove(mine)
            before = mine["before"]
            if before and not after and section:
                part = section(_name(before))
                # Dropping a swap brings back what it replaced, unless
                # something else of its kind comes in its place.
                if part in VAGUE or part not in parts:
                    back.add(_name(before))
                    continue
        if after and (own := find("before", _name(after))) and after == own["before"]:
            # The draft's own tag, wanted after all.
            back.add(_name(after))
            if own["after"]:
                own["before"] = ""
            else:
                place -= kept.index(own) < place
                kept.remove(own)
            after = ""
        elif after and _name(after) in back:
            after = ""
        if before and after and _name(before) == _name(after) and before == after:
            continue
        if before or after:
            kept.insert(place, {"before": before, "after": after})
    return kept
