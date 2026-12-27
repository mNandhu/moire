"""The rows of runs. Every change of state is one conditional write here, so
two that race (a Stop and a step, a second press) can't both happen, and a
crash leaves one state or the other."""

from __future__ import annotations

import logging
import re
import time
from collections.abc import Awaitable, Callable, Collection
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncConnection

from ....database import schema as t
from ....database.db import async_conn, async_tx
from .. import states
from ..errors import Invalid
from ..recipe_diff import graph_hash
from . import model
from .model import Run, Step

log = logging.getLogger(__name__)

_R, _S = t.runs, t.run_steps
_b, _r, _o = t.generation_batches, t.generation_requests, t.generation_outputs

#: A key a browser makes: a run's, a conversation's.
_KEY = re.compile(r"[A-Za-z0-9_-]{8,100}")


class NotFound(LookupError):
    pass


class Active(Exception):
    """Another run isn't ended yet."""

    def __init__(self, run_id: str):
        super().__init__("Another run is still going")
        self.run_id = run_id


class NotReserved(Exception):
    """The step wasn't queued: the run changed (``state``), or its images or
    time are used up (``budget``, ``time``)."""

    def __init__(self, why: str):
        super().__init__(why)
        self.why = why


def key(raw: Any, what: str) -> str:
    if not isinstance(raw, str) or not _KEY.fullmatch(raw):
        raise Invalid(f"A {what} is 8 to 100 letters, digits, - or _")
    return raw


def _run(row: Any) -> Run:
    m = row._mapping
    return Run(
        id=m["_id"],
        thread=m["thread_key"],
        **{k: m[k] for k in Run.__dataclass_fields__ if k not in ("id", "thread")},
    )


def _step(row: Any) -> Step:
    m = row._mapping
    return Step(**{k: m[k] for k in Step.__dataclass_fields__})


# --- Reading ------------------------------------------------------------------


async def load(run_id: str) -> Run | None:
    q = sa.select(_R).where(_R.c._id == run_id, _R.c.deleted_at.is_(None))
    async with async_conn() as conn:
        row = (await conn.execute(q)).first()
    return _run(row) if row else None


async def get(run_id: str) -> Run:
    run = await load(run_id)
    if run is None:
        raise NotFound("No such run")
    return run


async def reread(run: Run) -> Run:
    """The run as it is now, a deleted one too."""
    async with async_conn() as conn:
        row = (await conn.execute(sa.select(_R).where(_R.c._id == run.id))).first()
    return _run(row) if row else run


async def steps_of(run_id: str) -> list[Step]:
    q = sa.select(_S).where(_S.c.run_id == run_id).order_by(_S.c.n)
    async with async_conn() as conn:
        return [_step(r) for r in await conn.execute(q)]


async def of_thread(thread: str) -> list[Run]:
    """A conversation's runs, oldest first."""
    q = sa.select(_R).where(_R.c.thread_key == thread, _R.c.deleted_at.is_(None))
    async with async_conn() as conn:
        return [_run(r) for r in await conn.execute(q.order_by(_R.c.created_at))]


#: Named one by one, for the index: runs only add up.
_GOING = (model.RUNNING, model.WAITING, model.PAUSED, model.STOPPING)


def _going() -> sa.ColumnElement[bool]:
    return sa.and_(_R.c.state.in_(_GOING), _R.c.deleted_at.is_(None))


def active_query() -> sa.Select:
    return sa.select(_R).where(_going()).limit(1)


async def active() -> Run | None:
    """The run that isn't ended: there is one at most."""
    async with async_conn() as conn:
        row = (await conn.execute(active_query())).first()
    return _run(row) if row else None


def unfinished_query() -> sa.Select:
    open_ = sa.select(_S.c.run_id).where(_S.c.state.in_(model.OPEN))
    # One deleted is `stopping` until it goes.
    return sa.select(_R).where(sa.or_(_R.c.state.in_(_GOING), _R.c._id.in_(open_)))


