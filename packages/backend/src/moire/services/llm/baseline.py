"""Going back to the baseline in a chat, and mixing it with a trial: seeing that the message asks for
it, and the whole way back worked out and worded here. A model copies long
edits badly and says it reverted when it didn't, so it only does what else
the message asks for, on the prompt already put back."""

from __future__ import annotations

import re
from collections.abc import Callable, Collection, Iterable
from dataclasses import dataclass, field
from typing import Any

from ..generate import recipe_diff
from ..tags.names import canonical_name, display_tag
from . import brief as brief_mod
from .open_suggestion import Change, merged, weighed, weights_of
from .vocab import prompt_pieces

Pair = dict[str, str]

#: Names for the baseline a request to go back uses.
_NAMED = r"(?:the |my |our )?(?:baseline|original|#\d+)"
#: And those that are it only as far as the trials show (:func:`asks_back`).
_FIRST = r"(?:the )?(?:very )?first (?:one|image|picture|version|prompt)"
_OLD = r"(?:the )?(?:old|older|previous|earlier) (?:one|image|picture|version|prompt)"
_WAS = r"(?:to )?(?:how|the way|what) it was(?: before)?"
_GO = (
    r"(?:(?:go|going|get|take (?:it|me|us)|bring it|put it|switch|change it|roll(?: it)?)"
    r" (?:all the way )?back to|return(?: it)? to|revert(?: it)?(?: back)? to|"
    r"restore|reset(?: it)? to|start (?:again|over) from)"
)
_USE = r"(?:use|take|keep|go with|stick with|bring back)"
_AGAIN = r"(?: (?:again|instead|back))?"
# The whole of it: "the baseline's framing" asks for one part.
_END = (
    r"(?=\s*(?:$|[.,;!?)]|\b(?:and|but|with|without|except|then|please|now|again|"
    r"instead|first|for)\b))"
)
_BACK = re.compile(
    rf"\b{_GO} {_NAMED}(?: (?:prompt|recipe|version|image|setup|one))?{_END}", re.I
)
_BACK_FIRST = re.compile(rf"\b(?:{_GO}|{_USE}) {_FIRST}{_AGAIN}{_END}", re.I)
#: What undoes the last change, whatever it was.
_UNDO = re.compile(
    rf"\b(?:{_GO}|{_USE}) {_OLD}{_AGAIN}{_END}"
    rf"|\b(?:put|change|switch|roll) (?:it|that|this|everything) back"
    rf"(?: {_WAS})?{_END}"
    rf"|\b(?:go|back) {_WAS}{_END}|\bgo back {_WAS}{_END}"
    rf"|^\s*(?:\w+[, ]+)?(?:please )?go back{_END}"
    rf"|\b(?:undo|revert)(?: (?:it|that|this|all(?: of)? that|the (?:last )?changes?))?"
    rf"(?: back)?{_END}",
    re.I,
)
#: "The old one was better, use that again."
_THAT = re.compile(rf"\b{_USE} (?:that|it)(?: one)? (?:again|instead){_END}", re.I)
_NOT_BACK = re.compile(
    r"\b(?:don['’]?t|do not|not|never|no need|rather than|instead of|without|should|"
    r"would|before)\b",
    re.I,
)
#: Asking about it, not for it: "explain how to go back".
_ABOUT = re.compile(
    r"\b(?:how|explain|tell me|what happens|ways? to|can i|do i|did i|did you|you can|"
    r"i can|able to|tried to|button|thinking (?:of|about))\b",
    re.I,
)
#: A condition holds for the whole sentence ("if it's worse, go back to ...").
_CONDITION = re.compile(r"\b(?:if|when|unless|until)\b", re.I)


def _found(message: str, pattern: re.Pattern[str]) -> re.Match[str] | None:
    """Where ``message`` tells the assistant what ``pattern`` finds: an
    instruction, not a question about it or a refusal."""
    for s in re.finditer(r"[^.!?\n]+[.!?]*", message):
        sentence = s[0]
        m = pattern.search(message, s.start(), s.end())
        if not m:
            continue
        head = message[s.start() : m.start()]
        if _CONDITION.search(head):
            continue
        # The words against it in its own clause: "that's not working, go
        # back to the baseline" is still one.
        clause = re.split(r"[,;:]|\b(?:so|but|and)\b", head)[-1]
        if _NOT_BACK.search(clause) or _ABOUT.search(clause):
            continue
        polite = re.match(r"\s*(?:please |can you|could you|will you)", sentence, re.I)
        if sentence.rstrip().endswith("?") and not polite:
            continue
        return m
    return None


