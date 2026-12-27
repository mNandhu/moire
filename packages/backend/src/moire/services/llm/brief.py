"""The working brief of one Conversation branch: the feel the user is after,
what to keep, change and avoid, concerns still open, and the user's own
verdicts on images.

The app keeps the brief with its thread (in the browser) and sends it,
bounded, with each chat request, so it outlasts a history cut to fit.
:func:`render` lays it out as quoted data after the history, never as
instructions, and before the current state, so the stable start of a
request stays the same; :func:`steer` repeats its gist beside the request.

What the user's latest message adds to it is read by one call of its own
(:func:`capture`), whichever path answers the message (a write, an edit, a
facet shortcut), and :func:`grounded` keeps only additions that come from
the user's words: a reason the user never gave stays unknown.

:func:`check` holds proposed edits to the brief's keep and avoid lists, a
variant of an avoided thing included, unless the latest message itself asks
for it (a correction or a one-off exception).
"""

from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, Field

from . import wording
from .wording import AGAINST, TOUCH

#: The most a rendered brief takes in a request.
MAX_CHARS = 2400
#: The most items a list of the brief holds (the request's limit).
MAX_ITEMS = 12
#: The most verdicts sent: the latest.
MAX_VERDICTS = 8

Kind = Literal["works", "off", "mixed"]


class Item(BaseModel):
    text: str = Field(max_length=200)
    #: The user's reason, in their words; None when they gave none.
    why: str | None = Field(default=None, max_length=200)
    #: The user's words the entry comes from, when the model read it from
    #: a message: it keeps what they said when the history is cut.
    said: str | None = Field(default=None, max_length=300)


class Verdict(BaseModel):
    #: The image as the conversation names it ("#4"), or "an earlier image".
    image: str = Field(max_length=40)
    #: Its id, for the server to recheck visibility before sending
    #: (trial_store.checked); never shown to the model.
    image_id: str | None = Field(default=None, max_length=2000, exclude=True)
    verdict: Kind
    #: What the verdict is about (light, framing, ...), when the user said.
    facet: str | None = Field(default=None, max_length=40)
    note: str | None = Field(default=None, max_length=300)
    #: The user's own words for it, when it was read from a message.
    said: str | None = Field(default=None, max_length=300)


#: The most comparisons sent: the latest.
MAX_COMPARISONS = 8


class TrialChange(BaseModel):
    """One entry of a trial's diff, as the server computed it
    (recipe_diff.diff)."""

    field: str = Field(max_length=20)
    before: str | None = Field(default=None, max_length=200)
    after: str | None = Field(default=None, max_length=200)
    #: "proposal", "user" (the user's own edit), or None: unknown.
    by: str | None = Field(default=None, max_length=10)


class Comparison(BaseModel):
    """The user's judgment of two images, as the thread keeps it, with what
    the server said it can teach (trials.assess). Images by their number in
    the conversation ("#4")."""

    first: str = Field(max_length=40)
    second: str = Field(max_length=40)
    #: Each image's part: "baseline", "trial" (an output of the trial
    #: batch) or "other".
    first_role: str | None = Field(default=None, max_length=10)
    second_role: str | None = Field(default=None, max_length=10)
    preference: Literal["first", "second", "both", "neither", "split"] | None = None
    #: For a split: aspect -> first, second, both or neither.
    aspects: dict[str, str] = Field(default_factory=dict, max_length=8)
    effect: Literal["better", "worse", "unchanged", "mixed"] | None = None
    #: The aspect the trial meant to change.
    aspect: str | None = Field(default=None, max_length=40)
    note: str | None = Field(default=None, max_length=300)
    #: Which trial (an opaque key, never shown): outputs of one batch are
    #: one trial.
    trial: str | None = Field(default=None, max_length=40)
    changes: list[TrialChange] = Field(default_factory=list, max_length=40)
    level: Literal["change", "recipe", "none", "preference"] | None = None
    reasons: list[str] = Field(default_factory=list, max_length=12)
    checkpoint: str | None = Field(default=None, max_length=200)
    workflow: str | None = Field(default=None, max_length=200)