async def unfinished() -> list[Run]:
    """The runs with something left to do: not ended, deleted, or ended with
    a job that couldn't be stopped."""
    async with async_conn() as conn:
        runs = [_run(r) for r in await conn.execute(unfinished_query())]
    return sorted(runs, key=lambda run: run.created_at)


# --- A batch and its run ------------------------------------------------------


def _run_of(inputs: Any) -> sa.ColumnElement[str]:
    return sa.func.json_extract(inputs, "$.run.id")


def held(inputs: Any) -> sa.ColumnElement[bool]:
    """The batch with these ``inputs`` is a step of a run that isn't running:
    it isn't sent to ComfyUI, however long it already waits. (An ended run's
    can be: its batches are retried like any other.)"""
    return (
        sa.select(_R.c._id)
        .where(
            _R.c._id == _run_of(inputs),
            _R.c.state.not_in((model.RUNNING, model.ENDED)),
        )
        .exists()
    )


async def may_send(
    conn: AsyncConnection, stamp: dict[str, Any], gen: dict[str, Any]
) -> bool:
    """Whether the step a batch names (``inputs.run``) may go to ComfyUI now,
    on the workflow ``gen``: its run is running, with time left, and that is
    the workflow it was approved on. A run that ended has no say in a retry,
    but its own step, not taken back yet, doesn't go."""
    row = (await conn.execute(sa.select(_R).where(_R.c._id == stamp["id"]))).first()
    if row is None:
        return True
    run = _run(row)
    if run.state == model.ENDED:
        own = sa.select(_S.c.state).where(
            _S.c.run_id == run.id, _S.c.n == stamp["step"]
        )
        return (await conn.execute(own)).scalar() not in model.OPEN
    return run.state == model.RUNNING and not run.time_up() and fits(run, gen)


def fits(run: Run, gen: dict[str, Any] | None) -> bool:
    """``gen`` is the workflow the run was approved on, ready to use."""
    return bool(
        gen and gen.get("ready") and graph_hash(gen) == run.baseline.get("graph")
    )


async def going_step(conn: AsyncConnection, batch_id: int) -> tuple[str, int] | None:
    """The run and step a batch is, while that run isn't ended."""
    row = (
        await conn.execute(
            sa.select(_R.c._id, sa.func.json_extract(_b.c.inputs, "$.run.step"))
            .join(_b, _run_of(_b.c.inputs) == _R.c._id)
            .where(_b.c._id == batch_id, _R.c.state.in_(_GOING))
        )
    ).first()
    return (row[0], row[1]) if row else None


async def refuse_going(conn: AsyncConnection, batch_id: int) -> None:
    """Raises Invalid for a batch of a run that isn't ended: making its image
    again would be work the run doesn't count."""
    row = (
        await conn.execute(
            sa.select(_R.c._id)
            .join(_b, _run_of(_b.c.inputs) == _R.c._id)
            .where(_b.c._id == batch_id, _going())
        )
    ).first()
    if row is not None:
        raise Invalid("This image belongs to a run that hasn't ended")


async def job(run_id: str, step: Step) -> dict[str, Any] | None:
    """The request a step queued, with what came of it; None when its batch
    is gone. Matched by the run and step the batch names: a deleted batch's
    id can come back."""
    if step.batch_id is None:
        return None
    rt, rl = t.generation_run_times, t.generation_run_loads
    q = (
        sa.select(
            _r.c._id,
            _r.c.state,
            _r.c.prompt_id,
            _r.c.error,
            rt.c.seconds,
            rl.c.cold,
        )
        .select_from(
            _r.join(_b, _b.c._id == _r.c.batch_id)
            .outerjoin(rt, rt.c.request_id == _r.c._id)
            .outerjoin(rl, rl.c.request_id == _r.c._id)
        )
        .where(
            _b.c._id == step.batch_id,
            _run_of(_b.c.inputs) == run_id,
            sa.func.json_extract(_b.c.inputs, "$.run.step") == step.n,
            _r.c.state.not_in(states.HIDDEN),
        )
        .order_by(_r.c.idx)
        .limit(1)
    )
    async with async_conn() as conn:
        row = (await conn.execute(q)).first()
        if row is None:
            return None
        outputs = await conn.execute(
            sa.select(_o.c.image_id)
            .where(_o.c.request_id == row._id)
            .order_by(_o.c.idx)
        )
        return {**row._mapping, "outputs": list(outputs.scalars())}


