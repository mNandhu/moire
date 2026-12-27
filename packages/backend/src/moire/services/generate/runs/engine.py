"""The run engine: starting a run, the user's answers, and the loop that
makes its steps one at a time.

:meth:`RunEngine.tick` does one pass over the unfinished runs: it reads what
became of the open step, then, for a running run, asks its planner what comes
next, holds that against what was approved (:mod:`.permit`) and queues it.
The database is the state: a pass can be cut anywhere and the next one goes
on from the rows, after a restart too.

The user's actions don't wait for a pass. Each is one conditional write
(:mod:`.store`), and a step decided before it is refused when it is reserved.
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import replace
from typing import Any

import sqlalchemy as sa

from ....database import schema as t
from ....database.db import async_conn
from ... import activity
from ...ai import settings as ai_settings
from ...images import visibility
from ...library import storage_fs
from .. import comfy_settings
from ..batches import batch_of_image, private_image
from ..builtin_generator import BUILTIN_ID
from ..errors import Invalid, Unavailable
from ..generator_graph import SAMPLING, seeds_for, slot_value
from ..generators_store import load_generator
from ..inputs import BatchPlan, build_batch_inputs, characters_of, replay_body
from ..jobs import GenerationManager, get_generation_manager
from ..limits import SEED_MAX
from ..recipe_diff import diff, from_batch, graph_hash
from ..states import UNFINISHED
from . import calibration, experiments, model, permit, store, sweeps, views
from .model import Run, Step
from .single import one_image

log = logging.getLogger("moire.generate.runs")

#: The most a budget can be.
MAX_IMAGES = 100
MAX_SECONDS = 24 * 3600
#: A made image with no row after this long was deleted, or landed outside
#: every library. One with a row waits as long for its thumbnail, and for the
#: tags that would let the sensitivity filter show it.
ARRIVE_SECONDS = 2 * 60
#: ComfyUI can be gone this long before a running run pauses.
DOWN_SECONDS = 30
#: How long a stop waits for ComfyUI to confirm it before the run ends and
#: names the job; it is still tried after that.
STOP_SECONDS = 60
#: Between two tries at interrupting the same job.
HALT_EVERY = 5
#: How often the time used is saved.
CLOCK_EVERY = 10

_PLANNERS: dict[str, model.Planner] = {model.SWEEP: sweeps.SweepPlanner()}


def register(kind: str, planner: model.Planner) -> None:
    """The planner of a kind of run, from the package that has it."""
    _PLANNERS[kind] = planner


def judge() -> model.Judge | None:
    """The planner of experiments, None when nothing registered one."""
    return _PLANNERS.get(model.EXPERIMENT)  # type: ignore[return-value]


class RunEngine:
    def __init__(self, manager: GenerationManager | None = None) -> None:
        self._manager = manager
        self._loop_task: asyncio.Task | None = None
        self._wake = asyncio.Event()
        self._lock = asyncio.Lock()
        # The planner at work, by run: cancelled by whatever ends its turn.
        self._planning: dict[str, asyncio.Task] = {}
        # When something was first seen, on the monotonic clock: a restart
        # waits afresh.
        self._since: dict[tuple, float] = {}
        # Seconds between passes with work under way, and with only a job
        # left that couldn't be stopped.
        self.interval = 1.0
        self.idle_interval = 5.0

    @property
    def manager(self) -> GenerationManager:
        return self._manager or get_generation_manager()

    # -- lifecycle -------------------------------------------------------------

    def start(self) -> None:
        if self._loop_task is None or self._loop_task.done():
            self._loop_task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        """At shutdown: the loop ends; :meth:`recover` takes it up."""
        for task in (*self._planning.values(), self._loop_task):
            if task is not None:
                task.cancel()
        if self._loop_task is not None:
            await asyncio.gather(self._loop_task, return_exceptions=True)
            self._loop_task = None

    async def recover(self) -> None:
        """At startup, before the generation manager sends anything: a run
        that was going is paused. The job it had in ComfyUI is settled by the
        loop, and one not sent yet is taken back."""
        for run in await store.recover():
            self._announce(run, model.PAUSED, "restart")

    async def _run(self) -> None:
        while True:
            self._wake.clear()
            try:
                wait = await self.tick()
            except Exception:
                log.exception("run tick failed")
                wait = self.idle_interval
            try:
                await asyncio.wait_for(self._wake.wait(), timeout=wait)
            except asyncio.TimeoutError:
                pass

    def wake(self) -> None:
        """The rows changed: what was being planned on them is dropped."""
        for task in self._planning.values():
            task.cancel()
        self._wake.set()

    # -- the loop --------------------------------------------------------------

    async def tick(self) -> float | None:
        """One pass over the unfinished runs. Returns the seconds to the next
        one, None when nothing moves until the user does something."""
        async with self._lock:
            runs = await store.unfinished()
            waits = [w for run in runs if (w := await self._try(run)) is not None]
            ids = {run.id for run in runs}
            for key in [k for k in self._since if k[0] not in ids]:
                del self._since[key]
            return min(waits, default=None)

    async def _try(self, run: Run) -> float | None:
        """A pass that can go wrong: tried again, but a run isn't left
        running for long on nothing."""
        try:
            wait = await self._pass(run)
        except Exception:
            log.exception("run %s: pass failed", run.id)
            if self._elapsed(run.id, "broken") >= DOWN_SECONDS:
                now = await store.reread(run)
                await self._to(now, model.ENDED, "error", "Something went wrong")
            return self.idle_interval
        self._since.pop((run.id, "broken"), None)
        return wait

    async def _pass(self, run: Run) -> float | None:
        steps = await store.steps_of(run.id)
        open_ = next((s for s in steps if s.state in model.OPEN), None)
        if open_ is not None:
            open_ = await self._settle(run, open_)
            if open_ is not None:
                return await self._under_way(run, open_)
            # What ended it can have changed the run too.
            run = await store.reread(run)
            steps = await store.steps_of(run.id)
        if run.deleted_at is not None:
            await store.purge(run.id)
            return None
        if run.state == model.STOPPING:
            await store.move(run.id, (model.STOPPING,), model.ENDED, "stopped")
            return None
        if run.state == model.RUNNING:
            await self._advance(run, steps)
            return self.interval
        return None

    def _elapsed(self, *key: Any) -> float:
        """Seconds since this was first asked about ``key``."""
        now = time.monotonic()
        return now - self._since.setdefault(key, now)

    def _due(self, every: float, *key: Any) -> bool:
        """Whether ``key`` wasn't done yet, or ``every`` seconds ago."""
        now = time.monotonic()
        if now - self._since.get(key, now - every) < every:
            return False
        self._since[key] = now
        return True

    async def _under_way(self, run: Run, step: Step) -> float:
        """A pass with a step still open."""
        assert step.batch_id is not None
        if run.state == model.RUNNING:
            await self._clock(run)
            if step.state == "queued" and await self._late(run, step):
                return self.interval
            await self._reachable(run)
            return self.interval
        if step.state == "made":
            # ComfyUI is done with it: nothing left to stop, and whether the
            # library gets it is read whatever became of the run.
            if run.deleted_at is not None:
                await store.purge(run.id)
            elif run.state == model.STOPPING:
                await store.move(run.id, (model.STOPPING,), model.ENDED, "stopped")
            return self.interval
        if run.state in (model.PAUSED, model.WAITING):
            # What ComfyUI has is let finish; what it hasn't isn't sent.
            await self.manager.withdraw(step.batch_id, run.id, step.n)
            if await self._settle(run, step) is None:
                return await self._pass(run)
            return self.interval
        if self._due(HALT_EVERY, run.id, "halt", step.n):
            await self.manager.halt(step.batch_id, run.id, step.n)
            if await self._settle(run, step) is None:
                return await self._pass(run)
        if run.state == model.STOPPING and run.deleted_at is None:
            if self._elapsed(run.id, "stopping") >= STOP_SECONDS:
                ended = await store.move(
                    run.id,
                    (model.STOPPING,),
                    model.ENDED,
                    "stopped",
                    "ComfyUI may still be making its last image",
                )
                if ended:
                    self._announce(run, model.ENDED, "stopped")
            return self.interval
        return self.idle_interval

    async def _late(self, run: Run, step: Step) -> bool:
        """A step not sent yet that can't be any more: the time is up, or the
        workflow isn't the one approved. It is taken back and the run ends or
        pauses. What ComfyUI already has may finish."""
        job = await store.job(run.id, step)
        if job is None or job["prompt_id"] is not None:
            return False
        why = None
        if not run.time_up():
            gen = await load_generator(run.baseline["generator_id"])
            if store.fits(run, gen):
                return False
            why = _unfit(gen)
        assert step.batch_id is not None
        if not await self.manager.withdraw(step.batch_id, run.id, step.n):
            return False
        now = time.time()
        await store.settle(run.id, step, state="cancelled", images=0, settled_at=now)
        if why is None:
            await self._to(run, model.ENDED, "time")
        else:
            await self._to(run, model.PAUSED, "outside", why)
        return True

    async def _clock(self, run: Run) -> None:
        if self._due(CLOCK_EVERY, run.id, "clock"):
            await store.tick_clock(run.id)

    async def _reachable(self, run: Run) -> bool:
        """Whether ComfyUI answers; a run pauses once it hasn't for a while."""
        if self.manager.connected:
            self._since.pop((run.id, "down"), None)
            return True
        if self._elapsed(run.id, "down") >= DOWN_SECONDS:
            del self._since[(run.id, "down")]
            await self._to(run, model.PAUSED, "comfyui", "Can't reach ComfyUI")
        return False

    # -- a step's end ----------------------------------------------------------

    async def _settle(self, run: Run, step: Step) -> Step | None:
        """Reads what became of an open step. None once it is settled, else
        the step as it is now."""
        if step.state == "queued":
            job = await store.job(run.id, step)
            if job is not None and job["state"] in UNFINISHED:
                return step
            step = await self._ended(run, step, job)
            if step.state == "cancelled":
                # Taken out of the queue by hand: the user stepped in.
                await self._to(run, model.PAUSED, "user", quiet=True, always=True)
            elif ((job or {}).get("error") or {}).get("type") == "unresolved":
                await self._unresolved(run, step.error)
            elif step.images > 1:
                # It can't be held to one: not again unless the user says so.
                why = f"Its workflow made {step.images} images at once"
                await self._to(run, model.PAUSED, "outside", why, always=True)
            if step.state != "made":
                return None
        state = await self._arrived(run, step)
        if state is None:
            return step
        error = {
            "missing": "Its image was deleted, or isn't in any library",
            "hidden": "Its image is hidden",
        }.get(state, "")
        await store.settle(
            run.id, step, state=state, error=error, settled_at=time.time()
        )
        return None

    async def _unresolved(self, run: Run, why: str) -> None:
        """ComfyUI never said whether it took a step: the user decides if it
        is made again. A run a restart paused says so now, too."""
        await self._to(run, model.PAUSED, "comfyui", why, always=True)
        await store.move(
            run.id, (model.PAUSED,), model.PAUSED, "comfyui", why, why="restart"
        )

    async def _ended(self, run: Run, step: Step, job: dict[str, Any] | None) -> Step:
        """The step after its request ended (or went with its batch): what it
        made is what it costs, and one ComfyUI never took costs nothing. Only
        a batch never sent is ever deleted while its run goes on."""
        now = time.time()
        sent = job is not None and job["prompt_id"] is not None
        cost = max(1, len(job["outputs"])) if job and sent else 0
        if job is None or job["state"] == "cancelled":
            values = {"state": "cancelled", "images": cost, "settled_at": now}
        elif job["state"] == "done" and job["outputs"]:
            values = {
                "state": "made",
                "images": len(job["outputs"]),
                "image_id": job["outputs"][0],
                "seconds": job["seconds"],
                "cold": job["cold"],
            }
        else:
            said = (job["error"] or {}).get("message")
            if job["state"] == "lost":
                said = said or "ComfyUI lost it"
            elif job["state"] == "done":
                said = "ComfyUI returned no image"
            values = {
                "state": "failed",
                "images": cost,
                "error": str(said or "It failed")[:500],
                "seconds": job["seconds"],
                "cold": job["cold"],
                "settled_at": now,
            }
        await store.settle(run.id, step, **values)
        return replace(step, **values)

    async def _arrived(self, run: Run, step: Step) -> str | None:
        """Whether the library has a made image: ``done``, ``hidden`` or
        ``missing``; None while that can still change."""
        im = t.images
        q = sa.select(
            im.c.thumb_key,
            visibility.not_quarantined().label("kept"),
            visibility.within_filter().label("within"),
            visibility.image_level().label("level"),
        ).where(im.c._id == step.image_id)
        async with async_conn() as conn:
            row = (await conn.execute(q)).first()
        if row is None:
            late = self._elapsed(run.id, "row", step.n) >= ARRIVE_SECONDS
            return "missing" if late else None
        if not row.kept:
            return "hidden"
        late = self._elapsed(run.id, "thumb", step.n) >= ARRIVE_SECONDS
        thumb = storage_fs.thumb_path(row.thumb_key) if row.thumb_key else None
        if thumb is None and not late:
            return None
        if row.within:
            return "done"
        # Of no level until its tags are read: the filter hides it till then.
        if row.level is None and not late:
            if (await ai_settings.get_ai_settings()).get("auto_tag"):
                return None
        return "hidden"

    # -- the next step ---------------------------------------------------------

    async def _advance(self, run: Run, steps: list[Step]) -> None:
        """A running run with nothing open: its next step, or why there is
        none."""
        await self._clock(run)
        if run.time_up():
            await self._to(run, model.ENDED, "time")
            return
        if model.failing(steps, run):
            last = steps[-1].error
            await self._to(run, model.PAUSED, "failures", last)
            return
        if not await self._reachable(run):
            return
        approved = next((s for s in steps if s.state == "approved"), None)
        if approved is not None:
            await self._queue(run, steps, approved)
            return
        if model.baseline_step(steps) is None:
            await self._propose(run, steps, None)
            return
        try:
            move = await self._ask(run, steps)
        except Exception:
            log.exception("Planning run %s failed", run.id)
            await self._to(run, model.ENDED, "error", "Something went wrong")
            return
        # Only a change of mode can have come in while it stays running (any
        # other cancels the planner), and it counts from this step on.
        now = await store.load(run.id)
        if (
            move is None
            or now is None
            or now.state != model.RUNNING
            or now.rev != run.rev
        ):
            return
        run = now
        if isinstance(move, model.Next):
            await self._propose(run, steps, move)
            return
        if isinstance(move, model.Again):
            await store.save(run, move.notes, move.progress)
            self._wake.set()
            return
        state = {
            model.Wait: model.WAITING,
            model.Pause: model.PAUSED,
            model.End: model.ENDED,
        }[type(move)]
        await self._to(
            run,
            state,
            move.reason,
            move.detail,
            notes=move.notes,
            progress=move.progress,
        )

    async def _ask(self, run: Run, steps: list[Step]) -> model.Move | None:
        """The planner's answer; None when the user stepped in meanwhile, or
        the time ran out."""
        task = asyncio.create_task(_PLANNERS[run.kind].next(run, steps))
        self._planning[run.id] = task
        try:
            # A press between the read of the run and here cancelled nothing.
            now = await store.load(run.id)
            if now is None or now.rev != run.rev:
                task.cancel()
            left = run.max_seconds - run.seconds()
            # Its time is saved as it goes: a restart loses little of it.
            while not (
                await asyncio.wait({task}, timeout=max(0, min(left, CLOCK_EVERY)))
            )[0]:
                left -= CLOCK_EVERY
                if left <= 0:
                    task.cancel()
                    await asyncio.wait({task})
                    break
                await store.tick_clock(run.id)
        except asyncio.CancelledError:
            task.cancel()
            raise
        finally:
            self._planning.pop(run.id, None)
        return None if task.cancelled() else task.result()

    async def _propose(
        self, run: Run, steps: list[Step], move: model.Next | None
    ) -> None:
        """The step ``move`` asks for (None: the baseline's own), queued, or
        in a Supervised experiment held for the user."""
        if why := model.over(run, steps):
            await self._to(run, model.ENDED, why)
            return
        parent = None if move is None else move.parent
        body = replay_body(run.baseline["inputs"]) if move is None else move.body
        n = max((s.n for s in steps), default=-1) + 1
        data = {} if move is None else {**move.data, "label": move.label}
        built_on = experiments.step_of(steps, parent) if parent is not None else None
        if built_on and "seed" in built_on.data:
            # A seed the run tried and kept goes on.
            data = {"seed": built_on.data["seed"], **data}
        step = Step(n, "", parent, {}, data=data, created_at=time.time())
        try:
            step, _, _ = await self._built(run, steps, step, body)
        except permit.Refused as e:
            await self._to(run, model.PAUSED, "outside", str(e))
            return
        if move is not None:
            saved = await store.save(run, move.notes, move.progress)
            if saved is None:
                return
            run = saved
            if any(s.state == "skipped" and _same(s, step) for s in steps):
                await self._to(
                    run, model.PAUSED, "stalled", "It proposed what you skipped"
                )
                return
            if run.mode == model.SUPERVISED:
                if await store.hold(run, replace(step, state="proposed")):
                    self._announce(run, model.WAITING, "approve")
                return
        await self._queue(run, steps, step)

    async def _built(
        self, run: Run, steps: list[Step], step: Step, body: dict[str, Any]
    ) -> tuple[Step, BatchPlan, dict[str, Any]]:
        """The step with the inputs ``body`` makes and how they differ, held
        against what was approved. Raises :class:`permit.Refused`."""
        gen = await load_generator(run.baseline["generator_id"])
        if gen is None or not store.fits(run, gen):
            raise permit.Refused(_unfit(gen))
        try:
            seed = step.data.get("seed", run.baseline["seed"])
            plan = one_plan(gen, body, seed, (run.id, step.n))
        except Invalid as e:
            raise permit.Refused(str(e)) from e
        inputs = plan.inputs
        parent = next((s for s in steps if s.n == step.parent), None)
        if step.parent is not None and parent is None:
            raise permit.Refused("It builds on a step that isn't there")
        draft = step.data.get("lever") == "draft"
        permit.check(run, parent.inputs if parent else None, inputs, draft)
        base = _snapshot(run, gen, run.baseline["inputs"])
        mine = _snapshot(run, gen, inputs)
        step = replace(
            step,
            inputs=inputs,
            recipe=calibration.effective(gen, inputs),
            changes=_changes(base, mine, _said(steps, step)),
            change=_changes(_snapshot(run, gen, parent.inputs), mine, _said([], step))
            if parent
            else [],
        )
        return step, plan, gen

    async def _queue(self, run: Run, steps: list[Step], step: Step) -> None:
        """Reserves the step and inserts its batch, in one transaction. What
        may change is checked on exactly what is queued, an approved step's
        too: its workflow can have changed since it was proposed."""
        try:
            step, plan, gen = await self._built(
                run, steps, step, replay_body(step.inputs)
            )
        except permit.Refused as e:
            await store.drop(run.id, step.n, str(e))
            await self._to(run, model.PAUSED, "outside", str(e))
            return

        async def reserve(conn: Any, batch_id: int) -> None:
            await store.reserve(conn, run, step, batch_id)

        try:
            await self.manager.queue_step(gen, plan, _name(run, step), reserve)
        except store.NotReserved as e:
            if e.why != "state":
                await self._to(run, model.ENDED, e.why)
        except (Unavailable, Invalid) as e:
            await self._to(run, model.PAUSED, "comfyui", str(e))

    async def _to(
        self,
        run: Run,
        state: str,
        reason: str,
        detail: str = "",
        *,
        quiet: bool = False,
        always: bool = False,
        notes: dict[int, dict[str, Any]] | None = None,
        progress: dict[str, Any] | None = None,
    ) -> None:
        """Takes a running run out of ``running``, and says so once, unless
        the user did it. What was decided on an older state of it is dropped,
        but not what follows from something that happened (``always``)."""

        async def put(conn: Any) -> None:
            await store.note(conn, run.id, notes or {})

        kept = {} if progress is None else {"progress": progress}
        moved = await store.move(
            run.id,
            (model.RUNNING,),
            state,
            reason,
            detail,
            rev=None if always else run.rev,
            also=put,
            **kept,
        )
        if moved and not quiet:
            self._announce(run, state, reason)

    def _announce(self, run: Run, state: str, reason: str) -> None:
        bad = state == model.PAUSED or reason == "error"
        activity.announce(
            "run",
            status="error" if bad else "done",
            run_id=run.id,
            run_kind=run.kind,
            thread=run.thread,
            state=state,
            reason=reason,
        )

    # -- the user --------------------------------------------------------------

    async def view(self, run_id: str) -> dict[str, Any]:
        return await views.view(await store.get(run_id), self.manager)

    async def _after(self, run_id: str) -> dict[str, Any]:
        """The run once what the user did has been taken up."""
        self.wake()
        return await self.view(run_id)

    async def start_run(self, asked: dict[str, Any]) -> dict[str, Any]:
        """Start: keeps the run as approved, and begins. The same id again
        answers the run it already is. Raises Invalid, Unavailable or
        :class:`store.Active`."""
        run_id = store.key(asked.get("id"), "run's id")
        if await store.load(run_id) is not None:
            return await self.view(run_id)
        other = await store.active()
        if other is not None and other.id != run_id:
            raise store.Active(other.id)
        thread = asked.get("thread")
        if thread is not None:
            store.key(thread, "conversation's key")
        if asked.get("private") or asked["body"].get("private"):
            raise Invalid("A private turn can't start a run")
        kind, planner = asked.get("kind"), _PLANNERS.get(asked.get("kind") or "")
        if planner is None:
            raise Invalid("This kind of run isn't available")
        mode = None
        if kind == model.EXPERIMENT:
            mode = asked.get("mode") or model.SUPERVISED
            if mode not in model.MODES:
                raise Invalid("Unknown mode")
        cap, limit = asked["max_images"], asked["max_seconds"]
        if not 1 <= cap <= MAX_IMAGES:
            raise Invalid(f"A run makes 1 to {MAX_IMAGES} images")
        if not 1 <= limit <= MAX_SECONDS:
            raise Invalid("A run takes at most a day")
        gen = await self.workflow(asked["body"])
        if why := await one_image(gen):
            raise Invalid(why)
        if not await self.manager.check():
            raise Unavailable("Can't reach ComfyUI")
        if not (await comfy_settings.get_settings()).get("output_library_id"):
            raise Invalid("Set ComfyUI's output folder first")
        baseline, first = await self.baseline(gen, asked["body"], asked.get("image"))
        locks = list(asked.get("locks") or [])
        if asked.get("lock_negative") and "Negative" not in locks:
            locks.append("Negative")
        approved = await planner.approve(
            model.Asked(
                plan=asked.get("plan") or {},
                allowed=list(asked.get("allowed") or []),
                locks=locks,
                goal=asked.get("goal") or "",
                inputs=baseline["inputs"],
                generator=gen,
                keep=list(asked.get("keep") or []),
                references=list(asked.get("references") or []),
                thread=thread,
            )
        )
        now = time.time()
        run = Run(
            id=run_id,
            kind=kind,
            mode=mode,
            thread=thread,
            state=model.RUNNING,
            reason=None,
            detail="",
            rev=0,
            goal=asked.get("goal") or "",
            plan=approved.plan,
            allowed=approved.allowed,
            locks=locks,
            baseline=baseline,
            max_images=cap,
            max_seconds=float(limit),
            progress=approved.progress,
            seconds_used=0.0,
            clock_at=time.monotonic(),
            retry_from=-1,
            created_at=now,
        )
        await store.create(run, first)
        return await self._after(run_id)

    async def workflow(self, body: dict[str, Any]) -> dict[str, Any]:
        gen = await load_generator(body.get("generator_id") or BUILTIN_ID)
        if gen is None:
            raise Invalid("Unknown workflow")
        if not gen["ready"]:
            raise Invalid("Run the workflow's test first")
        return gen

    async def baseline(
        self, gen: dict[str, Any], body: dict[str, Any], image: str | None
    ) -> tuple[dict[str, Any], Step | None]:
        """The recipe as it stands with its seed settled, and its step when
        ``image`` already is what it would make: alone in its request (one of
        several isn't made again alone), with the same recipe and seed."""
        asked = body.get("seed") or {}
        fixed = asked.get("value") if asked.get("mode") == "fixed" else None
        source = None
        if image:
            async with async_conn() as conn:
                source = await batch_of_image(conn, image)
                private = await private_image(conn, image)
            if private:
                raise Invalid("An image from a private turn can't start a run")
        alone = source is not None and await _alone(image, source)
        seed = fixed % SEED_MAX if fixed is not None else None
        if seed is None:
            seed = source["seed"] if source and alone else seeds_for(1)[0]
        inputs = one_plan(gen, body, seed).inputs
        first = None
        if (
            source is not None
            and alone
            and source["seed"] == seed
            and source["generator_id"] == gen["_id"]
            and not await _edited_since(gen, source["id"])
            and _recipe(gen, source["inputs"]) == _recipe(gen, inputs)
        ):
            first = await self._first(image, inputs, calibration.effective(gen, inputs))
        return {
            "generator_id": gen["_id"],
            "graph": graph_hash(gen),
            "inputs": inputs,
            "checkpoint": calibration.checkpoint_of(gen, inputs),
            "seed": seed,
            "image": image,
        }, first

    async def _first(
        self, image: str, inputs: dict[str, Any], recipe: dict[str, Any]
    ) -> Step | None:
        """Step 0 as an image that is there already, if it can be shown."""
        r, o = t.generation_requests, t.generation_outputs
        rt, rl = t.generation_run_times, t.generation_run_loads
        q = (
            sa.select(rt.c.seconds, rl.c.cold)
            .select_from(
                o.join(r, r.c._id == o.c.request_id)
                .outerjoin(rt, rt.c.request_id == r.c._id)
                .outerjoin(rl, rl.c.request_id == r.c._id)
            )
            .where(o.c.image_id == image)
            .order_by(r.c._id.desc())
            .limit(1)
        )
        async with async_conn() as conn:
            seen = (
                await conn.execute(
                    sa.select(t.images.c._id).where(
                        t.images.c._id == image, visibility.visible()
                    )
                )
            ).first()
            took = (await conn.execute(q)).first()
        if seen is None:
            return None
        now = time.time()
        return Step(
            0,
            "done",
            None,
            inputs,
            image_id=image,
            seconds=took.seconds if took else None,
            cold=took.cold if took else None,
            created_at=now,
            settled_at=now,
            recipe=recipe,
        )

    async def pause(self, run_id: str) -> dict[str, Any]:
        run = await store.get(run_id)
        async with self.manager.sending:
            paused = await store.move(run_id, (model.RUNNING,), model.PAUSED, "user")
        if not paused:
            run = await store.get(run_id)
            if run.state != model.PAUSED:
                raise Invalid("Only a running run can be paused")
        return await self._after(run_id)

    async def resume(self, run_id: str) -> dict[str, Any]:
        run = await store.get(run_id)
        if run.state == model.RUNNING:
            return await self.view(run_id)
        if run.state != model.PAUSED:
            raise Invalid("Only a paused run can go on")
        if not await self.manager.check():
            raise Unavailable("Can't reach ComfyUI")
        steps = await store.steps_of(run_id)
        seen = max((s.n for s in steps), default=-1)
        await store.move(run_id, (model.PAUSED,), model.RUNNING, retry_from=seen)
        return await self._after(run_id)

    async def stop_run(self, run_id: str) -> dict[str, Any]:
        await store.get(run_id)
        async with self.manager.sending:
            await store.move(
                run_id, (model.RUNNING, model.WAITING, model.PAUSED), model.STOPPING
            )
        self.wake()
        # Now, not at the next pass: the answer says whether it is stopped.
        await self.tick()
        return await self._after(run_id)

    async def set_mode(self, run_id: str, mode: str) -> dict[str, Any]:
        """Supervised or Auto from the next step on: one already held stays
        so."""
        run = await store.get(run_id)
        if run.kind != model.EXPERIMENT:
            raise Invalid("Only an experiment has a mode")
        if mode not in model.MODES:
            raise Invalid("Unknown mode")
        if run.state == model.ENDED:
            raise Invalid("This run has ended")
        await store.set_mode(run_id, mode)
        return await self.view(run_id)

    async def decide(self, run_id: str, n: int, approve: bool) -> dict[str, Any]:
        """The user's word on the held step ``n``. Said again, or of a step
        no longer held, it does nothing more."""
        run = await store.get(run_id)
        state = "approved" if approve else "skipped"
        if await store.decide(run, n, state):
            return await self._after(run_id)
        step = next((s for s in await store.steps_of(run_id) if s.n == n), None)
        if step is None or step.parent is None:
            raise Invalid("No such step to approve")
        if (step.state == "skipped") == approve:
            raise Invalid(
                "This step was skipped" if approve else "This step was approved"
            )
        return await self.view(run_id)

    async def _experiment(self, run_id: str) -> tuple[Run, list[Step]]:
        run = await store.get(run_id)
        if run.kind != model.EXPERIMENT:
            raise Invalid("Only an experiment has a best image")
        return run, await store.steps_of(run_id)

    async def _shown(self, run_id: str, n: int) -> None:
        view = await self.view(run_id)
        if any(s["n"] == n and s["state"] != "done" for s in view["steps"]):
            raise Invalid("That image can't be seen any more")

    async def _changed(
        self,
        run: Run,
        notes: experiments.Notes,
        progress: dict[str, Any],
        to: str,
        *,
        also: store.Also | None = None,
    ) -> None:
        """Keeps what the user said of the images, the run going on to
        ``to``. A step still held for them goes when the best did."""
        moved = progress.get("best", 0) != experiments.best(run)

        async def put(conn: Any) -> None:
            await store.note(conn, run.id, notes)
            if moved:
                await store.withdraw(conn, run.id)
            if also is not None:
                await also(conn)

        stays = to == run.state
        if not await store.move(
            run.id,
            (run.state,),
            to,
            run.reason if stays else None,
            run.detail if stays else "",
            rev=run.rev,
            also=put,
            progress=progress,
        ):
            raise Invalid("This run changed meanwhile")

    async def verdict(self, run_id: str, n: int, verdict: str) -> dict[str, Any]:
        """The user's word on step ``n`` against the best it was held to:
        what the run waits for, or in place of the model's reading. Said
        again, it does nothing more."""
        run, steps = await self._experiment(run_id)
        said = experiments.judge(run, steps, n, verdict)
        if said is None:
            return await self.view(run_id)
        notes, progress, against = said
        await self._shown(run_id, n)
        held = run.state == model.WAITING and run.reason == "approve"
        moved = progress["best"] != experiments.best(run)
        go_on = experiments.asking(run) is not None or (held and moved)
        planner, step = judge(), experiments.step_of(steps, n)
        beside = experiments.step_of(steps, against)

        async def record(conn: Any) -> None:
            if planner is not None and step is not None and beside is not None:
                await planner.judged(conn, run, step, beside, verdict)

        await self._changed(
            run, notes, progress, model.RUNNING if go_on else run.state, also=record
        )
        return await self._after(run_id)

    async def make_best(self, run_id: str, n: int) -> dict[str, Any]:
        """The user makes step ``n`` the one to build on. After the end it
        only changes which is shown as the best."""
        run, steps = await self._experiment(run_id)
        if run.state == model.STOPPING:
            raise Invalid("This run is stopping")
        chosen = experiments.choose(run, steps, n)
        if chosen is None:
            return await self.view(run_id)
        await self._shown(run_id, n)
        # What it waited for was about the images as they were.
        to = model.RUNNING if run.state == model.WAITING else run.state
        await self._changed(run, *chosen, to)
        return await self._after(run_id)

    async def set_traits(
        self, run_id: str, traits: list[str], was: list[str] | None = None
    ) -> dict[str, Any]:
        """The user puts right what an image must have to match (``was``: the
        list they changed, refused when it isn't the run's any more). The images
        are looked at again on the new list, and what was held or waited for
        on the old one goes."""
        run, steps = await self._experiment(run_id)
        if run.state in (model.STOPPING, model.ENDED):
            raise Invalid("This run has ended")
        if not run.progress.get("traits"):
            raise Invalid("There is nothing listed to match yet")
        if was is not None and was != views.traits(run):
            raise Invalid("These were changed meanwhile. Look at them again.")
        wanted = list(dict.fromkeys(k for x in traits if (k := " ".join(x.split()))))
        if not wanted:
            raise Invalid("Leave at least one")
        if wanted == run.progress["traits"]:
            return await self.view(run_id)
        progress = {
            **run.progress, "traits": wanted, "recheck": True,
            "since": max((s.n for s in steps), default=-1),
        }  # fmt: skip

        async def withdraw(conn: Any) -> None:
            await store.withdraw(conn, run.id)

        to = model.RUNNING if run.state == model.WAITING else run.state
        notes = {
            s.n: {"checks": None} for s in steps if s.data.get("checks") is not None
        }
        await self._changed(run, notes, progress, to, also=withdraw)
        return await self._after(run_id)

    async def pick(
        self, run_id: str, stage: int, step: int | None, then: str
    ) -> dict[str, Any]:
        """The user's pick of a sweep's stage: a step, or None to keep the
        setting as it was before the sweep tried it (after a closer look
        too). ``then``: ``next`` setting, ``closer`` values, or
        ``finish``. Picked again the same, it does nothing more."""
        run = await store.get(run_id)
        if run.kind != model.SWEEP:
            raise Invalid("Only a calibration has a pick")
        stages = run.progress["stages"]
        steps = await store.steps_of(run_id)
        if not 0 <= stage < len(stages):
            raise Invalid("No such stage")
        choices = sweeps.tried(run, steps, stage)
        chosen = next(iter(choices), None) if step is None else step
        if stages[stage]["pick"] is not None:
            if stages[stage]["pick"] == chosen:
                return await self.view(run_id)
            raise Invalid("You already picked one")
        # What the run's answer asks, and nothing else.
        if stage != len(stages) - 1 or views.offered(run, steps) is None:
            raise Invalid("There is nothing to pick yet")
        if chosen not in choices:
            raise Invalid("That image isn't one of these")
        shown = next(s for s in (await self.view(run_id))["steps"] if s["n"] == chosen)
        if shown["state"] != "done":
            raise Invalid("That image can't be seen any more")

        picked = [*stages[:-1], {**stages[-1], "pick": chosen}]
        if then == "finish":
            following = None
        elif run.state == model.ENDED:
            raise Invalid("This run has ended")
        elif model.used(steps) >= run.max_images:
            raise Invalid("Its images are used up")
        elif then == "next":
            plan_stage = sweeps.upcoming(run)
            if plan_stage is None:
                raise Invalid("There is no other setting")
            following = sweeps.begin(plan_stage, chosen)
        elif then == "closer":
            values = sweeps.closer(run, steps, chosen)
            if not values:
                raise Invalid("There are no closer values to try")
            last = stages[-1]
            following = {
                "setting": last["setting"],
                "start": choices[chosen],
                "values": values,
                "base": chosen,
                "pick": None,
                "closer": True,
                "of": last["of"] if last["closer"] else stage,
            }
        else:
            raise Invalid("Unknown answer")
        progress = {"stages": [*picked, *([following] if following else [])]}
        # The baseline alone, every other value having failed, tells nothing.
        found = (
            await calibration.finding(run, steps, stage, chosen)
            if len(choices) > 1
            else None
        )

        async def keep(conn: Any) -> None:
            if found is not None:
                await calibration.keep(conn, found)

        to, reason = (model.RUNNING, None) if following else (model.ENDED, "finished")
        if run.state == model.ENDED:
            reason = run.reason
        if not await store.move(
            run_id, (run.state,), to, reason, rev=run.rev, also=keep, progress=progress
        ):
            raise Invalid("This run changed meanwhile")
        return await self._after(run_id)


