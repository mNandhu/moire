"""How strongly a tag comes out: a message about it, and the edit it makes.

The model answers with an operation (:data:`FIELD`: a tag, up / down / reset /
a number); the tag it means, the value and the limits are worked out here, and
come back as the before and after sides every other edit has. It is asked for
only beside a request that is about strength (:func:`about`), so any other
edit reads what it always did. Pure, but for :func:`support`.
"""

from __future__ import annotations

import re
from collections.abc import Collection
from dataclasses import dataclass, field, replace
from typing import Any

from . import wording, brief as brief_mod
from .open_suggestion import Draft, OpenSuggestion
from ..generate.prompt_edit import weighed
from ..metadata.prompt_parse import prompt_pieces
from ..tags.names import canonical_name, display_tag

#: One step up or down, and how far steps go; a number the user names may go
#: further, as far as ``NAMED``.
STEP = 0.1
STEPS = (0.5, 1.5)
NAMED = (0.1, 2.0)
SIDES = ("prompt", "negative")
WAYS = ("up", "down", "reset")

#: The answer's field.
KEY = "weights"
FIELD = {
    "type": "array",
    "items": {
        "type": "object",
        "properties": {
            "tag": {"type": "string"},
            "in": {"type": "string", "enum": list(SIDES)},
            "to": {"type": "string", "enum": [*WAYS, "number"]},
            "number": {"type": "number"},
        },
        "required": ["tag", "in", "to", "number"],
        "additionalProperties": False,
    },
}

_NUMBER = re.compile(r"(?<![\w.])\d*\.?\d+(?![\w]|\.\d)")
#: A difference named: "by 0.2", "by 20%", "20% stronger".
_BY = re.compile(
    r"\bby\s+(?P<n>\d*\.?\d+)\s*(?P<share>%|percent\b)?"
    r"|(?<![\w.])(?P<m>\d*\.?\d+)\s*(?:%|percent)\s+"
    r"(?=(?:more|less|stronger|weaker|higher|lower|up|down)\b)",
    re.I,
)
#: Which way it goes, by the word nearest before it (or right after).
_TOWARD = re.compile(
    r"\b(?:(?P<down>reduc\w*|lower\w*|decreas\w*|drop\w*|cut|down|less|weaken|weaker"
    r"|ease|soften|back)"
    r"|(?P<up>rais\w*|increas\w*|boost\w*|bump\w*|up|more|higher|strengthen|stronger|add))\b",
    re.I,
)
#: A share as a value: "to 80%".
_SHARE = re.compile(r"\b(?:to|at)\s+(\d*\.?\d+)\s*(?:%|percent\b)", re.I)
#: A tag with its qualifier, as a prompt would have to escape it.
_QUALIFIED = re.compile(r"[^,():]+(?:\([^,():]+\))+")
_NOT = r"(?:(?:is|does|did|are|was|were|wo|ca)n['’]?t|(?:is|does|did|are|was|were) not)"
#: What a message about a tag's strength says.
_CUE = re.compile(
    r"\b(?:barely|hardly|scarcely|faint\w*|subtler?|weak\w*|strong\w*|strength\w*"
    r"|intens\w+|emphas\w+|weight\w*|prominent|overpower\w*|overwhelm\w*|dominat\w+"
    r"|too (?:much|little)|not enough|ton(?:e|ed|ing)\b.{0,30}\b(?:down|up)"
    r"|(?:turn|dial|crank|bump)\b.{0,30}\b(?:up|down)|boost\w*|reduce"
    r"|ease (?:off|up|back)|dial back|stands? out|tak\w+ over|bit much"
    r"|increase|decrease|back to (?:normal|default|1)|normal (?:again|level)"
    rf"|(?:{_NOT}|not|never)\s+(?:\w+\s+)?(?:visible|noticeable|com\w+ (?:through|out))"
    rf"|{_NOT}\s+(?:\w+\s+)?show\w*|not show\w* up"
    r"|can(?:['’]?t|not)\s+(?:\w+\s+)?see|to \d*\.?\d+"
    r"|(?:lower|raise|drop|bump|cut)\b.{0,30}\bby \d*\.?\d+)\b",
    re.I,
)
#: One that finds a tag too strong, or wants less of it.
_STRONG = re.compile(
    r"\b(?:too (?:much|strong|intense|prominent|heavy)|bit much|tak(?:es|ing) over"
    r"|dominat\w+|overpower\w*|overwhelm\w*|weaker|less|reduce|decrease"
    r"|(?:tone|turn|dial)\b.{0,30}\bdown|ease (?:off|back)|dial back)\b",
    re.I,
)
#: One that finds it too weak, or wants more of it.
_WEAK = re.compile(
    r"\b(?:barely|hardly|scarcely|too (?:weak|faint|subtle|little)|not enough"
    r"|stronger|more|boost|increase|(?:turn|dial|crank|bump)\b.{0,30}\bup"
    rf"|{_NOT}\s+(?:\w+\s+)?(?:show\w*|visible|noticeable|com\w+ (?:through|out))"
    r"|can(?:['’]?t|not)\s+(?:\w+\s+)?see)\b",
    re.I,
)
#: Words that turn either round: "not too strong", "I want the fog to dominate".
_TURNED = re.compile(
    r"\b(?:not|never|no longer|without|want|let|make|should|could|\w+n['’]t)\b", re.I
)


