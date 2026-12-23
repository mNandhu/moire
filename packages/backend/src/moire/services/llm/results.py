"""What the user's comparisons show, in the app's own words. A small model
asked what a trial taught makes up reasons, calls one success a rule or
argues against the user's own preference, whatever its instructions say: so
the facts are worded here and are the reply."""

from __future__ import annotations

import re

from ..generate import recipe_diff
from ..tags.names import canonical_name, display_tag
from . import brief as brief_mod
from .brief import Comparison, TrialChange

_THIS = (
    r"(?:(?:(?:it|that|this|the|both|these|those|our|my) )?(?:\w+ )?"
    r"(?:trials?|tests?|tries|try|change|swap|edit|comparison|one)|it|that|this)"
)
_GOOD = r"(?:better|worse|good|bad|any good|worth it)"
_ASKS = re.compile(
    rf"\bwhat (?:did|has) {_THIS} (?:really |actually )?(?:teach|taught|tell|told|show|"
    r"shown|prove[dn]?)\b"
    rf"|\bwhat (?:do|does) {_THIS} (?:teach|prove|tell us|tell me)\b"
    r"|\bwhat (?:did|do|have|can) (?:we|i|you) (?:actually |really )?(?:learn(?:ed|t)?|"
    r"conclude[d]?)\b"
    r"|\bwhat (?:do|can|did|have) (?:we|i) (?:know|say|found|find)(?: now| so far|\W*$)"
    r"|\bwhat (?:we|i|you)(?:['’]ve| have)? learn(?:ed|t)\b"
    r"|\bwhat['’]?s the (?:verdict|conclusion|result|takeaway)\b"
    r"|\bwhere (?:do|are) we (?:stand|at)\b"
    rf"|\bhow did {_THIS} (?:go|do|turn out|work out)\b"
    rf"|\bdid {_THIS} (?:really |actually |even )?(?:work|help|do anything|do something|"
    r"change anything|make (?:it|a difference|any difference|things))\b"
    rf"|\b(?:what|which (?:one|change|tag|part|of them|of the changes))(?: exactly| actually)? "
    rf"(?:made|makes) (?:{_THIS}|#\d+) (?:look )?(?:so |much )?(?:better|worse|good|bad|work)\b"
    rf"|\bwhy (?:is|was|did|does) (?:{_THIS}|#\d+)(?: \w+){{0,3}} (?:better|worse|work|fail)\w*\b"
    rf"|^\W*(?:so |ok |and )*(?:is|was) (?:{_THIS}|#\d+) (?:\w+ )?{_GOOD}(?: than [^?]+)?\W*$"
    r"|\bwhich (?:one|of (?:the|these|those) (?:two|both)|of them|image|version|do|did|should)\b"
    r".*\b(?:keep|better|like[ds]?|prefer(?:red)?|use|pick|choose|won|win)\b"
    r"|\b(?:does|did|do) (?:it|that|this|these|they) (?:really |actually )?prove\b"
    r"|\b(?:is|was) (?:it|that|this) (?:really |actually )?(?:proof|conclusive)\b"
    r"|\b(?:is|are|was|were) [^?.!]{1,60}\b(?:worth keeping|worth it|worth using)\b"
    r"|\bshould (?:i|we) keep\b",
    re.I,
)
#: A question about something else that shares the words.
_NEXT = re.compile(r"\b(?:next|instead|ideas?|suggest\w*)\b", re.I)
_VIEWING = re.compile(r"\bViewing (#\d+)")


def _sentence(message: str) -> str | None:
    for s in re.findall(r"[^.!?\n]+[.!?]*", message):
        if _ASKS.search(s) and not _NEXT.search(s):
            return s
    return None


def _name(term: str) -> str:
    """A term as a sentence says it: its weight in words."""
    name = recipe_diff.term_name(term)
    weight = term[len(name) + 1 :]
    return display_tag(name) + (f" at {weight}" if weight else "")