# --- Recipes ------------------------------------------------------------------


def one_plan(
    gen: dict[str, Any],
    body: dict[str, Any],
    seed: int,
    stamp: tuple[str, int] | None = None,
) -> BatchPlan:
    """A queue body as one image with the run's seed."""
    return build_batch_inputs(
        {
            **body,
            "count": 1,
            "per_request": 1 if gen["slots"].get("batch_size") else None,
            "seed": {"mode": "fixed", "value": seed},
        },
        gen,
        {},
        run={"id": stamp[0], "step": stamp[1]} if stamp else None,
    )


def _unfit(gen: dict[str, Any] | None) -> str:
    return "Its workflow was deleted" if gen is None else "Its workflow was edited"


def _snapshot(run: Run, gen: dict[str, Any], inputs: dict[str, Any]) -> dict[str, Any]:
    return from_batch(
        inputs,
        gen,
        seed=(inputs.get("seed") or {}).get("value", run.baseline["seed"]),
        index=0,
        images=1,
        generator_id=run.baseline["generator_id"],
    )


def _said(steps: list[Step], step: Step) -> list[dict[str, Any]]:
    """The changes the planner named for ``step`` and the ones it builds on,
    in order: a swap is one change, not a removal and an addition."""
    parent = experiments.step_of(steps, step.parent) if step.parent else None
    before = _said(steps, parent) if parent else []
    return [*before, *(step.data.get("proposed") or [])]