@dataclass(frozen=True)
class Draft:
    """The user's draft as the request has it."""

    current: str
    #: The editable tags of ``current``.
    tags: Collection[str] = ()
    negative: str = ""
    characters: Collection[str] = ()
    #: What the user locked: a section ("Prompt") or a tag ("tag:blue eyes").
    locks: Collection[str] = ()

    def locked(self, name: str) -> bool:
        said = name.lower().replace("_", " ").strip()
        return f"tag:{said}" in self.locks


def _one_trial_away(brief: brief_mod.Brief, draft: Draft) -> bool:
    """Whether ``draft`` differs from the baseline only by what the latest
    comparison's trial changed: undoing the last change is then going back
    to the baseline, and takes nothing the user did since."""
    last = brief.comparisons[-1] if brief.comparisons else None
    if last is None or {last.first_role, last.second_role} != {"baseline", "trial"}:
        return False

    def names(terms: Iterable[str | None]) -> set[str]:
        return {canonical_name(recipe_diff.term_name(x)) for x in terms if x}

    def within(field: str, apart: Iterable[str]) -> bool:
        changed = [
            x for c in last.changes if c.field == field for x in (c.before, c.after)
        ]
        return names(apart) <= names(changed)

    def apart(a: str | None, b: str) -> set[str]:
        return set(recipe_diff.terms(a)) ^ set(recipe_diff.terms(b))

    cast, negative = brief.baseline_characters, brief.baseline_negative
    return (
        bool(last.changes)
        and within("prompt", apart(brief.baseline_prompt, draft.current))
        and (negative is None or within("negative", apart(negative, draft.negative)))
        and (cast is None or within("character", set(cast) ^ set(draft.characters)))
    )


def asks_back(
    message: str, brief: brief_mod.Brief, draft: Draft | None = None
) -> re.Match[str] | None:
    """Where ``message`` tells the assistant to go back to the whole
    baseline: named, by its number, as "the first one" when it is the first
    image compared, or (with the ``draft``) as an undo when the trial is all
    that came since.
    None for a part of it ("the baseline's framing") or another image."""
    m = _found(message, _BACK)
    if m:
        named = re.findall(r"#\d+", m[0])
        return m if not named or brief.baseline in named else None
    m = _found(message, _BACK_FIRST)
    if m:
        first = brief.comparisons[0].first if brief.comparisons else None
        return m if brief.baseline in ("#1", first) else None
    m = _found(message, _UNDO)
    if not m and re.search(rf"\b(?:{_OLD}|{_FIRST})\b", message, re.I):
        m = _found(message, _THAT)
    return m if m and draft and _one_trial_away(brief, draft) else None


#: What only says how it went, beside a request to go back.
_REMARK = re.compile(
    r"\b(?:worse|better|bad|badly|wrong|off|fail\w*|work\w*|like|liked|love|hate|"
    r"prefer\w*|nah|nope|no|ok|okay|hmm+|yeah|yes|ugh|thanks|thank you|please|"
    r"sorry|both|neither)\b",
    re.I,
)
_ASKS_MORE = re.compile(
    r"\?|\b(?:add|remove|replace|swap|change|set|include|drop|apply|make|try|give|put|"
    r"use|turn|more|less|why|what|how|which|then|also|instead)\b",
    re.I,
)
#: What holds a part of it back, in the way :meth:`Restore.excepting` reads.
_EXCEPT = re.compile(r"^\s*(?:and |but |just )*(?:keep|leave|without|except)\b", re.I)


def rest_of(message: str, m: re.Match[str]) -> str:
    """What ``message`` asks beside going back (``m``): "" when the rest only
    says how it went or what to leave out of it. Unsure, it is the rest."""
    left = []
    for part in (message[: m.start()], message[m.end() :]):
        for clause in re.split(
            r"[.;!\n]+|(?<=\?)|,|\s+(?=(?:but|and|then|without|except)\b)", part
        ):
            text = re.sub(
                r"^\s*(?:and|but|so|then|please|now|again|instead)\b|"
                r"\b(?:so|and|then|please|let['’]s|can you|could you|will you|just|now|"
                r"again|instead)\s*$",
                "",
                clause or "",
                flags=re.I,
            ).strip(" ,.;:!)")
            if not text or not brief_mod.content(text) or _EXCEPT.match(clause):
                continue
            if _REMARK.search(text) and not _ASKS_MORE.search(text):
                continue
            left.append(clause.strip())
    # By itself, as a message says it: "add fog", not "and add fog".
    return re.sub(
        r"^(?:(?:and|but|so|then|also|now)\s+)+", "", ", ".join(left), flags=re.I
    )