#: Words before a tag that say how strongly it is wanted, not another thing.
_MORE_OF = frozenset(
    "heavy heavier thick thicker dense denser strong stronger more very".split()
)
_LESS_OF = frozenset("light lighter faint fainter slight subtle subtler less".split())


def intensified(name: str, tags: Collection[str]) -> tuple[str, str] | None:
    """The one of ``tags`` that ``name`` is with such words before it, and
    which way they weigh it: ``heavy_fog`` is ``fog``, up. Pure."""
    words, less = canonical_name(name).lower().split("_"), False
    for i, word in enumerate(words[:-1]):
        if word not in _MORE_OF and word not in _LESS_OF:
            return None
        less = less or word in _LESS_OF
        tag = "_".join(words[i + 1 :])
        if tag in tags:
            return tag, "down" if less else "up"
    return None


def _leaning(clause: str) -> str | None:
    """Which way a clause plainly asks for, None when it could be either."""
    strong, weak = _STRONG.search(clause), _WEAK.search(clause)
    if bool(strong) == bool(weak):
        return None
    if strong and _TURNED.search(clause):
        return None
    return "down" if strong else "up"


#: One with no tag named beside it, for what was just spoken of.
_STRENGTH = re.compile(
    r"\b(?:weight|emphasis|too (?:weak|strong)"
    r"|(?:it|that|this|them)\b.{0,20}\b(?:stronger|weaker))\b",
    re.I,
)
#: More of something there; more of a thing that is counted ("more trees") is
#: a matter of how many.
_MORE = re.compile(
    r"\b(?:more|less)\s+(?!(?:\w+\s+)?(?!(?:is|was|has|this|as)\b)\w+(?<![su])s\b)((?:\w+\s+){0,2}\w+)",
    re.I,
)
_NORMAL = re.compile(r"\b(?:normal|default|reset|usual|unweighted)\b", re.I)


async def support(
    workflow: str | None, checkpoint: str | None
) -> dict[str, str | None]:
    """Why a weight on each side would do nothing in the ``workflow``, None
    where it is read or that can't be told."""
    # Imported here: generate imports this package's auto-check.
    from ..generate import generators_store, prompt_weights

    gen = await generators_store.load_generator(workflow) if workflow else None
    if gen is None:
        return dict.fromkeys(SIDES)
    return {
        side: prompt_weights.unread(gen["graph"], gen["slots"], slot, checkpoint)
        for side, slot in zip(SIDES, ("positive", "negative"))
    }


def _show(weight: float) -> str:
    return f"{weight:g}"


def _sentence(text: str) -> str:
    return text[:1].upper() + text[1:] + "."


