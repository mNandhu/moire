"""The words of an edit's reply held to what was really changed: a claim the
validated edits don't bear out is left out. No model call here.
"""

from __future__ import annotations

import re

from ..tags import sensitivity_filter
from ..tags.names import display_tag
from . import wording, weights


def varied(facet: str, changes: list[dict[str, str]]) -> str:
    """What an open-ended edit's option changes, for the chat: "A different
    pose: sitting, hands on lap."."""
    new = [display_tag(c["after"]) for c in changes if c["after"]]
    reply = f"A different {facet}: {', '.join(new)}." if new else ""
    return reply if sensitivity_filter.text_allowed(reply) else ""


def direct_edit(text: str) -> bool:
    """Commands, including corrections following a sentence. Advice is not a command."""
    return bool(
        re.search(
            r"(?:^|[.!;?]\s+)(?:(?:and|also|then|now|please|let['’]s|can you|could you),? )*"
            r"(?:add|remove|replace|swap|change|set|include|drop|apply)\s+",
            text.strip(),
            re.I,
        )
    )


#: Wording that promises what an edit does ("this should", "it'll").
_EFFECT = re.compile(
    r"\b(?:should|will|would|help\w*|make[sd]?|making)\b|['’]ll\b", re.I
)

#: A sentence that says an edit was made or is on its way.
_CLAIM = re.compile(
    r"\b(?:i|we)(?:'ve|’ve| have|'ll|’ll| will)?\s+(?:also\s+|just\s+|now\s+)?"
    r"(?:add|remov|replac|swap|chang|includ|introduc|put|set|switch|brought|bring|"
    r"incorporat|insert|drop|exclud|us(?:e|ed|ing)\b)\w*"
    r"|^(?:added|removed|replaced|swapped|changed|included|introduced|excluded)\b",
    re.I,
)

#: A sentence that says the change is done, a return to an earlier recipe
#: included ("I've reverted the prompt", "we're back to the baseline"): the
#: past or perfect only, never what could be done ("I add").
_DONE = re.compile(
    r"\bI(?:['’]ve| have)?\s+(?:also\s+|just\s+|now\s+|already\s+)?"
    r"(?:reverted|restored|rolled|went back|gone back|returned|added|removed|replaced|"
    r"swapped|switched|updated|adjusted|undid|undone|reset)\b"
    r"|\b(?:we['’]re|we are|it['’]s|you['’]re)\s+(?:now\s+)?back\s+(?:to|at|on)\b"
    r"|^(?:reverted|restored|rolled back)\b",
    re.I,
)

#: One that promises it: true only beside the edits that do it.
PROMISED = re.compile(
    r"\bI(?:['’]ll| will|['’]m going to| am going to)\s+(?:also\s+|just\s+|now\s+)?"
    r"(?:revert|restore|undo|roll back|go back|bring|put|return|reset|add|remove|"
    r"replace|swap|change|switch|update|adjust)\b",
    re.I,
)

#: What just before the subject makes it a question, an offer or a
#: condition: "should I add", "what if I swapped", "how about we add".
_OPEN = re.compile(
    r"\b(?:should|shall|can|could|would|will|may|might|must|do|does|did|have|had|"
    r"if|whether|unless|until|once|when|before|after|about|suppose)\s+$",
    re.I,
)
#: A claim of what is already done, or only of what could be.
_PRESENT = re.compile(
    r"(?:i|we)(?:['’]ll| will)?\s+(?:also\s+|just\s+|now\s+)?"
    r"(?:add|remove|replace|swap|change|include|introduce|put|set|switch|bring|"
    r"incorporate|insert|drop|exclude|use)$",
    re.I,
)


def states(pattern: re.Pattern[str], sentence: str) -> bool:
    """Whether ``sentence`` states what ``pattern`` finds, rather than asks,
    offers or supposes it. A question still states what its own words say
    is done ("I've added fog, does that work?")."""
    asks = sentence.rstrip(" \"')*").endswith("?")
    return any(
        not _OPEN.search(sentence[: m.start()])
        and not (asks and _PRESENT.fullmatch(m[0]))
        for m in pattern.finditer(sentence)
    )


#: One that says so of a tag's weight, or that it is on its way.
WEIGHED = re.compile(
    r"\bI(?:['’]ve| have|['’]ll| will)?\s+(?:also\s+|just\s+|now\s+)?(?:increas|rais|"
    r"boost|strengthen|lower|reduc|decreas|weaken|set|put|turn|bump|ton(?:e|ing)|push|"
    r"dial|crank|reset|brought|bring)\w*"
    r"|^(?:increased|raised|boosted|lowered|reduced|reset)\b",
    re.I,
)


def says_done(reply: str, pattern: re.Pattern[str] = _DONE) -> bool:
    return any(states(pattern, x) for x in re.split(r"(?<=[.!?])\s+", reply.strip()))