def change_text(c: TrialChange) -> str:
    """``adding rim light``, ``motion blur swapped for speed lines``."""
    if c.after == "(withheld)":
        return "a change the sensitivity filter hides"
    label = recipe_diff.LABELS.get(c.field, c.field)
    where = "" if c.field == "prompt" else f" ({label.lower()})"
    if c.field in recipe_diff.SCALARS:
        named = label if c.field == "cfg" else label.lower()
        if c.field == "workflow":
            return "a different workflow"
        return f"{named} {c.before} → {c.after}"
    if c.field == "character":
        old, new = (
            x and f"the character {display_tag(x)}" for x in (c.before, c.after)
        )
        return (
            f"adding {new}"
            if not old
            else f"removing {old}"
            if not new
            else f"{old} swapped for {display_tag(c.after or '')}"
        )
    if c.before is None:
        return f"adding {_name(c.after or '')}{where}"
    if c.after is None:
        return f"removing {_name(c.before)}{where}"
    if recipe_diff.term_name(c.before) == recipe_diff.term_name(c.after):
        weight = c.after[len(recipe_diff.term_name(c.after)) + 1 :] or "1"
        return f"{display_tag(recipe_diff.term_name(c.after))} set to {weight}{where}"
    return f"{_name(c.before)} swapped for {_name(c.after)}{where}"


def _why_not(c: Comparison) -> list[str]:
    """Why it isn't a clean trial, but for the number of changes."""
    out = []
    for reason in c.reasons:
        if reason.endswith("changes at once"):
            continue
        if reason == "different seed":
            out.append("a different seed")
        elif reason == "different workflow graph":
            out.append("a different workflow")
        elif reason == "output position unknown":
            if "different seed" not in c.reasons:
                out.append("maybe another image of its batch")
        elif reason == "different output in its batch":
            out.append("another image of its batch")
        else:
            out.append("missing recipe details")
    return list(dict.fromkeys(out))


def _and(items: list[str]) -> str:
    return " and ".join(x for x in (", ".join(items[:-1]), items[-1]) if x)


def _is_trial(c: Comparison) -> bool:
    return {c.first_role, c.second_role} == {"baseline", "trial"}


def _sides(c: Comparison) -> tuple[str, str]:
    """The baseline's and the trial image's numbers."""
    return (c.first, c.second) if c.first_role == "baseline" else (c.second, c.first)


def _liked(c: Comparison) -> str:
    if c.preference in ("first", "second"):
        return f"You like {c.first if c.preference == 'first' else c.second} more."
    if c.preference == "both":
        return "You like both."
    if c.preference == "neither":
        return "You like neither."
    if c.preference == "split":
        got = {"first": c.first, "second": c.second}
        parts = [
            f"the {a} of {got.get(side, side)}"
            for a, side in list(c.aspects.items())[:6]
        ]
        return f"You like {_and(parts)}." if parts else ""
    return ""


_EFFECT = {
    "better": "better",
    "worse": "worse",
    "unchanged": "no different",
    "mixed": "better in part and worse in part",
}