def _held_back(message: str, m: re.Match[str]) -> str:
    """The clauses of ``message`` that hold a part of the way back (``m``)
    off ("but keep the rain"): not what it says of how it went, nor the
    request's own words (``on_back`` isn't named by "go back")."""
    text = message[: m.start()] + "." + message[m.end() :]
    clauses = re.split(
        r"[.;!?,\n]+|\s+(?=(?:but|and|then|without|except)\b)", text, flags=re.I
    )
    return ". ".join(c for c in clauses if _EXCEPT.match(c))


def _pieces(text: str) -> tuple[dict[str, list[float]], list[str]]:
    """A prompt's tags (name -> the weight of each time it is there) and its
    free text."""
    tags: dict[str, list[float]] = {}
    prose = []
    for name, kind, weight in prompt_pieces(text):
        if kind == "tag":
            tags.setdefault(name, []).append(round(weight, 3))
        else:
            prose.append(name)
    return tags, prose


def _copies(name: str, weights: list[float]) -> str:
    return ", ".join(weighed(name, w) for w in weights)


def many(change: Pair) -> bool:
    """Whether ``change`` sets how often one tag is there."""
    return any(len(prompt_pieces(change[k])) > 1 for k in ("before", "after"))


@dataclass
class Way:
    """Edits of one text (``current``) the app works out itself."""

    current: str
    #: Held back by the message, and by a lock, as the reply names them.
    kept: list[str] = field(default_factory=list)
    locked: list[str] = field(default_factory=list)
    #: Free text an edit can't put back as it was.
    left: list[str] = field(default_factory=list)
    changes: list[Pair] = field(default_factory=list)

    @classmethod
    def back(
        cls,
        base: str,
        current: str,
        said: brief_mod.Rules,
        fixed: Collection[str] = (),
        locked: Callable[[str], bool] = lambda _: False,
    ) -> Way:
        """Back to ``base``, less what the message (``said``) and a lock hold
        back. ``fixed``: tags of ``current`` no edit reaches (scheduled
        ones)."""
        out = cls(current)
        old, old_prose = _pieces(base)
        now, now_prose = _pieces(current)

        def held(name: str, cues: frozenset[str], keeps: bool) -> bool:
            if said.asked(name, cues) is not keeps:
                return False
            out.kept.append(name)
            return True

        for name in now:
            if name in old:
                if said.asked(name, brief_mod.AGAINST) is not True:
                    continue
            if locked(name):
                out.locked.append(name)
            elif name in fixed:
                out.left.append(name)
            elif not held(name, brief_mod.TOUCH, False):
                out.changes.append({"before": name, "after": ""})
        for name, weights in old.items():
            was = now.get(name)
            if said.asked(name, brief_mod.AGAINST) is True:
                continue
            if locked(name):
                if sorted(was or []) != sorted(weights):
                    out.locked.append(name)
            elif was is None:
                out.changes += [
                    {"before": "", "after": weighed(name, w)} for w in weights
                ]
            elif sorted(was) != sorted(weights):
                if name in fixed:
                    out.left.append(name)
                elif said.asked(name, brief_mod.TOUCH) is None:
                    out.changes.append(
                        {"before": _copies(name, was), "after": _copies(name, weights)}
                    )
        for text in now_prose:
            if text not in old_prose:
                out.changes.append({"before": text, "after": ""})
        for text in old_prose:
            if text not in now_prose:
                # Added as a tag is, which would respell these.
                if re.search(r"[()\\_]", text):
                    out.left.append(text[:60])
                else:
                    out.changes.append({"before": "", "after": text})
        # One tag for another goes where the old one was.
        if len(out.changes) == 2:
            gone, new = out.changes
            if (
                not gone["after"]
                and not new["before"]
                and now.get(gone["before"]) == [1]
                and old.get(new["after"]) == [1]
            ):
                out.changes = [{"before": gone["before"], "after": new["after"]}]
        return out

    @property
    def text(self) -> str:
        """The text with the edits made, for what else is asked of it."""
        gone = {n for c in self.changes for n, _, _ in prompt_pieces(c["before"])}
        tags, prose = _pieces(self.current)
        return ", ".join(
            [
                *(_copies(n, w) for n, w in tags.items() if n not in gone),
                *(p for p in prose if p not in gone),
                *(c["after"] for c in self.changes if c["after"]),
            ]
        )

    def with_edits(self, edits: list[Pair], text: str | None = None) -> list[Pair]:
        """These followed by ``edits`` of the text they give, as changes of
        the current one."""
        if not edits:
            return self.changes
        sets = [c for c in self.changes if many(c)]
        on = [Change(field="Prompt", **c) for c in self.changes if not many(c)]
        return sets + merged(
            on, edits, weights_of(self.current), weights_of(text or self.text)
        )