class Brief(BaseModel):
    feel: str | None = Field(default=None, max_length=300)
    keep: list[Item] = Field(default_factory=list, max_length=MAX_ITEMS)
    change: list[Item] = Field(default_factory=list, max_length=MAX_ITEMS)
    avoid: list[Item] = Field(default_factory=list, max_length=MAX_ITEMS)
    concerns: list[Item] = Field(default_factory=list, max_length=MAX_ITEMS)
    verdicts: list[Verdict] = Field(default_factory=list, max_length=MAX_VERDICTS)
    #: The image this branch builds from, as the conversation names it.
    baseline: str | None = Field(default=None, max_length=40)
    #: The prompt the baseline actually ran with, for going back to it:
    #: whole (a prompt's own limit), never cut, or not sent.
    baseline_prompt: str | None = Field(default=None, max_length=4000)
    #: The negative prompt and characters it ran with, None when not known.
    baseline_negative: str | None = Field(default=None, max_length=16000)
    baseline_characters: list[str] | None = Field(default=None, max_length=8)
    #: The user's comparisons on this branch, the latest last.
    comparisons: list[Comparison] = Field(
        default_factory=list, max_length=MAX_COMPARISONS
    )
    #: Each label's image id, for the server to recheck visibility before
    #: sending (trial_store.checked); never shown to the model.
    images: dict[str, str] = Field(default_factory=dict, max_length=64)


LISTS = ("keep", "change", "avoid", "concerns")


class Rules:
    """The keep and avoid entries edits are held to: the request's brief
    with what this message adds (and without what it takes back), and the
    message, for its exceptions."""

    def __init__(
        self, brief: Brief | None, update: dict[str, Any] | None, message: str
    ):
        update = update or {}
        dropped = {tuple(wording.content(t)) for t in update.get("drop") or []}

        def texts(key: str) -> list[str]:
            have = [i.text for i in getattr(brief, key)] if brief else []
            have += [n["text"] for n in update.get(key) or []]
            return [
                t
                for t in dict.fromkeys(have)
                if wording.content(t) and tuple(wording.content(t)) not in dropped
            ]

        self.keep = texts("keep")
        self.avoid = texts("avoid")
        self.message = message
        #: What this message alone asks to keep and avoid.
        self.latest = Rules(None, update, message) if brief else self

    def __bool__(self) -> bool:
        return bool(self.keep or self.avoid)

    def asked(self, text: str, cues: frozenset[str]) -> bool | None:
        """Whether the message names ``text`` in a clause with one of
        ``cues`` (True) or without (False), its last such clause deciding;
        None when it doesn't name it. A tag without words (``:3``,
        ``2023``) is named only as it is written."""
        want = wording.tag_words(text)
        found = None
        if not want:
            written = {text.strip().lower(), text.strip().lower().replace("_", " ")}
            named = "|".join(re.escape(w) for w in written if w)
            if not named:
                return None
            as_is = re.compile(rf"(?<!\S)[\"'(]?(?:{named})(?=[\"')]?[.,;!?]*(?:\s|$))")
            for clause in re.split(
                r"[,\n]+|[.;!?]\s|\s(?:but|though|while)\s", self.message.lower()
            ):
                if as_is.search(clause):
                    found = bool(cues & set(wording.tokens(clause)))
            return found
        for clause in wording.clauses(self.message):
            if want <= set(wording.content(clause)):
                found = bool(cues & set(wording.tokens(clause)))
        return found

    def allows_avoid_exception(self) -> bool:
        return any(self.asked(text, AGAINST) is False for text in self.avoid)

    def avoided(self, tag: str) -> str | None:
        """The avoid entry adding ``tag`` goes against: every word of it in
        the tag (a variant counts), unless the message asks for it."""
        words = wording.tag_words(tag)
        for t in self.avoid:
            if set(wording.content(t)) <= words and self.asked(t, AGAINST) is not False:
                return t
        return None

    def kept(self, tag: str) -> str | None:
        """The keep entry removing ``tag`` goes against, unless the message
        asks to change it."""
        words = wording.tag_words(tag)
        for t in self.keep:
            want = set(wording.content(t))
            if (want <= words or (words and words <= want)) and not self.asked(
                t, TOUCH
            ):
                return t
        return None


def check(
    changes: list[dict[str, str]], rules: Rules | None
) -> tuple[list[dict[str, str]], list[tuple[dict[str, str], str]]]:
    """``changes`` held to the ``rules``: those kept, and those taken out
    with why (``the brief avoids umbrella``)."""
    if not rules:
        return changes, []
    kept, out = [], []
    for c in changes:
        before, after = c.get("before") or "", c.get("after") or ""
        k = rules.kept(before) if before else None
        hit = f"the brief keeps {k}" if k else None
        if not hit and after and (a := rules.avoided(after)):
            hit = f"the brief avoids {a}"
        if hit:
            out.append((c, hit))
        else:
            kept.append(c)
    return kept, out