def one(c: Comparison) -> str:
    """What one comparison shows. Pure."""
    liked = _liked(c)
    if not _is_trial(c) or c.level == "preference":
        return f"{liked} That's your taste; it wasn't a trial, so it doesn't show what caused it.".strip()
    base, trial = _sides(c)
    n, why = len(c.changes), _why_not(c)
    change = change_text(c.changes[0]) if n == 1 else ""
    about = f" on {c.aspect}" if c.aspect else ""
    verdict = {
        "better": f"the change{'s' * (n > 1)} made it better{about}",
        "worse": f"the change{'s' * (n > 1)} made it worse{about}",
        "unchanged": f"you saw no difference{about} between {base} and {trial}",
        "mixed": f"the change{'s' * (n > 1)} made it better in part and worse in part{about}",
        None: "",
    }[c.effect]
    if c.effect and c.effect != "unchanged":
        verdict = f"you said {verdict}"
    against = (c.effect == "worse" and _preferred(c) == trial) or (
        c.effect == "better" and _preferred(c) == base
    )
    out = [liked] if liked else []
    if against:
        out = [f"{liked[:-1]}, but {verdict}."]
    elif verdict:
        out.append(verdict[:1].upper() + verdict[1:] + ".")
    if c.level == "none" or not n:
        out.append(
            "Nothing in the recipe changed"
            + (f", apart from {_and(why)}" if why else "")
            + ", so this says nothing about any tag or setting."
        )
        return " ".join(out)
    if n > 1:
        out.append(
            f"{n} things changed at once"
            + (f", along with {_and(why)}" if why else "")
            + ", so there's no telling which did it. To find out, change one of them at a "
            "time and keep the seed."
        )
        return " ".join(out)
    if why:
        out.append(
            f"The one change was {change}, but there was also {_and(why)}, so "
            f"that isn't conclusive. Run it again with {base}'s seed to be sure."
            if "a different seed" in why
            else f"The one change was {change}, but there was also {_and(why)}, so that isn't conclusive."
        )
        return " ".join(out)
    only = f"The only change was {change}, with the same seed"
    if c.effect == "better":
        out.append(
            f"{only}. A good sign, but one try is only a lead: see if it holds on another seed."
        )
    elif c.effect == "worse":
        out.append(f"{only}. It's one try, so it may still work on another seed.")
        if against:
            out.append(
                f"So keep {trial} if you go by the look, or go back to {base} if you "
                "still want what the change was for."
            )
    elif c.effect == "unchanged":
        out.append(
            f"{only}. That doesn't show whether it works: a stronger form of the same "
            "change, on the same seed, would tell more."
        )
    elif c.effect == "mixed":
        out.append(f"{only}, so both sides of that likely come from it.")
    else:
        out.append(
            f"{only}, so it's likely what you noticed. That's one try and your taste, "
            "not proof that it works."
        )
    return " ".join(out)


def _preferred(c: Comparison) -> str | None:
    return {"first": c.first, "second": c.second}.get(c.preference or "")


def _clean(c: Comparison) -> bool:
    return c.level == "change"


def _key(c: Comparison) -> tuple:
    """What makes two trials tries of the same thing: as
    trials.observations groups them, but for the evidence's level."""
    changes = sorted((x.field, x.before or "", x.after or "") for x in c.changes)
    return (c.checkpoint, c.workflow, c.aspect or "", *changes)


def _per_trial(cs: list[Comparison]) -> list[Comparison]:
    """``cs`` with the outputs of one batch as one trial: its latest
    judgment, mixed when they disagree."""
    out: dict[object, Comparison] = {}
    for i, c in enumerate(cs):
        key = c.trial if c.trial and _is_trial(c) else i
        before = out.pop(key, None)
        if before and before.effect and before.effect != c.effect:
            c = c.model_copy(update={"effect": "mixed" if c.effect else before.effect})
        out[key] = c
    return list(out.values())


def _again(tries: list[Comparison]) -> str:
    """Several tries of the same change, the same-seed ones counting for
    more. Pure."""
    change = change_text(tries[0].changes[0])
    said = [
        f"{_EFFECT[c.effect]} in {_sides(c)[1]} "
        + (
            "(same seed)"
            if _clean(c)
            else f"({_and(_why_not(c)) or 'not a clean trial'})"
        )
        for c in tries
        if c.effect
    ]
    out = f"{change[:1].upper()}{change[1:]}: {_and(said)}."
    clean = {c.effect for c in tries if _clean(c)}
    every = {c.effect for c in tries}
    if len(every) == 1:
        return out + f" The same result {len(said)} times: a stronger lead."
    if clean == {"better"}:
        return out + (
            " The same-seed try counts for more, so it's worth keeping for now; one more "
            "same-seed try would settle it."
        )
    if clean == {"worse"}:
        return out + " The same-seed try counts for more, so I'd leave it out for now."
    return out + " That doesn't agree, so it isn't settled: try it on a few more seeds."