# --- Start --------------------------------------------------------------------


async def create(run: Run, first: Step | None) -> bool:
    """Keeps a new run, ``running``, with the baseline's image when it needs
    none made. False when its id is known already; raises :class:`Active`
    when another isn't ended."""
    c = t.conversations
    async with async_tx() as conn:
        known = (
            await conn.execute(sa.select(_R.c._id).where(_R.c._id == run.id))
        ).first()
        if known is not None:
            return False
        other = (
            await conn.execute(sa.select(_R.c._id).where(_going()).limit(1))
        ).scalar()
        if other is not None:
            raise Active(other)
        if run.thread is not None:
            gone = await conn.execute(
                sa.select(c.c._id).where(
                    c.c._id == run.thread, c.c.deleted_at.is_not(None)
                )
            )
            if gone.first() is not None:
                raise Invalid("This conversation was deleted")
        values = {
            k: getattr(run, k)
            for k in Run.__dataclass_fields__
            if k not in ("id", "thread")
        }
        await conn.execute(
            sa.insert(_R).values(_id=run.id, thread_key=run.thread, **values)
        )
        if first is not None:
            await conn.execute(sa.insert(_S).values(run_id=run.id, **_row(first)))
    return True


def _row(step: Step) -> dict[str, Any]:
    return {k: getattr(step, k) for k in Step.__dataclass_fields__}


# --- Changes of state ---------------------------------------------------------

Also = Callable[[AsyncConnection], Awaitable[None]]


async def move(
    run_id: str,
    frm: Collection[str],
    to: str,
    reason: str | None = None,
    detail: str = "",
    *,
    rev: int | None = None,
    why: str | None = None,
    from_mode: str | None = None,
    also: Also | None = None,
    **values: Any,
) -> bool:
    """Takes the run from one of the states ``frm`` (and the reason ``why``,
    and revision ``rev``, when given) to ``to``; False when it wasn't there.
    The clock runs in ``running`` alone. ``also`` writes in the same
    transaction. A run that ends queues none of the steps still held."""
    now, clock = time.time(), time.monotonic()
    where = [_R.c._id == run_id, _R.c.state.in_(frm)]
    if rev is not None:
        where.append(_R.c.rev == rev)
    if why is not None:
        where.append(_R.c.reason == why)
    if from_mode is not None:
        where.append(_R.c.mode == from_mode)
    async with async_tx() as conn:
        done = await conn.execute(
            sa.update(_R)
            .where(*where)
            .values(
                state=to,
                reason=reason,
                detail=detail,
                rev=_R.c.rev + 1,
                seconds_used=_R.c.seconds_used
                + sa.func.coalesce(sa.func.max(0, clock - _R.c.clock_at), 0),
                clock_at=clock if to == model.RUNNING else None,
                **(
                    {"ended_at": sa.func.coalesce(_R.c.ended_at, now)}
                    if to == model.ENDED
                    else {}
                ),
                **values,
            )
        )
        if not done.rowcount:
            return False
        if to == model.ENDED:
            await conn.execute(
                sa.update(_S)
                .where(_S.c.run_id == run_id, _S.c.state.in_(model.HELD))
                .values(state="cancelled", settled_at=now)
            )
        if also is not None:
            await also(conn)
    return True


async def tick_clock(run_id: str) -> None:
    """Counts the time so far, so what a crash loses of it is small."""
    now = time.monotonic()
    async with async_tx() as conn:
        await conn.execute(
            sa.update(_R)
            .where(_R.c._id == run_id, _R.c.clock_at.is_not(None))
            .values(
                seconds_used=_R.c.seconds_used + sa.func.max(0, now - _R.c.clock_at),
                clock_at=now,
            )
        )