@dataclass
class Restore:
    """Going back to the baseline ``label``: the way back of the prompt, the
    negative prompt and the characters, and what else the message asks."""

    label: str
    prompt: Way
    negative: Way | None
    characters: list[str]
    cast_back: bool
    rest: str
    #: Its seed and settings can be brought back with the comparison's own
    #: button.
    compared: bool = False
    #: The parts a lock holds whole.
    locked: list[str] = field(default_factory=list)
    #: Nothing but the request to go back: no wish to note in the brief.
    bare: bool = False
    #: What the comparisons show, when the rest only asked that.
    also: str = ""

    def said(self) -> str:
        """The reply, in the app's words: only what these edits do."""
        parts = [
            *(["prompt"] if self.prompt.changes else []),
            *(["negative prompt"] if self.negative and self.negative.changes else []),
            *(["characters"] if self.cast_back else []),
        ]
        ways = [w for w in (self.prompt, self.negative) if w]
        stay = [display_tag(t) for w in ways for t in w.locked]
        if not parts and (self.locked or stay):
            out = f"Nothing changed on the way back to {self.label}."
        elif not parts:
            out = f"The prompt is already {self.label}'s."
        else:
            joined = " and ".join(x for x in (", ".join(parts[:-1]), parts[-1]) if x)
            out = f"Back to {self.label}'s {joined}."
        if self.locked:
            out += f" Locked, so left as it is: {', '.join(self.locked)}."
        if stay:
            out += f" Locked, so left as they are: {', '.join(stay[:6])}."
        kept = [display_tag(t) for w in ways for t in w.kept]
        if kept:
            out += f" I kept {', '.join(kept)}, as you asked."
        left = [display_tag(t) for w in ways for t in w.left]
        if left:
            out += f" These need changing by hand: {', '.join(left[:6])}."
        if self.negative is None:
            out += " Its negative prompt isn't known, so yours stays."
        if self.compared:
            out += (
                " Seed and settings stay as they are; Back to baseline on the "
                "comparison brings those back too."
            )
        return out

    def note(self) -> str:
        """For the model, beside the request, when it asks for more."""
        return (
            f"The app has already put the prompt back to the baseline {self.label}'s: the "
            "prompt above is that one. Do only the rest of the request, as changes of "
            f'it: "{self.rest}". Don\'t say anything in reply about going back: the app '
            "says that itself."
        )

    def variant(self, v: dict[str, Any]) -> dict[str, Any]:
        """An answer ``v`` about the prompt gone back, as one about the
        current: the way back first, in the changes and the reply."""
        reply = " ".join(
            s
            for s in re.split(r"(?<=[.!?])\s+", (v.get("reply") or "").strip())
            if s and not _OF_BACK.search(s)
        )
        negative = v.get("negative") or []
        return {
            **v,
            "changes": self.prompt.with_edits(v.get("changes") or []),
            "negative": self.negative.with_edits(negative)
            if self.negative
            else negative,
            "reply": " ".join(x for x in (self.said(), reply) if x),
        }


#: A sentence of the model's about the way back, which the app words.
_OF_BACK = re.compile(
    r"\b(?:baseline|revert\w*|restor\w*|undo|undid|undone|locked tag|"
    r"back to|nothing was changed|suggested edits could)\b",
    re.I,
)