def of(change: dict[str, str]) -> str:
    """``fog to 1.1`` for a change of a tag's weight alone; "" for any other."""
    before, after = (prompt_pieces(change[k]) for k in ("before", "after"))
    if len(before) != 1 or len(after) != 1 or before[0][0] != after[0][0]:
        return ""
    return f"{display_tag(after[0][0])} to {_show(round(after[0][2], 3))}"


@dataclass
class Weighed:
    """What an answer's operations came to."""

    #: Before and after sides, of the prompt and of the negative prompt.
    prompt: list[dict[str, str]] = field(default_factory=list)
    negative: list[dict[str, str]] = field(default_factory=list)
    #: Sentences for the reply: what was left as it is, and why.
    said: list[str] = field(default_factory=list)
    #: The same for the trace: (operation, why).
    left: list[tuple[Any, str]] = field(default_factory=list)
    #: Whether one went less far than was asked.
    capped: bool = False

    def named(self) -> list[dict[str, str]]:
        """The changes as edits of a tag that stays, by its bare name."""
        return [
            {"before": n, "after": n}
            for c in [*self.prompt, *self.negative]
            for n in [prompt_pieces(c["before"])[0][0]]
        ]


@dataclass(frozen=True)
class WeightAsk:
    """One message about strength, over the prompt it is sent with."""

    text: str
    current: str
    tags: list[str]
    #: The negative prompt's own words, and every tag it has (a preset's too).
    negative: str
    negative_tags: list[str]
    layers: str
    locks: tuple[str, ...] = ()
    #: Why each side's weights would do nothing (:func:`support`).
    unread: dict[str, str | None] = field(default_factory=dict)
    #: The tags the message names, per side.
    named: dict[str, list[str]] = field(default_factory=dict)
    #: Which way it plainly asks for, of a tag it names: a small model can take
    #: "dominates" for up.
    leans: dict[str, str] = field(default_factory=dict)

    def on(self, draft: Draft) -> WeightAsk:
        """The same message over the user's own ``draft``."""
        return replace(
            self,
            current=draft.current,
            tags=draft.tags,
            negative=draft.negative,
            negative_tags=draft.negative_tags,
        )

    def weights(self, side: str) -> dict[str, list[float]]:
        """``tag -> weights`` of the tags that can be weighed on a side."""
        out: dict[str, list[float]] = {}
        for name, kind, weight in prompt_pieces(
            self.current if side == "prompt" else self.negative
        ):
            if kind == "tag" and (side == "negative" or name in self.tags):
                out.setdefault(name, []).append(round(weight, 3))
        return out

    def note(self, chat: bool) -> str:
        """What the model is told, beside the request."""
        reply = "reply" if chat else "reason"
        whys = {w for w in self.unread.values() if w}
        if whys and all(self.unread.get(s) for s in self.sides()):
            return (
                "The request may be about how strongly a tag comes out, which is its "
                f"weight. No weight can be set here: {self.unread[self.sides()[0]]}. "
                f"Leave {KEY} empty and say that in {reply}. When a real tag would show "
                "more of it, or less, offer that tag with changes."
            )
        now = [
            f"{display_tag(name)}{' (negative)' if side == 'negative' else ''} "
            + " and ".join(map(_show, have))
            for side in SIDES
            for name, have in self.weights(side).items()
            if name in self.named.get(side, ()) or any(w != 1 for w in have)
        ]
        lines = [
            "How strongly a tag comes out is its weight. When the request finds "
            "something the prompt already has a tag for too weak or too strong, or asks "
            f"for more or less of it, that is no edit of changes: no other form of the tag, "
            f"no light or framing to bring it out. Return it in {KEY}, "
            "as {tag, in, to, number}. tag is the tag as the prompt has it, in is prompt or "
            "negative, and to is up when it barely shows or more is wanted, down when it "
            "is too strong or less is wanted, reset for back to normal, or number when the "
            "user names a value, which goes in number (0 otherwise). One tag, unless they name several. The app works "
            f"out the value: never write a weight in changes or guess one in {reply}. "
            "Something the prompt has no tag for is added with changes, and a request "
            f"to add, remove or swap something leaves {KEY} empty."
        ]
        if now:
            lines.append("Weights now (1 is normal): " + ", ".join(now[:12]) + ".")
        for name, have in self.weights("prompt").items():
            if name in self.named.get("prompt", ()) and len(have) == 1:
                for end, way in (
                    (have[0] >= STEPS[1], "up"),
                    (have[0] <= STEPS[0], "down"),
                ):
                    if end:
                        lines.append(
                            f"{display_tag(name)} is at {_show(have[0])}, as far {way} "
                            f"as it goes: asked for {'more' if way == 'up' else 'less'}, "
                            f"say so in {reply} and offer another tag that shows it."
                        )
        return " ".join(lines)

    def sides(self) -> list[str]:
        """The sides the message may be about."""
        return [s for s in SIDES if self.named.get(s)] or ["prompt"]

    def resolve(
        self,
        ops: Any,
        changes: list[dict[str, str]],
        rules: brief_mod.Rules | None = None,
    ) -> Weighed:
        """An answer's operations as changes, beside the other ``changes`` it
        proposes: a tag those take out has no weight to set."""
        out = Weighed()
        touched = {c["before"] for c in changes if c["before"]}
        done: set[tuple[str, str]] = set()
        named = {n for names in self.named.values() for n in names}
        for op in ops if isinstance(ops, list) else []:
            if not isinstance(op, dict):
                continue
            side = op.get("in") if op.get("in") in SIDES else "prompt"
            name, at = _tag(op)
            if not name and str(op.get("tag") or "").strip():
                why = "I couldn't tell which tag's weight to change"
                if _sentence(why) not in out.said:
                    out.said.append(_sentence(why))
                out.left.append((op, why))
            if not name or (side, name) in done:
                continue
            if done and not {n for _, n in done} | {name} <= named:
                out.left.append((op, "one tag at a time"))
                continue
            done.add((side, name))
            why = self._held(name, side, touched)
            old = None if why else self._occurrence(name, side, at, op)
            if not why and old is None:
                why = (
                    f"it is in the {_place(side)} more than once, so I can't tell which"
                )
            if not why:
                new, note = self._value(name, op, old)
                if new is None:
                    out.said.append(
                        _sentence(f"{display_tag(name)} stays at {_show(old)}: {note}")
                    )
                    out.left.append((op, note))
                    continue
                why = self._against(name, side, new > old, named, rules)
            if why:
                out.said.append(
                    _sentence(f"I left the weight of {display_tag(name)}: {why}")
                )
                out.left.append((op, why))
                continue
            if note:
                out.capped = True
                out.said.append(
                    _sentence(f"{display_tag(name)} goes to {_show(new)}, {note}")
                )
            getattr(out, side).append(
                {"before": weighed(name, old), "after": weighed(name, new)}
            )
        return out

    def _held(self, name: str, side: str, touched: set[str]) -> str | None:
        """Why a tag's weight is not to be set, whatever to."""
        if self.unread.get(side):
            return self.unread[side]
        if side == "prompt" and name in touched:
            return "it is taken out here"
        locked = {
            k.lower().removeprefix("tag:") for k in self.locks if k.startswith("tag:")
        }
        if side.capitalize() in self.locks or display_tag(name).lower() in locked:
            return "it is locked"
        if name in self.weights(side):
            return None
        if side == "negative" and name in self.negative_tags:
            return "it comes from the negative preset"
        for line in self.layers.splitlines():
            label, _, held = line.partition(":")
            if side == "prompt" and name in {n for n, _, _ in prompt_pieces(held)}:
                return f"it comes from the {label.strip()} layer"
        return f"it is not in the {_place(side)}"

    def _occurrence(self, name: str, side: str, said: float, op: dict) -> float | None:
        """The weight of the one meant; None when that can't be told."""
        have = self.weights(side)[name]
        if len(have) == 1:
            return have[0]
        if self._way(name, op)[0] == "reset":
            # The one that isn't at normal.
            off = [w for w in have if w != 1]
            return off[0] if len(off) == 1 else None
        return said if have.count(round(said, 3)) == 1 else None

    def _way(self, name: str, op: dict, old: float = 1) -> tuple[str, float | None]:
        """Which way an operation goes, and the value when it is one: one the
        message names counts whatever the way beside it. "by": it names the
        difference, None when it can't be told which way."""
        way = str(op.get("to") or "").strip().lower()
        if way in ("up", "down"):
            way = self.leans.get(name, way)
        number = 0.0
        for said in (way, op.get("number")):
            try:
                number = float(said)
                break
            except (TypeError, ValueError):
                continue
        if way != "reset" and (by := self._by(name, number, old, way)):
            return by
        for m in _SHARE.finditer(self.text):
            if abs(number) in (float(m[1]), float(m[1]) / 100):
                number = float(m[1]) / 100
        # The weight it has now, named beside a way: said to tell which.
        if number and (way not in WAYS or (number != old and self._names(number, old))):
            return "number", number
        if way not in WAYS and _NORMAL.search(self.text):
            way = "reset"
        return way, None

    def _by(
        self, name: str, number: float, old: float, way: str
    ) -> tuple[str, float | None] | None:
        """The value the message names as a difference from ``old``. The
        direction is its own word's, then the model's."""
        found = list(_BY.finditer(self.text))
        # The only one, of the only tag: it is meant, whatever came with it.
        only = len(found) == 1 and [n for s in self.named.values() for n in s] == [name]
        for m in found:
            said = float(m["n"] or m["m"])
            share = bool(m["share"] or m["m"])
            by = old * said / 100 if share else said
            fits = [said, by, *([said / 100] if share else [])]
            near = [w for w in (old + by, old - by) if abs(number - w) < 1e-6]
            if (
                not only
                and not near
                and not any(abs(abs(number) - f) < 1e-6 for f in fits)
            ):
                continue
            words = [*_TOWARD.finditer(self.text[: m.start()])][-1:]
            after = _TOWARD.match(self.text[m.end() :].lstrip())
            told = (after if m["m"] or not words else None) or (words or [None])[0]
            if told:
                down = bool(told["down"])
            elif way in ("up", "down"):
                down = way == "down"
            elif number < 0 or near:
                down = number < old
            else:
                return "by", None
            return "by", round(old + (-by if down else by), 3)
        return None

    def _value(self, name: str, op: dict, old: float) -> tuple[float | None, str]:
        """The weight an operation means for a tag at ``old``, None to leave
        it, and what the reply has to say of it."""
        way, asked = self._way(name, op, old)
        if asked is not None:
            if way == "by" or self._names(asked, old):
                new = min(max(asked, NAMED[0]), NAMED[1])
                if new == old:
                    return None, "that is what it is already"
                held = (
                    ""
                    if new == asked
                    else f"the {'most' if asked > new else 'least'} I set"
                )
                return round(new, 3), held
            # A number of the model's own: the way it points, one step.
            way = (
                "reset"
                if asked == 1 and _NORMAL.search(self.text)
                else "up"
                if asked > old
                else "down"
            )
            if asked == old:
                return None, "that is what it is already"
        if way == "reset":
            return (1.0, "") if old != 1 else (None, "that is normal already")
        if way not in WAYS:
            return None, "I couldn't tell which way to change it"
        low, high = STEPS
        if old >= high if way == "up" else old <= low:
            return None, f"that is as far {way} as a step goes"
        new = old + (STEP if way == "up" else -STEP)
        return round(min(max(new, low), high), 3), ""

    def _names(self, asked: float, old: float) -> bool:
        """Whether the message says the number, or how far it is from ``old``."""
        said = [
            float(m[0])
            / (100 if re.match(r"\s*(?:%|percent)", self.text[m.end() :]) else 1)
            for m in _NUMBER.finditer(self.text)
        ]
        return any(
            abs(n - asked) < 1e-6 or abs(n - abs(asked - old)) < 1e-6 for n in said
        )

    def _against(self, name, side, up, named, rules) -> str | None:
        """The brief entry a tag the message doesn't name goes against."""
        if not rules or name in named:
            return None
        if up == (side == "prompt"):
            entry, verb = rules.avoided(name), "avoids"
        else:
            entry, verb = rules.kept(name), "keeps"
        return f"the brief {verb} {entry}" if entry else None

    def unsaid(self, reply: str) -> list[str]:
        """What an answer that changes nothing leaves out: that no weight can
        be set in this workflow; nothing when it says so."""
        why = self.unread.get(self.sides()[0])
        if not why or not self.named or re.search(r"\bweight", reply, re.I):
            return []
        return [_sentence(why)]