def mentions(sentence: str, tag: str) -> bool:
    words = wording.tag_words(tag)
    return bool(words) and words <= set(wording.content(sentence))


def _listed(names: list[str], most: int = 4) -> str:
    """``fog, rain and dusk``, or ``fog, rain, dusk and 5 more``. Pure."""
    if len(names) > most:
        names = [*names[: most - 1], f"{len(names) - most + 1} more"]
    return " and ".join(x for x in (", ".join(names[:-1]), names[-1]) if x)


def suggested(changes: list[dict[str, str]], negative: list[dict[str, str]]) -> str:
    """The reply from the validated edits alone, for when the model's own
    words can't be trusted to match them; "" when there are none. Pure."""
    show = display_tag
    groups = {
        "add": [show(c["after"]) for c in changes if not c["before"]],
        "swap": [
            f"{show(c['before'])} for {show(c['after'])}"
            for c in changes
            if c["before"] and c["after"] and not weights.of(c)
        ],
        "set": [w for c in [*changes, *negative] if (w := weights.of(c))],
        "take out": [show(c["before"]) for c in changes if not c["after"]],
        "keep out": [show(c["after"]) for c in negative if not c["before"]],
    }
    said = [f"{verb} {_listed(names)}" for verb, names in groups.items() if names]
    return "I'd " + ", and ".join(said) + "." if said else ""


def reconciled(
    reply: str,
    proposed: list[str],
    kept: list[dict[str, str]],
    negative: list[dict[str, str]],
    held: dict[str, str],
    cast_changed: bool = False,
    nothing: str = "Nothing was changed.",
    spelled: dict[str, set[str]] | None = None,
    failed: bool = False,
) -> str:
    """The reply made to agree with what survived: a sentence about a
    ``proposed`` tag that didn't survive goes (unless it is about one that
    did too), and so does one that claims an edit when none survived, or
    one claiming an edit unrelated to every surviving one. Why ``held``
    tags (tag: why) were left out is said after it: always for the brief,
    else when the reply spoke of them. ``spelled``: the names the model
    used for a tag validation read as another (``street_light`` for
    lamppost), which speak of it too. ``failed``: edits were proposed and
    none survived: the reply leads with ``nothing`` and keeps only its
    questions, whatever its wording claims."""
    surviving = {c["after"] for c in [*kept, *negative] if c.get("after")}
    touched = surviving | {c["before"] for c in kept if c.get("before")}
    # A tag as the reply may name it: its own spelling or the model's.
    named = touched | {n for t in touched for n in (spelled or {}).get(t, ())}

    def covered(t: str) -> bool:
        """A surviving tag carries the gist of ``t`` (neon_sign for an
        unknown dim_neon_signs)."""
        mine = wording.tag_words(t)
        return any(
            wording.tag_words(s) and wording.tag_words(s) <= mine for s in surviving
        )

    gone = [t for t in dict.fromkeys(proposed) if t not in surviving and not covered(t)]
    words = set().union(*(wording.tag_words(t) for t in named)) if named else set()
    any_edit = bool(touched) or cast_changed
    sentences = [x for x in re.split(r"(?<=[.!?])\s+", reply.strip()) if x]
    out = []
    false_claim = False
    for sentence in sentences:
        about_gone = any(mentions(sentence, t) for t in gone)
        about_kept = any(mentions(sentence, t) for t in named)
        claim = states(_CLAIM, sentence)
        # Nothing changed, and it says a change is done: the reply leads
        # with the truth, so what follows can't pass for it.
        if not any_edit and (states(_DONE, sentence) or states(PROMISED, sentence)):
            false_claim = True
            continue
        # A claim about a tag that didn't survive goes, whatever else it
        # names; another sentence only when it names nothing that survived.
        if about_gone and (claim or not about_kept):
            continue
        if claim and not any_edit:
            continue
        if (
            claim
            and touched
            and not cast_changed
            and not words & set(wording.content(sentence))
        ):
            continue
        out.append(sentence)
    # Why each was left out: always for the brief or when nothing
    # survived, else when the reply spoke of it.
    said = [
        f"{display_tag(t)} ({why})"
        for t, why in held.items()
        if why.startswith("the brief")
        or (t in gone and ((failed and not any_edit) or mentions(reply, t)))
    ]
    if failed and not any_edit:
        # Its questions and what it sees stay; a sentence promising what
        # the edits would do goes with them.
        out = [
            nothing,
            *(x for x in out if x.rstrip().endswith("?") or not _EFFECT.search(x)),
        ]
    elif false_claim and out and not gone:
        out = [nothing, *out]
    text = " ".join(out)
    if not text and (len(out) < len(sentences) or gone or held):
        # Nothing of the reply is left: what survived speaks for itself.
        text = "Here is what I'd change." if any_edit else nothing
    if said:
        text += " Left out: " + ", ".join(said) + "."
    return text.strip()
