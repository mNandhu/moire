"""An experiment's own state: which step is the best so far, how each compares
with the one it was held against, and what a word of the user's does to that.
Pure. Who proposes the changes and looks at the images is the planner's,
which isn't here.

``run.progress`` has ``best`` (a step number, 0 the baseline), ``asking``
(``{step, against}`` while the user is asked) and ``since`` (the last step
when the user last chose the best themselves). A step's ``data`` has
``reading`` (``{by, verdict, remark}``), ``against``, ``unsure`` (the model
couldn't tell, whatever the user said since) and ``passed`` (nobody is asked
about it any more).
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from ..errors import Invalid
from . import model
from .model import Run, Step

CLOSER, SAME, WORSE, UNSURE = "closer", "same", "worse", "unsure"
#: What the user can say of a step.
VERDICTS = (CLOSER, SAME, WORSE)
#: The waits a verdict answers.
ASKS = ("unsure", "no_vision", "no_sharing")
#: So many steps in a row that didn't help pause the run.
MAX_UNHELPFUL = 2

Notes = dict[int, dict[str, Any]]


def best(run: Run) -> int:
    return run.progress.get("best", 0)


def asking(run: Run) -> dict[str, int] | None:
    """The step the user is asked about, and the one beside it."""
    if run.state != model.WAITING or run.reason not in ASKS:
        return None
    return run.progress.get("asking")


def step_of(steps: list[Step], n: int) -> Step | None:
    return next((s for s in steps if s.n == n), None)


def newest(steps: list[Step]) -> Step | None:
    """The last image made, the baseline's aside."""
    made = [s for s in steps if s.state in model.MADE and s.parent is not None]
    return made[-1] if made else None


def unread(run: Run, steps: list[Step]) -> Step | None:
    """The newest image when nobody said yet how it compares."""
    step = newest(steps)
    if step is None or step.n == best(run):
        return None
    if step.data.get("reading") or step.data.get("passed"):
        return None
    return step


def unhelpful(run: Run, steps: list[Step]) -> int:
    """How many of the last images in a row didn't help, since the user last
    resumed or chose the best themselves."""
    since = max(run.retry_from, run.progress.get("since", -1))
    count = 0
    for s in reversed(steps):
        if s.n <= since:
            break
        if s.state not in model.MADE or s.parent is None:
            continue
        reading = s.data.get("reading") or {}
        if not s.data.get("passed") and reading.get("verdict") not in (SAME, WORSE):
            break
        count += 1
    return count


def unsure(steps: list[Step]) -> int:
    """How many images the model couldn't tell about."""
    return sum(bool(s.data.get("unsure")) for s in steps)


def read(
    run: Run, step: int, against: int, by: str, verdict: str, remark: str = ""
) -> tuple[Notes, dict[str, Any]]:
    """The notes and the progress for a verdict on ``step`` held against
    ``against``, the best when it was given."""
    note = {
        "reading": {"by": by, "verdict": verdict, "remark": remark},
        "against": against,
    }
    if verdict == UNSURE:
        note["unsure"] = True
    progress = {**run.progress, "asking": None}
    now = best(run)
    if verdict == CLOSER:
        # One the user chose since stays.
        progress["best"] = step if now == against else now
    elif now == step:
        progress["best"] = against
    return {step: note}, progress


def judge(
    run: Run, steps: list[Step], n: int, verdict: str
) -> tuple[Notes, dict[str, Any], int] | None:
    """What the user's ``verdict`` on step ``n`` changes: the notes, the
    progress and the step it was held against. None when they said it
    already. Raises Invalid when it isn't theirs to say now."""
    if verdict not in VERDICTS:
        raise Invalid("Unknown answer")
    step = step_of(steps, n)
    if step is None or step.parent is None or step.state not in model.MADE:
        raise Invalid("There is no such image to compare")
    was = step.data.get("reading") or {}
    if was.get("by") == "user" and was.get("verdict") == verdict:
        return None
    if run.state not in (model.WAITING, model.PAUSED):
        raise Invalid("This run isn't asking about an image")
    asked = asking(run)
    last = newest(steps)
    if n != (asked["step"] if asked else last.n if last else None):
        raise Invalid("Only the newest image can still be judged")
    if asked:
        against = asked["against"]
    else:
        against = step.data.get("against", best(run))
    if against == n:
        raise Invalid("That image is the one the others are held against")
    notes, progress = read(run, n, against, "user", verdict, was.get("remark") or "")
    return notes, progress, against


def choose(run: Run, steps: list[Step], n: int) -> tuple[Notes, dict[str, Any]] | None:
    """What making step ``n`` the best changes. None when it is already."""
    step = step_of(steps, n)
    if step is None or step.state not in model.MADE:
        raise Invalid("There is no such image")
    asked = asking(run)
    if n == best(run) and not asked:
        return None
    last = max(s.n for s in steps)
    progress = {**run.progress, "best": n, "asking": None, "since": last}
    # The question was which to build on: answered.
    return ({asked["step"]: {"passed": True}} if asked else {}), progress


def retrait(
    run: Run, steps: list[Step], traits: list[str]
) -> tuple[Notes, dict[str, Any]] | None:
    """What another list of what makes a match changes: every image is looked
    at again. None when it is the same one."""
    if run.state in (model.STOPPING, model.ENDED):
        raise Invalid("This run has ended")
    if not run.progress.get("traits"):
        raise Invalid("There is nothing listed to match yet")
    wanted = list(dict.fromkeys(k for x in traits if (k := " ".join(x.split()))))
    if not wanted:
        raise Invalid("Leave at least one")
    if wanted == run.progress["traits"]:
        return None
    last = max((s.n for s in steps), default=-1)
    progress = {**run.progress, "traits": wanted, "recheck": True, "since": last}
    notes = {s.n: {"checks": None} for s in steps if s.data.get("checks") is not None}
    return notes, progress


def summary(
    run: Run, steps: list[Step], worded: Callable[[list[dict]], list[dict]]
) -> dict[str, Any] | None:
    """What an ended experiment came to, for its closing words."""
    if run.state != model.ENDED:
        return None
    step = step_of(steps, best(run))
    ahead = step is not None and step.parent is not None
    return {
        "baseline": 0,
        "candidate": step.n if step and ahead else None,
        "changes": worded(step.changes) if step and ahead else [],
        "images": model.used(steps),
        "seconds": round(run.seconds(), 1),
        "unsure": unsure(steps),
    }