async def set_mode(run_id: str, mode: str) -> None:
    """Mode leaves the planner's inputs intact. Holding or reserving a step
    still checks which mode is current."""
    async with async_tx() as conn:
        await conn.execute(
            sa.update(_R)
            .where(_R.c._id == run_id, _going(), _R.c.mode != mode)
            .values(mode=mode)
        )


async def recover() -> list[Run]:
    """At startup, before anything is sent to ComfyUI: a run that was running
    waits for the user. The time since its last count isn't known to be work,
    so it isn't counted."""
    async with async_tx() as conn:
        rows = await conn.execute(
            sa.update(_R)
            .where(_R.c.state == model.RUNNING)
            .values(
                state=model.PAUSED,
                reason="restart",
                detail="",
                rev=_R.c.rev + 1,
                clock_at=None,
            )
            .returning(_R)
        )
        paused = list(rows)
    # Paused already: one that can't be read costs only its own notice.
    runs = []
    for r in paused:
        try:
            runs.append(_run(r))
        except Exception:
            log.exception("run %s can't be read", r._id)
    return runs


# --- Steps --------------------------------------------------------------------


async def note(conn: AsyncConnection, run_id: str, notes: dict[int, dict]) -> None:
    """Merges the planner's ``notes`` into the steps' ``data``."""
    for n, more in notes.items():
        at = sa.and_(_S.c.run_id == run_id, _S.c.n == n)
        data = (await conn.execute(sa.select(_S.c.data).where(at))).scalar()
        if data is not None:
            await conn.execute(sa.update(_S).where(at).values(data={**data, **more}))


async def save(run: Run, notes: dict[int, dict], progress: dict | None) -> Run | None:
    """What the planner keeps while the run goes on. Nothing once the run
    changed: it was worked out from what was there before."""
    if not notes and progress is None:
        return run
    async with async_tx() as conn:
        same = await conn.execute(
            sa.update(_R)
            .where(_R.c._id == run.id, _R.c.rev == run.rev)
            .values(
                progress=_R.c.progress if progress is None else progress,
                rev=_R.c.rev + 1,
            )
            .returning(_R)
        )
        if (row := same.first()) is not None:
            await note(conn, run.id, notes)
            return _run(row)
        return None


async def withdraw(conn: AsyncConnection, run_id: str) -> None:
    """The steps held for the user or just approved, taken back: what they
    were to build on isn't the best any more. They cost nothing."""
    await conn.execute(
        sa.update(_S)
        .where(_S.c.run_id == run_id, _S.c.state.in_(model.HELD))
        .values(state="cancelled", settled_at=time.time())
    )


async def hold(run: Run, step: Step) -> bool:
    """Keeps a proposed step and waits for the user's approval; nothing of
    the budget is used."""

    async def put(conn: AsyncConnection) -> None:
        await conn.execute(sa.insert(_S).values(run_id=run.id, **_row(step)))

    return await move(
        run.id,
        (model.RUNNING,),
        model.WAITING,
        "approve",
        rev=run.rev,
        from_mode=model.SUPERVISED,
        also=put,
    )


async def decide(run: Run, n: int, state: str) -> bool:
    """The user's word on the held step ``n``: ``approved`` or ``skipped``.
    False when it isn't held (any more)."""

    async def put(conn: AsyncConnection) -> None:
        done = await conn.execute(
            sa.update(_S)
            .where(_S.c.run_id == run.id, _S.c.n == n, _S.c.state == "proposed")
            .values(state=state, settled_at=time.time() if state == "skipped" else None)
        )
        if not done.rowcount:
            raise NotReserved("state")

    try:
        return await move(
            run.id,
            (model.WAITING,),
            model.RUNNING,
            why="approve",
            rev=run.rev,
            also=put,
        )
    except NotReserved:
        return False


async def drop(run_id: str, n: int, error: str) -> None:
    """An approved step that isn't queued after all."""
    async with async_tx() as conn:
        await conn.execute(
            sa.update(_S)
            .where(_S.c.run_id == run_id, _S.c.n == n, _S.c.state == "approved")
            .values(state="cancelled", error=error, settled_at=time.time())
        )