def _changes(
    base: dict[str, Any], mine: dict[str, Any], said: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    found = diff(base, mine, said) if said else diff(base, mine)
    return [{k: v for k, v in c.items() if k != "by"} for c in found]


def _same(a: Step, b: Step) -> bool:
    """The same change, whichever step it was made to. A new seed has none
    to tell it by."""
    return bool(a.change) and a.change == b.change


def _name(run: Run, step: Step) -> str:
    what = "Calibration" if run.kind == model.SWEEP else "Experiment"
    label = step.data.get("label") or ("baseline" if step.parent is None else "")
    return f"{what}, {label or f'step {step.n}'}"


def _recipe(gen: dict[str, Any], inputs: dict[str, Any]) -> dict[str, Any]:
    """All that ComfyUI is told of a recipe but its seed, what it leaves to
    the workflow filled in."""
    graph, slots = gen["graph"], gen["slots"]
    sampling = inputs.get("sampling") or {}
    given = {
        **{k: inputs.get(k) for k in ("checkpoint", "width", "height")},
        **{k: sampling.get(k) for k in SAMPLING},
    }
    return {
        "positive": inputs.get("positive_text"),
        "negative": inputs.get("negative_text"),
        "loras": [
            *(c["lora"] for c in characters_of(inputs) if c.get("lora")),
            *(inputs.get("loras") or []),
        ],
        **{
            k: slot_value(graph, slots.get(k)) if v is None else v
            for k, v in given.items()
        },
    }


async def _alone(image: str | None, source: dict[str, Any]) -> bool:
    """``image`` is the one image of the request it came from."""
    r, o = t.generation_requests, t.generation_outputs
    if source["index"] != 0 or (source["images"] or 1) != 1:
        return False
    newest = (
        sa.select(r.c._id)
        .join(o, o.c.request_id == r.c._id)
        .where(o.c.image_id == image, r.c.batch_id == source["id"])
        .order_by(r.c._id.desc())
        .limit(1)
        .scalar_subquery()
    )
    async with async_conn() as conn:
        made = await conn.execute(
            sa.select(sa.func.count()).where(o.c.request_id == newest)
        )
        return made.scalar() == 1


async def _edited_since(gen: dict[str, Any], batch_id: int) -> bool:
    """A user's workflow changed after the batch ran (Moiré's own only
    changes with the app)."""
    if gen["kind"] == "builtin":
        return False
    b = t.generation_batches
    async with async_conn() as conn:
        at = (
            await conn.execute(sa.select(b.c.created_at).where(b.c._id == batch_id))
        ).scalar()
    return at is None or (gen.get("updated_at") or 0) > at


_engine: RunEngine | None = None


def get_run_engine() -> RunEngine:
    global _engine
    if _engine is None:
        _engine = RunEngine()
    return _engine


def reset_for_tests() -> None:
    global _engine
    _engine = None