def restore(
    brief: brief_mod.Brief | None,
    message: str,
    draft: Draft,
    pending: bool = False,
) -> Restore | None:
    """The way back from ``draft`` to ``brief``'s baseline when ``message``
    asks for it; None when it doesn't or its prompt isn't known.
    ``pending``: a suggestion is open, so an "undo that" is about it."""
    if brief is None or not brief.baseline or not (brief.baseline_prompt or "").strip():
        return None
    m = asks_back(message, brief, None if pending else draft)
    if m is None:
        return None
    said = brief_mod.Rules(None, None, _held_back(message, m))
    editable = {canonical_name(t) for t in draft.tags}
    whole = []
    way = Way(draft.current)
    if "Prompt" in draft.locks:
        whole.append("the prompt")
    else:
        way = Way.back(
            brief.baseline_prompt,
            draft.current,
            said,
            {t for t in _pieces(draft.current)[0] if t not in editable},
            draft.locked,
        )
    negative = None
    if "Negative" in draft.locks:
        whole.append("the negative prompt")
        negative = Way(draft.negative)
    elif brief.baseline_negative is not None:
        negative = Way.back(
            brief.baseline_negative, draft.negative, said, locked=draft.locked
        )
    was = list(draft.characters)
    cast = was
    if brief.baseline_characters is not None and "Characters" in draft.locks:
        if was != brief.baseline_characters:
            whole.append("the characters")
    elif brief.baseline_characters is not None:
        cast = [
            c
            for c in brief.baseline_characters
            if said.asked(c, brief_mod.AGAINST) is not True
            and (c in was or not draft.locked(c))
        ]
        cast += [
            c
            for c in was
            if c not in cast
            and (draft.locked(c) or said.asked(c, brief_mod.TOUCH) is False)
        ]
    return Restore(
        label=" ".join(brief.baseline.split()),
        prompt=way,
        negative=negative,
        characters=cast,
        cast_back=cast != was,
        rest=rest_of(message, m),
        compared=bool(brief.comparisons),
        locked=whole,
        bare=not brief_mod.content(message[: m.start()] + " " + message[m.end() :]),
    )


# Mixing two images, each aspect from the one the user preferred it in.

_BOTH = (
    r"(?:(?:the |these |those )?(?:two|both)(?: of (?:them|these|those))?|them|these|"
    r"those|#\d+ (?:and|with|&|\+) #\d+)(?: (?:images?|pictures?|versions?|prompts?))?"
)
# The two images as a whole: "mix the two colors in her dress" isn't it.
_MIX = re.compile(
    rf"\b(?:mix|combine|blend|merge) {_BOTH}(?: together)?(?=\s*(?::|\Z))"
    rf"|\b(?:mix|combine|blend|merge) {_BOTH}(?: together)?{_END}"
    rf"|\b(?:take |use |keep )?(?:the )?best (?:parts )?of (?:both|each|the two){_END}",
    re.I,
)
_ANOTHER = re.compile(
    r"^\W*(?:and |then |so |now |let['’]s )*(?:try|make|do|give me|show me)?\s*"
    r"(?:it|(?:another|a new|a|one more) (?:version|one|take|try|image))\W*$",
    re.I,
)
#: The words a tag of an aspect has, beside its part of the scene.
_LIGHT = re.compile(
    r"light|glow|shadow|shade|bokeh|flare|contrast|dark|bright|chiaroscuro|sunset|"
    r"sunrise|sunshine|sunny|twilight|dusk|dawn|silhouette|luminous|lit(?:_|$)"
)
_FRAMING = re.compile(
    r"shot(?:_|$)|angle|view|portrait|close-?up|full_body|upper_body|from_|perspective|"
    r"composition|(?:^|_)focus|centered|zoom|foreshortening"
)
_MOOD = re.compile(
    r"mood|atmospher|gloom|cozy|colou?rs?(?:_|$)|tone|theme|mist|fog|haze|dream|"
    r"melanchol|seren|calm|dramatic|eerie|warm|cold|vibrant|pastel|monochrome"
)
_ASPECTS = {
    "light": ({"lighting"}, _LIGHT),
    "lighting": ({"lighting"}, _LIGHT),
    "framing": (set(), _FRAMING),
    "composition": (set(), _FRAMING),
    "mood": ({"expression"}, _MOOD),
}


def of_aspect(tag: str, aspect: str, section: Callable[[str], str]) -> bool:
    """Whether ``tag`` is about ``aspect`` (light, framing, mood, or one the
    user named: a part of the scene or a word of the tag)."""
    name = canonical_name(tag).lower()
    key = aspect.strip().lower()
    if key in _ASPECTS:
        parts, words = _ASPECTS[key]
        return section(name) in parts or bool(words.search(name))
    words = brief_mod.tag_words(key)
    part = section(name)
    return part.lower() == key or bool(words & (brief_mod.tag_words(name) | {part}))


