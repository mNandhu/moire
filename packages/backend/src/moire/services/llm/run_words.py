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
#: What has already run is the comparisons' to tell (:mod:`.results`).
_PAST = re.compile(r"\b(?:did|ran|was|were|last|previous|earlier|already)\b", re.I)


def _sentences(message: str) -> list[str]:
    return [s for s in re.findall(r"[^.!?\n]+[.!?]*", message) if s.strip()]


def _asks(sentence: str) -> re.Match[str] | None:
    m = _CALIBRATE.search(sentence) or _TESTS.search(sentence)
    if m is None or _NOT.search(sentence[: m.start()]) or _PAST.search(sentence):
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