def _tag(op: dict) -> tuple[str, float]:
    """The tag an operation names and the weight it has there; "" when it
    reads as none, or as several."""
    said = str(op.get("tag") or "").replace("\\", "").strip()
    if _QUALIFIED.fullmatch(said):
        # "fate (series)": as text of a prompt it would be two.
        return canonical_name(said), 1.0
    pieces = prompt_pieces(str(op.get("tag") or ""))
    return (pieces[0][0], pieces[0][2]) if len(pieces) == 1 else ("", 1.0)


def _place(side: str) -> str:
    return "prompt" if side == "prompt" else "negative prompt"


def about(
    text: str,
    current: str,
    tags: list[str],
    negative: str,
    negative_tags: list[str],
    layers: str,
    locks: tuple[str, ...] = (),
    open: OpenSuggestion | None = None,
) -> WeightAsk | None:
    """The message ``text`` as one about how strongly a tag comes out, when it
    reads as one: it says so of a tag there, or of what was just spoken of."""
    asked = WeightAsk(text, current, tags, negative, negative_tags, layers, locks)
    have = {side: list(asked.weights(side)) for side in SIDES}
    have["negative"] += [t for t in negative_tags if t not in have["negative"]]
    # What the open suggestion only just added and is too much goes: that is
    # an edit of the suggestion.
    fresh = {
        canonical_name(n)
        for c in (open.on if open else [])
        if c.after and not c.before
        for n, _, _ in prompt_pieces(c.after)
    }
    named: dict[str, list[str]] = {side: [] for side in SIDES}
    leans: dict[str, set[str | None]] = {}
    strength = False
    for clause in re.split(r"[.!?;](?:\s|$)|\n|\bbut\b", text):
        words = set(wording.content(clause))
        cue = _CUE.search(clause)
        near = {w for m in _MORE.finditer(clause) for w in wording.content(m[1])}
        strength = strength or bool(_STRENGTH.search(clause))
        if not (cue or near):
            continue
        for side in SIDES:
            whole, part = [], []
            for tag in have[side]:
                mine = wording.tag_words(tag)
                hit = words if cue else near
                if tag in fresh and cue and cue[0].lower() == "too much":
                    continue
                if mine and mine <= hit:
                    whole.append(tag)
                elif mine & hit:
                    part.append(tag)
            named[side] += [t for t in whole or part if t not in named[side]]
            for tag in whole or part:
                leans.setdefault(tag, set()).add(_leaning(clause))
    if not any(named.values()) and not strength:
        return None
    return replace(
        asked,
        named={s: n for s, n in named.items() if n},
        leans={
            t: way for t, ways in leans.items() if len(ways) == 1 for way in ways if way
        },
    )


def opened(schema: dict[str, Any]) -> dict[str, Any]:
    """An edit's ``schema`` with the operations, decided before the changes."""
    properties: dict[str, Any] = {}
    for key, value in schema["properties"].items():
        if key == "changes":
            properties[KEY] = FIELD
        properties[key] = value
    return {**schema, "properties": properties, "required": [KEY, *schema["required"]]}


#: The answer's shape for a server that takes no schema.
HINT = f'"{KEY}":[{{"tag":"...","in":"prompt","to":"up","number":0}}],'
