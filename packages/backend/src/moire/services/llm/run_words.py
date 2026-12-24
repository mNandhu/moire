"""What the app says to a chat message that asks for a calibration or for
tests: where to start one. A chat turn never starts a run (only its own
Start does, with a budget the user set), and a model asked to run tests says
that it has: so the answer is worded here. Pure.
"""

from __future__ import annotations

import re

from . import results

EXPERIMENT = (
    "Start one from the menu on Queue. It tries one change at a time towards "
    "what you ask for, within the images and time you allow."
)
CALIBRATE = (
    "Calibrate is in the checkpoint's profile. It makes the same image with "
    "different settings, and you pick the best one."
)

_CALIBRATE = re.compile(
    r"\b(?:re-?)?calibrat(?:e|es|ing|ions?)\b(?! (?:chart|card|target|pattern))", re.I
)
_TESTS = re.compile(
    r"\b(?:run|do|start|try|make|queue|launch|set up|kick off|perform|conduct"
    r"|carry out)(?:ning|ing)?\b(?:\s+[\w'’-]+){0,4}?"
    r"\s+(?:tests|test|experiments?|trials|sweeps?)\b(?! (?:pattern|image|tube|card))"
    r"|\bexperiment(?:ing)?\s+(?:with|on|until|for me|by yourself|a (?:bit|little))\b"
    r"|\b(?:test|try)(?:ing)?\s+(?:out\s+)?(?:a few|some|several|different|various"
    r"|a couple of|a bunch of)\s+(?:\w+\s+){0,2}"
    r"(?:cfg|steps|step counts?|samplers?|schedulers?|settings|weights|values"
    r"|variations|changes)\b",
    re.I,
)
#: Tests of what a calibration tries.
_SETTINGS = re.compile(
    r"\b(?:cfg|steps|step counts?|samplers?|schedulers?|settings|checkpoints?)\b", re.I
)
_NOT = re.compile(
    r"\b(?:don['’]?t|do not|without|no need|never|stop|not)\b[^,;]*$", re.I
)
#: What may stand before it in the same clause when the app is asked: "can you",
#: "you could", "should I". Anything else ("a scientist running tests") is what
#: an image shows, or a question for the model.
_LEAD = re.compile(
    r"(?:\W|\b(?:ok(?:ay)?|hey|hi|please|just|maybe|perhaps|also|then|now|so|first"
    r"|next|can|could|would|will|should|shall|might|may|must|do|does|is|are|it|this"
    r"|that|you|we|i|i['’]?d|i['’]?ll|let['’]?s|let|us|me|want|like|love|need|have"
    r"|to|go|ahead|try|how|about|what|if|when|why|worth|good|idea|time|a|the|my"
    r"|checkpoint|model|settings|think|help|and|again|run|start|make|set|up|by"
    r"|yourself|there|be|needs?|here|for)\b)*",
    re.I,
)
_CLAUSE = re.compile(r"[,;:]|\b(?:and|then|but)\b", re.I)
_QUOTED = re.compile(r"\"[^\"]*\"|“[^”]*”|(?<!\w)['‘][^'’]*['’](?!\w)")
_MEANING = re.compile(r"\b(?:means?|meaning|definition)\b", re.I)
_OTHER_TESTS = re.compile(
    r"\b(?:unit|integration|regression|smoke|medical|diagnostic)\s+tests?\b", re.I
)
#: A calibration of something that isn't Generate's.
_THING = re.compile(
    r"\s+(?>(?:(?:a|an|the|my|our|your|his|her|their|its|this|that|of|for)\s+)*)"
    r"(?!(?:checkpoint|model|cfg|steps?|samplers?|schedulers?|settings?|workflow"
    r"|values?|first|next|me|us|it|now|again|please|best|current|new|image|\S*[\d_])\b)\w",
    re.I,
)
#: What has already run is the comparisons' to tell (:mod:`.results`).
_PAST = re.compile(r"\b(?:did|ran|was|were|last|previous|earlier|already)\b", re.I)


def _sentences(message: str) -> list[str]:
    return [s for s in re.findall(r"[^.!?\n]+[.!?]*", message) if s.strip()]


def _asks(sentence: str) -> re.Match[str] | None:
    # Quoted words are talked about, not asked for: blanked in place.
    said = _QUOTED.sub(lambda q: " " * len(q[0]), sentence)
    calibrate = _CALIBRATE.search(said)
    m = calibrate or _TESTS.search(said)
    if m is None or _NOT.search(said[: m.start()]) or _PAST.search(said):
        return None
    before = _CLAUSE.split(said[: m.start()])[-1]
    if _MEANING.search(said) or not _LEAD.fullmatch(before):
        return None
    if calibrate and _THING.match(said, m.end()):
        return None
    if not calibrate and _OTHER_TESTS.search(said):
        return None
    return m


def said(message: str) -> str:
    """Where to start what ``message`` asks for; "" when it asks for none."""
    asked = [s for s in _sentences(message) if _asks(s)]
    settings = [s for s in asked if _CALIBRATE.search(s) or _SETTINGS.search(s)]
    out = [EXPERIMENT] if len(settings) < len(asked) else []
    if settings:
        out.append(CALIBRATE)
    return " ".join(out)


def only_asks(message: str) -> bool:
    """Whether ``message`` asks for that and nothing more."""
    return all(
        results.nothing_else(s)
        or ((m := _asks(s)) and not results.wants_edit(s.replace(m[0], " ")))
        for s in _sentences(message)
    )