def several(cs: list[Comparison]) -> str:
    """What ``cs`` show together, oldest first. Pure."""
    lines, groups = [], {}
    for c in cs:
        groups.setdefault(_key(c) if len(c.changes) == 1 else id(c), []).append(c)
    single = False
    for tries in groups.values():
        c = tries[-1]
        rated = [x for x in tries if x.effect]
        if len(rated) > 1:
            lines.append(_again(rated))
            continue
        c = rated[0] if rated else c
        if not _is_trial(c) or not c.effect:
            lines.append(_liked(c))
            continue
        what = (
            change_text(c.changes[0])
            if len(c.changes) == 1
            else f"{len(c.changes)} changes at once"
            if c.changes
            else "the same recipe again"
        )
        note = _why_not(c)
        single = single or _clean(c)
        lines.append(
            f"{what[:1].upper()}{what[1:]}: {_EFFECT[c.effect]} in {_sides(c)[1]}"
            + (f", with {_and(note)}" if note else "")
            + "."
        )
    if single:
        lines.append("One try each is a lead to check, not a rule.")
    return " ".join(x for x in lines if x)


#: A sentence beside the question that asks for nothing.
_NOTHING_ELSE = re.compile(
    r"^\W*(?:(?:please )?(?:don['’]?t|do not) (?:change|edit|modify)\b.*"
    r"|(?:ok|okay|hmm+|so|thanks|nice|well|great|no|yes)\b(?:\W+\w+){0,2})\W*$",
    re.I,
)


#: What asks for an edit beside the question, in the same sentence.
_WANTS = re.compile(
    r"\b(?:add|remove|replace|swap|change|set|make|give|try|write|put|drop|include|apply|"
    r"turn|use|generate|create|show|suggest|then|also|but)\b",
    re.I,
)


def nothing_else(sentence: str) -> bool:
    """Whether a sentence beside a question asks for nothing itself."""
    return bool(_NOTHING_ELSE.match(sentence))


def wants_edit(text: str) -> bool:
    """Whether what is left of a sentence asks for an edit too."""
    return bool(_WANTS.search(text))


def only_asks(message: str) -> bool:
    """Whether ``message`` asks what the comparisons show and nothing more."""
    return all(
        (_ASKS.search(s) and not wants_edit(_ASKS.sub(" ", s))) or nothing_else(s)
        for s in re.findall(r"[^.!?\n]+[.!?]*", message)
        if s.strip()
    )


def said(brief: brief_mod.Brief | None, message: str, conversation: str = "") -> str:
    """The app's answer to a ``message`` asking what the comparisons show;
    "" when it doesn't ask that, or asks of an image not compared."""
    asked = _sentence(message)
    if brief is None or not brief.comparisons or asked is None:
        return ""
    # A pair judged again on this branch counts once, its latest.
    latest = {tuple(sorted((c.first, c.second))): c for c in brief.comparisons}
    cs = [
        c for c in brief.comparisons if latest[tuple(sorted((c.first, c.second)))] is c
    ]
    labels = set(re.findall(r"#\d+", message))
    if labels:
        cs = [c for c in cs if labels & {c.first, c.second}]
        both = [c for c in cs if labels >= {c.first, c.second}]
        cs = both or cs
        if not cs or not labels <= {x for c in cs for x in (c.first, c.second)}:
            return ""
    words = set(brief_mod.content(asked))
    named = [
        c
        for c in cs
        if any(
            (w := brief_mod.tag_words(canonical_name(recipe_diff.term_name(x))))
            and w <= words
            for ch in c.changes
            for x in (ch.before, ch.after)
            if x
        )
    ]
    if named:
        return _short(named)
    if re.search(
        r"\b(?:so far|have we|did we|do we|we know|all (?:of )?(?:them|this))\b",
        asked,
        re.I,
    ):
        return _short(cs)
    if re.search(r"\bkeep\b|\bworth\b", asked, re.I) and not re.search(
        rf"\b(?:{_THIS}|which|them|both|#\d+)\b", asked, re.I
    ):
        return ""  # Something the trials didn't change.
    last = cs[-1]
    viewing = _VIEWING.search(conversation.rpartition("Now:")[2])
    if viewing and not labels and viewing[1] not in (last.first, last.second):
        return ""
    return one(last)


def _short(cs: list[Comparison]) -> str:
    cs = _per_trial(cs)
    return one(cs[0]) if len(cs) == 1 else several(cs)