async def reserve(conn: AsyncConnection, run: Run, step: Step, batch_id: int) -> None:
    """Counts the step in the transaction that inserts its batch, only while
    the run is as it was when the step was decided, running, with an image
    and time left. Raises :class:`NotReserved`, which undoes the batch."""
    now = time.monotonic()
    where = [
        _R.c._id == run.id,
        _R.c.state == model.RUNNING,
        _R.c.rev == run.rev,
        _R.c.deleted_at.is_(None),
    ]
    if (
        run.kind == model.EXPERIMENT
        and step.parent is not None
        and step.state != "approved"
    ):
        where.append(_R.c.mode == model.AUTO)
    left = await conn.execute(
        # A write first: from here on no other change of the run gets in.
        sa.update(_R)
        .where(*where)
        .values(seconds_used=_R.c.seconds_used)
        .returning(
            (_R.c.seconds_used + now - _R.c.clock_at) < _R.c.max_seconds,
            _R.c.max_images,
        )
    )
    row = left.first()
    if row is None:
        raise NotReserved("state")
    images = (
        await conn.execute(
            sa.select(sa.func.coalesce(sa.func.sum(_S.c.images), 0)).where(
                _S.c.run_id == run.id
            )
        )
    ).scalar()
    if images + 1 > row[1]:
        raise NotReserved("budget")
    if not row[0]:
        raise NotReserved("time")
    values = {**_row(step), "state": "queued", "images": 1, "batch_id": batch_id}
    if step.state == "approved":
        done = await conn.execute(
            sa.update(_S)
            .where(_S.c.run_id == run.id, _S.c.n == step.n, _S.c.state == "approved")
            .values(**values)
        )
        if not done.rowcount:
            raise NotReserved("state")
    else:
        await conn.execute(sa.insert(_S).values(run_id=run.id, **values))


async def settle(run_id: str, step: Step, **values: Any) -> None:
    """What became of an open step."""
    async with async_tx() as conn:
        await conn.execute(
            sa.update(_S)
            .where(_S.c.run_id == run_id, _S.c.n == step.n, _S.c.state.in_(model.OPEN))
            .values(**values)
        )


# --- Deleting -----------------------------------------------------------------


async def delete_thread_tx(conn: AsyncConnection, thread: str) -> int:
    """A conversation's runs go with it, in its transaction. One with a job
    in ComfyUI is emptied and stopped at once, and its row goes when that job
    is settled (:func:`purge`). The images stay, and what the user picked in
    a calibration, without the prompt it was tried on."""
    mine = sa.select(_R.c._id).where(_R.c.thread_key == thread)
    ids = list((await conn.execute(mine)).scalars())
    if not ids:
        return 0
    open_ = sa.select(_S.c.run_id).where(_S.c.state.in_(model.OPEN))
    f = t.calibration_findings
    await conn.execute(
        sa.update(f)
        .where(f.c.run_id.in_(ids))
        .values(
            conditions=sa.func.json_remove(f.c.conditions, "$.prompt", "$.negative")
        )
    )
    await conn.execute(sa.delete(_R).where(_R.c._id.in_(ids), _R.c._id.not_in(open_)))
    await conn.execute(
        sa.delete(_S).where(_S.c.run_id.in_(ids), _S.c.state.not_in(model.OPEN))
    )
    await conn.execute(
        sa.update(_S)
        .where(_S.c.run_id.in_(ids))
        .values(inputs={}, recipe={}, changes=[], change=[], data={})
    )
    await conn.execute(
        sa.update(_R)
        .where(_R.c._id.in_(ids))
        .values(
            deleted_at=time.time(),
            state=model.STOPPING,
            reason=None,
            detail="",
            rev=_R.c.rev + 1,
            clock_at=None,
            thread_key=None,
            goal="",
            plan={},
            allowed=[],
            locks=[],
            baseline={},
            progress={},
        )
    )
    return len(ids)


async def purge(run_id: str) -> None:
    async with async_tx() as conn:
        await conn.execute(
            sa.delete(_R).where(_R.c._id == run_id, _R.c.deleted_at.is_not(None))
        )
