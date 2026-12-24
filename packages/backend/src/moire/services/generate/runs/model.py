"""A run, its steps and what may come next. Pure.

A run is ``running`` (the only state that queues, and the only one whose time
counts), ``waiting`` for the user's word, ``paused``, ``stopping`` or
``ended``. All but ``running`` have a reason.

A step is one image: ``queued`` from the transaction that inserts its batch,
``made`` once ComfyUI returned it, then ``done`` when the library has it, or
``hidden`` / ``missing`` when it can't be shown. ``failed`` and ``cancelled``
end one without an image. In a Supervised experiment a step begins as
``proposed`` and is ``approved`` or ``skipped`` by the user.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any, Protocol

RUNNING, WAITING, PAUSED, STOPPING, ENDED = (
    "running",
    "waiting",
    "paused",
    "stopping",
    "ended",
)
REASONS: dict[str, tuple[str, ...]] = {
    WAITING: ("approve", "pick", "unsure", "no_vision", "no_sharing"),
    PAUSED: (
        "user",
        "restart",
        "failures",
        "stalled",
        "provider",
        "comfyui",
        "outside",
    ),
    ENDED: ("finished", "budget", "time", "stopped", "error"),
}

SWEEP, EXPERIMENT = "sweep", "experiment"
KINDS = (SWEEP, EXPERIMENT)
SUPERVISED, AUTO = "supervised", "auto"
MODES = (SUPERVISED, AUTO)

#: Not queued: waiting for the user's word, or just given it.
HELD = ("proposed", "approved")
#: Queued, its end not known yet.
OPEN = ("queued", "made")
#: An image came of it, whether or not it can be shown.
MADE = ("done", "hidden", "missing")
#: So many failures in a row pause the run.
MAX_FAILURES = 2


@dataclass(frozen=True)
class Step:
    n: int
    state: str
    #: The step whose recipe it changes; None for the baseline.
    parent: int | None
    #: The batch inputs it was queued with (``inputs.build_batch_inputs``).
    inputs: dict[str, Any]
    changes: list[dict[str, Any]] = field(default_factory=list)
    change: list[dict[str, Any]] = field(default_factory=list)
    data: dict[str, Any] = field(default_factory=dict)
    images: int = 0
    batch_id: int | None = None
    image_id: str | None = None
    seconds: float | None = None
    cold: bool | None = None
    error: str = ""
    created_at: float = 0
    settled_at: float | None = None
    #: The checkpoint, size and settings ``inputs`` came to, the workflow's
    #: own filled in.
    recipe: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class Run:
    id: str
    kind: str
    mode: str | None
    thread: str | None
    state: str
    reason: str | None
    detail: str
    rev: int
    goal: str
    plan: dict[str, Any]
    allowed: list[str]
    locks: list[str]
    baseline: dict[str, Any]
    max_images: int
    max_seconds: float
    progress: dict[str, Any]
    seconds_used: float
    #: On the monotonic clock, so setting the computer's changes no time.
    clock_at: float | None
    retry_from: int
    created_at: float
    ended_at: float | None = None
    deleted_at: float | None = None

    def seconds(self) -> float:
        """Seconds spent running so far."""
        if self.clock_at is None:
            return self.seconds_used
        return self.seconds_used + max(0.0, time.monotonic() - self.clock_at)

    def time_up(self) -> bool:
        return self.seconds() >= self.max_seconds


def used(steps: list[Step]) -> int:
    """Images counted against the budget."""
    return sum(s.images for s in steps)


def baseline_step(steps: list[Step]) -> Step | None:
    """The baseline's own image, once there is one."""
    return next((s for s in steps if s.parent is None and s.state in MADE), None)


def spent(step: Step, run: Run) -> bool:
    """Whether ``step`` was tried and isn't to be tried again by itself: an
    image came of it, the user skipped it, or it failed since the user last
    resumed. Resuming gives what failed before another try."""
    if step.state in MADE or step.state == "skipped":
        return True
    return step.state in ("failed", "cancelled") and step.n > run.retry_from


def over(run: Run, steps: list[Step]) -> str | None:
    """Which part of the budget is used up, if any."""
    if used(steps) >= run.max_images:
        return "budget"
    return "time" if run.time_up() else None


def failing(steps: list[Step], run: Run) -> bool:
    """The last steps since the user resumed all failed."""
    ended = [s for s in steps if s.n > run.retry_from and s.state in (*MADE, "failed")]
    tail = ended[-MAX_FAILURES:]
    return len(tail) == MAX_FAILURES and all(s.state == "failed" for s in tail)


# --- What comes next ----------------------------------------------------------


@dataclass(frozen=True, kw_only=True)
class _Move:
    #: Saved on steps by number (merged into their ``data``) with the move.
    notes: dict[int, dict[str, Any]] = field(default_factory=dict)
    #: Replaces the run's ``progress`` with the move.
    progress: dict[str, Any] | None = None


@dataclass(frozen=True)
class Next(_Move):
    """Make this one: a queue body, changed from step ``parent``'s. The seed
    and the count are the run's, whatever the body says."""

    body: dict[str, Any]
    parent: int
    #: Names the batch ("CFG 7").
    label: str = ""
    #: The planner's own, kept on the step.
    data: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class Again(_Move):
    """Nothing to do yet: keep the notes and the progress, and ask again.
    What a planner found out is safe before it goes on."""


@dataclass(frozen=True)
class Wait(_Move):
    reason: str
    detail: str = ""


@dataclass(frozen=True)
class Pause(_Move):
    reason: str
    detail: str = ""


@dataclass(frozen=True)
class End(_Move):
    reason: str = "finished"
    detail: str = ""


Move = Next | Again | Wait | Pause | End


@dataclass(frozen=True)
class Asked:
    """What a Start asks, for the kind's planner to check."""

    plan: dict[str, Any]
    allowed: list[str]
    locks: list[str]
    goal: str
    #: The baseline's batch inputs and its workflow.
    inputs: dict[str, Any]
    generator: dict[str, Any]
    #: An experiment's: what the user wants to stay as it is, in their words.
    keep: list[str] = field(default_factory=list)
    #: An experiment's: the images it is to match, as the request has them.
    references: list[dict[str, Any]] = field(default_factory=list)
    thread: str | None = None


@dataclass(frozen=True)
class Approved:
    """What the run may do, as kept: never changed after Start."""

    plan: dict[str, Any]
    allowed: list[str]
    progress: dict[str, Any] = field(default_factory=dict)


class Planner(Protocol):
    """A kind of run. The engine makes the baseline's image, holds the
    budget, the permitted changes, approval, failures and stopping; the
    planner only says what comes next."""

    async def approve(self, asked: Asked) -> Approved:
        """The plan checked at Start. Raises ``errors.Invalid``."""
        ...

    async def next(self, run: Run, steps: list[Step]) -> Move:
        """Asked when the run is ``running``, the baseline's image is made
        and no step is open: ``steps`` are all it has, oldest first. It may
        take its time: a pause, a stop or a change by the user cancels it,
        and what it answers after one is dropped."""
        ...


class Judge(Planner, Protocol):
    """An experiment's planner."""

    async def ready(self) -> dict[str, Any]:
        """Before Start: ``why`` a run can't be had now ("" when it can), and
        whether the model may compare its images (``vision``). Asks no
        model."""
        ...

    async def judged(
        self, conn: Any, run: Run, step: Step, against: Step, verdict: str
    ) -> None:
        """The user said how ``step`` compares with ``against``. Told once
        for each word of theirs, in the transaction that keeps it."""
        ...