@dataclass
class Mix:
    """The two compared images' prompts mixed, each aspect of the split from
    the image it was preferred in."""

    prompt: Way
    characters: list[str]
    #: (aspect, image, its tags), and the aspects whose tags don't differ.
    taken: list[tuple[str, str, list[str]]]
    same: list[str]
    rest: str
    negative: Way | None = None
    bare: bool = False
    #: What the comparisons show, when the rest only asked that.
    also: str = ""

    def said(self) -> str:
        out = []
        for aspect, label, tags in self.taken:
            named = ", ".join(display_tag(t) for t in tags)
            out.append(
                f"{aspect[:1].upper()}{aspect[1:]} from {label}"
                + (f": {named}." if named else ", so its tags stay out.")
            )
        if self.same:
            out.append(
                f"No tag for {' or '.join(self.same)} differs between the two, so that "
                "came from the rest of the prompt or chance."
            )
        way = self.prompt
        if way.locked or way.left:
            stay = ", ".join(display_tag(t) for t in [*way.locked, *way.left])
            out.append(f"Left as they are, for you to change by hand: {stay}.")
        elif not way.changes:
            out.append("The prompt already has it that way.")
        return " ".join(out)

    def note(self) -> str:
        return (
            "The app has already mixed the two images' prompts as the user judged them: "
            "the prompt above is that one. Do only the rest of the request, as changes "
            f'of it: "{self.rest}". Leave the mixing out of reply: the app says it.'
        )

    def variant(self, v: dict[str, Any]) -> dict[str, Any]:
        return {
            **v,
            "changes": self.prompt.with_edits(v.get("changes") or []),
            "reply": " ".join(x for x in (self.said(), v.get("reply") or "") if x),
        }


def mix(
    brief: brief_mod.Brief | None,
    message: str,
    draft: Draft,
    section: Callable[[str], str],
) -> Mix | None:
    """The mix ``message`` asks for of the two images last compared, split by
    aspect; None when it doesn't, or when none of their tags differ in what
    was split."""
    last = brief.comparisons[-1] if brief and brief.comparisons else None
    m = _found(message, _MIX)
    if (
        m is None
        or last is None
        or last.preference != "split"
        or {last.first_role, last.second_role} != {"baseline", "trial"}
        or "Prompt" in draft.locks
    ):
        return None
    labels = set(re.findall(r"#\d+", message))
    if labels and labels != {last.first, last.second}:
        return None
    now, _ = _pieces(draft.current)
    way, taken, same = Way(draft.current), [], []
    #: Each tag's weight in the mix, None to leave it out: the first aspect
    #: that names it decides, and what one wants outlasts what it drops.
    wish: dict[str, float | None] = {}
    for aspect, side in last.aspects.items():
        if side not in ("first", "second"):
            continue
        role = last.first_role if side == "first" else last.second_role
        label = last.first if side == "first" else last.second
        want, drop = ("before", "after") if role == "baseline" else ("after", "before")
        mine: dict[str, float | None] = {}
        drops, touched = [], False
        for c in last.changes:
            sides = {k: getattr(c, k) for k in ("before", "after")}
            if c.field != "prompt" or not any(
                x and of_aspect(recipe_diff.term_name(x), aspect, section)
                for x in sides.values()
            ):
                continue
            touched = True
            if term := sides[want]:
                name = recipe_diff.term_name(term)
                mine[canonical_name(name)] = float(term[len(name) + 1 :] or 1)
            if term := sides[drop]:
                drops.append(canonical_name(recipe_diff.term_name(term)))
        if touched:
            taken.append((aspect, label, list(mine)))
        else:
            same.append(aspect)
        for name, weight in {**dict.fromkeys(drops), **mine}.items():
            wish.setdefault(name, weight)
    if not taken:
        return None
    editable = {canonical_name(t) for t in draft.tags}
    for name, weight in wish.items():
        was = now.get(name)
        if was == (None if weight is None else [weight]):
            continue
        if draft.locked(name):
            way.locked.append(name)
        elif was and name not in editable:
            way.left.append(name)
        else:
            way.changes.append(
                {
                    "before": _copies(name, was)
                    if was and weight
                    else name
                    if was
                    else "",
                    "after": weighed(name, weight) if weight is not None else "",
                }
            )
    rest = rest_of(message, m)
    if _ANOTHER.match(rest):
        rest = ""
    return Mix(way, list(draft.characters), taken, same, rest)
