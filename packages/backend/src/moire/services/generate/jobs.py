"""Generation batches: turn a press of Queue into ComfyUI requests and track
them to the end.

ComfyUI's ``/queue`` and ``/history`` are the source of truth: a poll loop
(:meth:`GenerationManager.tick`, about once a second) moves each request from
queued to running to done / failed / cancelled / lost and records its outputs.
The websocket only adds live step progress and wakes the loop early, so a
missed event never loses state. One request of ours is in ComfyUI at a time
and batches run one after another, oldest first (a test run goes ahead of
them); the rest wait here as pending, which keeps cancel simple.

The first request of a batch is submitted inside :meth:`queue_batch`: if
ComfyUI rejects it, nothing is kept and the caller gets the node errors.
A run's step (:meth:`queue_step`) is only inserted there: the loop sends it in
its turn, if the run still runs by then, and what comes of it is read later.

The manager holds the connection and the poll state machine; the work it
hands off lives beside it: what a batch keeps (:mod:`generation_inputs`),
reading ComfyUI's history (:mod:`comfy_history`), where outputs land
(:mod:`generation_outputs`), Generator rows (:mod:`generators_store`) and
the state names (:mod:`generation_states`).
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncConnection

from ...database.db import async_conn, async_tx
from ...database import schema as t
from . import (
    builtin_generator,
    comfy_models,
    comfy_settings,
    estimate as generation_estimate,
    generator_test,
    model_profiles,
)
from ..metadata import gen_metadata
from .comfy_client import ComfyClient, ComfyError, ComfyRejected, ComfyUnreachable
from .comfy_history import (
    history_result,
    model_loaded,
    outputs_from_history,
    run_seconds,
)
from .. import activity
from .compose import batch_name
from .image_batch import (
    NOT_RUN,
    NOT_TEST,
    group_outputs,
    pnginfo_marks,
    image_batch,
    outputs_of,
    regroup,
)
from .errors import (
    GraphInvalid,
    Invalid,
    Rejected,
    Unavailable,
    annotate_node_errors,
)
from .inputs import (
    BatchPlan,
    build_batch_inputs,
    characters_of,
    replay_body,
    prompt_values,
)
from .outputs import fetch_missing, place_outputs
from .recipe_diff import graph_hash
from .runs import store as run_store
from ..llm import auto as llm_auto
from ..tags import index as tag_index
from .states import (
    CLEARED,
    FAILED,
    HIDDEN,
    IN_COMFY,
    REPLACED,
    RETRYABLE,
    UNFINISHED,
)
from .generators_store import load_generator
from .generator_graph import (
    GraphError,
    build_prompt,
    clear_display_text,
    drop_missing,
    family_pnginfo,
    fill_defaults,
)

log = logging.getLogger("moire.generate")

# Seconds between attempts to set up a connection that failed to (a missing
# certificate file, say): often enough to recover soon, not a log line a tick.
SETUP_RETRY = 60.0

# Order key: a batch that is a workflow's test run before the others.
TEST_FIRST = sa.desc(
    sa.func.coalesce(sa.func.json_extract(t.generation_batches.c.inputs, "$.test"), 0)
)


async def _outputs(conn: AsyncConnection, *where: sa.ColumnElement[bool]) -> set[str]:
    """The images the matching requests returned: read before their links go,
    to regroup after."""
    return set((await conn.execute(outputs_of(*where))).scalars())


class _Held(Exception):
    """The step wasn't sent: its run may not send it now (``store.may_send``)."""


#: How long a step ComfyUI never answered for is looked for there.
UNSURE_SECONDS = 30
UNRESOLVED = "ComfyUI never answered, so this image may or may not have been made"


class GenerationManager:
    def __init__(self) -> None:
        self.client: ComfyClient | None = None
        # Tests swap in an httpx.MockTransport / fake websocket connect.
        self.transport: httpx.AsyncBaseTransport | None = None
        self.ws_connect: Any = None
        self._classes: dict[str, Any] | None = None
        self._setup_failed = False
        self._setup_retry_at = 0.0
        self.connected = False
        self.error: str | None = None
        self.queue_remaining = 0
        self.progress: dict[str, dict[str, Any]] = {}
        # When ComfyUI started running each prompt (our clock): the run-time
        # estimate counts down from it.
        self.started: dict[str, float] = {}
        # The batch being made: it goes on before older ones (a retry) and
        # newer ones. Set only when this picks a batch (not a test run, not
        # one that slipped in while parking); after a restart, oldest first.
        self.current: int | None = None
        self._loop_task: asyncio.Task | None = None
        self._ws_task: asyncio.Task | None = None
        # Reading what the installed model files say of themselves.
        self._files_task: asyncio.Task | None = None
        self._wake = asyncio.Event()
        self._tick_lock = asyncio.Lock()
        # Held while a run's step is marked as sent and posted, and by what
        # stops the run: neither comes in the middle of the other. Never
        # taken with a transaction open.
        self.sending = asyncio.Lock()
        # When a step ComfyUI never answered for was first not found there.
        self._unsure: dict[str, float] = {}
        self._models_loaded = False
        # Poll cadence (s) with requests in flight / idle; tests shorten it.
        self.interval = 1.0
        self.idle_interval = 5.0

    # -- lifecycle -------------------------------------------------------------

    def start(self) -> None:
        if self._loop_task is None or self._loop_task.done():
            self._loop_task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        tasks = [t for t in (self._loop_task, self._ws_task, self._files_task) if t]
        for task in tasks:
            task.cancel()
        # Wait for them to end: one caught mid-configure could otherwise be
        # cancelled again by the loop's shutdown and never finish (it hung
        # the test suite's teardown).
        await asyncio.gather(*tasks, return_exceptions=True)
        if self.client:
            await self.client.aclose()

    async def configure(self) -> None:
        """(Re)build the client from settings; restart the websocket."""
        s = await comfy_settings.get_settings()
        if self._ws_task:
            self._ws_task.cancel()
            self._ws_task = None
        if self._files_task:
            self._files_task.cancel()
            self._files_task = None
        if self.client:
            await self.client.aclose()
        self.client = None
        self.connected = False
        self._models_loaded = False
        self._classes = None
        self.error = None
        if not s.get("address"):
            return
        self.client = ComfyClient(
            s["address"],
            s.get("headers") or {},
            ca_cert=s.get("ca_cert") or None,
            transport=self.transport,
        )
        if self._loop_task is not None:
            self._ws_task = asyncio.create_task(self._ws_loop(self.client))
        self._wake.set()

    async def check(self, *, refresh_models: bool = False) -> bool:
        """Ping ComfyUI; on (re)connect, refresh the model index."""
        if self.client is None:
            self.connected = False
            return False
        try:
            await self.client.system_stats()
        except (ComfyUnreachable, ComfyError) as e:
            self._down(str(e))
            return False
        self._up()
        if refresh_models or not self._models_loaded:
            try:
                await comfy_models.refresh(self.client)
                self._models_loaded = True
                self._read_files(self.client)
            except (ComfyUnreachable, ComfyError) as e:
                log.warning("ComfyUI model refresh failed: %s", e)
        return True

    def _read_files(self, client: ComfyClient) -> None:
        """Beside everything else: hundreds of files take a while, and until
        one is read its name speaks for it."""
        if self._files_task is None or self._files_task.done():
            self._files_task = asyncio.create_task(self._file_reads(client))

    async def _file_reads(self, client: ComfyClient) -> None:
        try:
            await model_profiles.read_files(client)
        except Exception:
            log.warning("Reading model files failed", exc_info=True)

    def _up(self) -> None:
        self.connected = True
        self.error = None

    def _down(self, error: str) -> None:
        if self.connected:
            log.info("ComfyUI unreachable: %s", error)
        self.connected = False
        self.error = error
        self._models_loaded = False

    async def _set_up(self) -> None:
        """configure(), kept from failing the loop: a failure (the certificate
        file's drive not mounted yet at boot, say) is shown in the status and
        retried on the next idle tick instead of leaving Moiré disconnected
        until someone presses Test."""
        try:
            await self.configure()
            self._setup_failed = False
        except Exception as e:
            # The whole traceback once; a retry that fails again is one line.
            if self._setup_failed:
                log.warning("ComfyUI configure failed again: %s", e)
            else:
                log.exception("ComfyUI configure failed")
            self._setup_failed = True
            self._setup_retry_at = time.monotonic() + SETUP_RETRY
            self.error = f"Couldn't set up the connection: {e}"

    async def _run(self) -> None:
        await self._set_up()
        while True:
            try:
                active = await self.tick()
            except Exception:
                log.exception("generation tick failed")
                active = False
            self._wake.clear()
            try:
                await asyncio.wait_for(
                    self._wake.wait(),
                    timeout=self.interval if active else self.idle_interval,
                )
            except asyncio.TimeoutError:
                pass

    async def _ws_loop(self, client: ComfyClient) -> None:
        while True:
            try:
                async for msg in client.events(connect=self.ws_connect):
                    self._on_event(msg)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                log.debug("ComfyUI websocket: %s", e)
            await asyncio.sleep(5)

    def _on_event(self, msg: dict[str, Any]) -> None:
        kind, data = msg.get("type"), msg.get("data") or {}
        if kind == "status":
            info = (data.get("status") or {}).get("exec_info") or {}
            self.queue_remaining = int(info.get("queue_remaining") or 0)
        elif kind == "progress" and data.get("prompt_id"):
            self.progress[data["prompt_id"]] = {
                "value": data.get("value"),
                "max": data.get("max"),
                "node": data.get("node"),
            }
        if kind == "execution_start" and data.get("prompt_id"):
            self.started.setdefault(data["prompt_id"], time.time())
        if kind in (
            "execution_success",
            "execution_error",
            "execution_interrupted",
            "execution_start",
        ):
            self._wake.set()

    # -- status ----------------------------------------------------------------

    def status(self) -> dict[str, Any]:
        return {
            "configured": self.client is not None,
            "connected": self.connected,
            "error": self.error,
            "busy": self.queue_remaining > 0,
            "queue_remaining": self.queue_remaining,
        }

    # -- the poll loop ---------------------------------------------------------

    async def tick(self) -> bool:
        """One pass: sync request states with ComfyUI, submit the next
        request of idle batches, then settle the Generator test gate (it
        follows the library, so it settles even with ComfyUI down). Returns
        whether anything is in flight."""
        async with self._tick_lock:
            try:
                return await self._step()
            finally:
                try:
                    await generator_test.settle_tests()
                except Exception:
                    # Not this tick's result: the next one tries again.
                    log.exception("Settling Generator tests failed")

    async def _step(self) -> bool:
        if (
            self.client is None
            and self._setup_failed
            and time.monotonic() >= self._setup_retry_at
        ):
            await self._set_up()
        if self.client is None:
            return False
        if not self.connected or not self._models_loaded:
            if not await self.check():
                return await self._has_unfinished()
        try:
            running, pending = await self.client.queue()
        except (ComfyUnreachable, ComfyError) as e:
            self._down(str(e))
            return await self._has_unfinished()
        self._up()
        self.queue_remaining = len(running) + len(pending)
        await self._sync(set(running), set(pending))
        await self._submit_next()
        return await self._has_unfinished()

    async def _has_unfinished(self, besides: int | None = None) -> bool:
        """Some request is still to finish (in a batch other than `besides`)."""
        r = t.generation_requests
        where = [r.c.state.in_(UNFINISHED)]
        if besides is not None:
            where.append(r.c.batch_id != besides)
        async with async_conn() as conn:
            row = (
                await conn.execute(sa.select(r.c._id).where(*where).limit(1))
            ).first()
        return row is not None

    async def _sync(self, running: set[str], pending: set[str]) -> None:
        assert self.client is not None
        r = t.generation_requests
        async with async_conn() as conn:
            rows = (
                await conn.execute(
                    sa.select(
                        r.c._id,
                        r.c.batch_id,
                        r.c.prompt_id,
                        r.c.state,
                        r.c.queued_at,
                    ).where(r.c.state.in_(IN_COMFY))
                )
            ).fetchall()
        for row in rows:
            pid = row.prompt_id
            if row.queued_at is None:
                # Known by its name from the next pass on.
                await self._look_for(row._id, pid)
                continue
            if pid in running:
                # The websocket's execution_start sets the start time; a
                # missed event (reconnect, restart) would leave the request
                # with no elapsed time, so the poll sets it too.
                self.started.setdefault(pid, time.time())
                if row.state != "running":
                    await self._set_state(row._id, "running")
                continue
            if pid in pending:
                continue
            entry = await self.client.history(pid)
            if entry is None:
                await self._set_state(row._id, "lost", finished=True)
                self.progress.pop(pid, None)
                self.started.pop(pid, None)
                await self._check_batch_last(row._id)
                continue
            await self._finalize(row._id, pid, entry)
        # Start times of prompts that are neither ours nor still in ComfyUI
        # (another client's, or one that ended without us finalizing it).
        keep = running | pending | {row.prompt_id for row in rows}
        for pid in [p for p in self.started if p not in keep]:
            del self.started[pid]
        await self._close_finished_batches()

    async def _look_for(self, request_id: int, pid: str) -> str | None:
        """What ComfyUI calls a step it never answered for: ``pid``, or a name
        of its own (kept then). None while it isn't there. It isn't sent
        again: after :data:`UNSURE_SECONDS` it is left as lost."""
        assert self.client is not None
        found = await self.client.find(pid)
        if found is not None:
            self._unsure.pop(pid, None)
            await self._set_state(
                request_id, "queued", prompt_id=found, queued_at=time.time()
            )
            return found
        now = time.monotonic()
        if now - self._unsure.setdefault(pid, now) >= UNSURE_SECONDS:
            del self._unsure[pid]
            error = {"type": "unresolved", "message": UNRESOLVED}
            await self._set_state(request_id, "lost", finished=True, error=error)
        return None

    async def _set_state(
        self, request_id: int, state: str, *, finished: bool = False, **extra: Any
    ) -> None:
        values: dict[str, Any] = {"state": state, **extra}
        if finished:
            values["finished_at"] = time.time()
        async with async_tx() as conn:
            await conn.execute(
                sa.update(t.generation_requests)
                .where(t.generation_requests.c._id == request_id)
                .values(**values)
            )

    async def _finalize(
        self, request_id: int, prompt_id: str, entry: dict[str, Any]
    ) -> None:
        state, error = history_result(entry)
        files = outputs_from_history(entry)
        s = await comfy_settings.get_settings()
        lib = s.get("output_library_id") or ""
        ids, fetch = await place_outputs(self.client, files, s)
        # Before the request ends: one cut short by a restart is found again.
        if fetch and lib and s.get("download_outputs", True):
            try:
                await fetch_missing(self.client, lib, fetch)
            except OSError:
                log.warning("Couldn't save an output", exc_info=True)
        node, every, by_run, private = await self._output_context(request_id)
        marked = indexed = False
        async with async_tx() as conn:
            had = await _outputs(conn, t.generation_requests.c._id == request_id)
            await conn.execute(
                sa.delete(t.generation_outputs).where(
                    t.generation_outputs.c.request_id == request_id
                )
            )
            if files:
                await conn.execute(
                    sa.insert(t.generation_outputs),
                    [
                        {
                            "request_id": request_id,
                            "idx": i,
                            "subfolder": sub,
                            "filename": name,
                            "image_id": ids[i],
                        }
                        for i, (sub, name) in enumerate(files)
                    ],
                )
                # Those a scan already indexed take their batch now; the rest
                # when they are.
                grouped = await conn.execute(group_outputs(ids))
                indexed = grouped.rowcount > 0
                # A plain batch's image at a path a run's had isn't a run's.
                marks = t.run_images
                unmarked = await conn.execute(
                    sa.delete(marks).where(marks.c.image_id.in_(ids))
                )
                marked = bool(by_run or unmarked.rowcount)
                if by_run:
                    now = time.time()
                    await conn.execute(
                        sa.insert(marks),
                        [{"image_id": i, "at": now} for i in dict.fromkeys(ids)],
                    )
                # The same for a private batch's.
                secret = t.private_images
                await conn.execute(sa.delete(secret).where(secret.c.image_id.in_(ids)))
                if private:
                    now = time.time()
                    await conn.execute(
                        sa.insert(secret),
                        [{"image_id": i, "at": now} for i in dict.fromkeys(ids)],
                    )
            if dropped := had.difference(ids):
                await conn.execute(regroup(dropped))
                indexed = True
            await conn.execute(
                sa.update(t.generation_requests)
                .where(t.generation_requests.c._id == request_id)
                .values(
                    state=state, error=error, finished_at=time.time(), progress=None
                )
            )
            await conn.execute(
                sa.delete(t.generation_run_times).where(
                    t.generation_run_times.c.request_id == request_id
                )
            )
            seconds = run_seconds(entry)
            if seconds is not None:
                await conn.execute(
                    sa.insert(t.generation_run_times).values(
                        request_id=request_id, seconds=seconds
                    )
                )
            await conn.execute(
                sa.delete(t.generation_run_loads).where(
                    t.generation_run_loads.c.request_id == request_id
                )
            )
            cold = model_loaded(entry, node)
            if cold is not None:
                await conn.execute(
                    sa.insert(t.generation_run_loads).values(
                        request_id=request_id, cold=cold
                    )
                )
        if marked or indexed:
            # What a checkpoint draws, or a tag's workflows, may have counted
            # it already.
            tag_index.invalidate(refresh=True)
        generation_estimate.forget()
        self.progress.pop(prompt_id, None)
        self.started.pop(prompt_id, None)
        if by_run:  # a run reads its images itself, if at all
            return
        try:
            await llm_auto.queue(
                ids,
                last=await llm_auto.batch_last(request_id),
                all_outputs=every,
                private=private,
            )
        except Exception:  # an LLM check never holds up Generate
            log.warning("Couldn't queue LLM checks", exc_info=True)

    def running_for(self, prompt_id: str | None) -> float | None:
        """Seconds since ComfyUI started ``prompt_id``; None until it has."""
        at = self.started.get(prompt_id) if prompt_id else None
        return max(0.0, time.time() - at) if at is not None else None

    async def _output_context(
        self, request_id: int
    ) -> tuple[str | None, bool, bool, bool]:
        """Checkpoint loader node, whether every output gets an LLM check (a
        Conversation batch of at most ``llm_auto.EVERY_OUTPUT_MAX`` images; a
        bigger one is left to the user's own setting), whether a run queued
        it, and whether its batch is private."""
        async with async_conn() as conn:
            row = (
                await conn.execute(
                    sa.select(
                        t.generation_batches.c.generator_id,
                        sa.func.json_extract(
                            t.generation_batches.c.inputs, "$.composer.conversation"
                        ),
                        sa.func.json_extract(t.generation_batches.c.inputs, "$.count"),
                        ~NOT_RUN,
                        sa.func.json_extract(
                            t.generation_batches.c.inputs, "$.private"
                        ),
                    )
                    .select_from(
                        t.generation_requests.join(
                            t.generation_batches,
                            t.generation_batches.c._id
                            == t.generation_requests.c.batch_id,
                        )
                    )
                    .where(t.generation_requests.c._id == request_id)
                )
            ).first()
        gen_id = row[0] if row else None
        gen = await load_generator(gen_id) if gen_id else None
        slot = (gen or {}).get("slots", {}).get("checkpoint")
        every = bool(row and row[1]) and int(row[2] or 0) <= llm_auto.EVERY_OUTPUT_MAX
        return (
            str(slot[0]) if slot else None,
            every,
            bool(row and row[3]),
            bool(row and row[4]),
        )

    async def _close_finished_batches(self) -> None:
        b, r = t.generation_batches, t.generation_requests
        open_ = (
            sa.select(r.c._id)
            .where(r.c.batch_id == b.c._id, r.c.state.in_(UNFINISHED))
            .exists()
        )
        async with async_tx() as conn:
            closed = (
                await conn.execute(
                    sa.update(b)
                    .where(b.c.state == "active", ~open_)
                    .values(state="finished")
                    .returning(
                        b.c._id,
                        b.c.name,
                        sa.func.coalesce(
                            sa.func.json_extract(b.c.inputs, "$.test"), 0
                        ).label("test"),
                        (~NOT_RUN).label("by_run"),
                    )
                )
            ).fetchall()
            # A test run is a workflow's check, watched where it was started;
            # a run announces itself once, not each of its images.
            ids = [row._id for row in closed if not (row.test or row.by_run)]
            if not ids:
                return
            o = t.generation_outputs
            made = (
                sa.select(sa.func.count())
                .where(o.c.request_id == r.c._id)
                .scalar_subquery()
            )
            counts = (
                await conn.execute(
                    sa.select(
                        r.c.batch_id,
                        sa.func.sum(sa.case((r.c.state == "done", 1), else_=0)),
                        sa.func.sum(sa.case((r.c.state.in_(FAILED), 1), else_=0)),
                        sa.func.sum(made),
                        sa.func.sum(sa.case((r.c.state == "cancelled", 1), else_=0)),
                    )
                    .where(r.c.batch_id.in_(ids))
                    .group_by(r.c.batch_id)
                )
            ).fetchall()
        names = {row._id: row.name for row in closed}
        for batch_id, done, failed, images, cancelled in counts:
            # Cancelled (all of it or the rest): whoever cancelled it knows.
            if cancelled or not (done or failed):
                continue
            activity.announce(
                "generate",
                status="error" if failed else "done",
                batch_id=batch_id,
                name=names[batch_id],
                images=int(images or 0),
                failed=int(failed or 0),
            )

    async def _submit_next(self) -> None:
        """With nothing of ours in ComfyUI, submit the lowest pending request
        of the first batch in line: test runs first, then the batch being
        made (so a retry on an old batch waits for it), then the oldest. A
        batch is done before the next starts."""
        r, b = t.generation_requests, t.generation_batches
        async with async_conn() as conn:
            busy = (
                await conn.execute(
                    sa.select(r.c._id).where(r.c.state.in_(IN_COMFY)).limit(1)
                )
            ).first()
            if busy:
                return
            row = (
                await conn.execute(
                    sa.select(
                        r.c.batch_id,
                        sa.func.min(r.c.idx).label("idx"),
                        sa.func.json_extract(b.c.inputs, "$.test").label("test"),
                    )
                    .select_from(r.join(b, b.c._id == r.c.batch_id))
                    .where(r.c.state == "pending", ~run_store.held(b.c.inputs))
                    .group_by(r.c.batch_id)
                    .order_by(
                        TEST_FIRST, r.c.batch_id != (self.current or -1), r.c.batch_id
                    )
                    .limit(1)
                )
            ).first()
        if row is None:
            return
        if not row.test:
            self.current = row.batch_id
        try:
            await self._submit(row.batch_id, row.idx)
        except Rejected as e:
            # That one fails; the next tick goes on with the same batch.
            await self._fail_request(row.batch_id, row.idx, e)
        except _Held:
            pass
        except (ComfyUnreachable, ComfyError) as e:
            self._down(str(e))

    async def _fail_request(self, batch_id: int, idx: int, e: Rejected) -> None:
        first = e.node_errors[0] if e.node_errors else {}
        error = {
            "node": first.get("node", ""),
            "class_type": first.get("class_type"),
            "type": e.kind,
            "message": "; ".join(
                f"{n['message']}: {n['details']}".strip(": ") for n in e.node_errors
            )
            or e.message,
        }
        r = t.generation_requests
        async with async_tx() as conn:
            await conn.execute(
                sa.update(r)
                .where(r.c.batch_id == batch_id, r.c.idx == idx)
                .values(
                    state="failed",
                    error=error,
                    prompt_id=None,
                    finished_at=time.time(),
                )
            )

    async def _submit(self, batch_id: int, idx: int) -> str:
        """Build and send one request. Raises Rejected (ComfyRejected or
        GraphInvalid) / ComfyUnreachable, or _Held for a step of a run that
        doesn't run any more.

        A run's step is marked as sent, under a prompt id of ours, before it
        is: a crash or a lost answer then leaves one to look for in ComfyUI
        (:meth:`_look_for`), never one sent twice."""
        assert self.client is not None
        b, r = t.generation_batches, t.generation_requests
        async with async_conn() as conn:
            batch = (await conn.execute(sa.select(b).where(b.c._id == batch_id))).one()
            req = (
                await conn.execute(
                    sa.select(r).where(r.c.batch_id == batch_id, r.c.idx == idx)
                )
            ).one()
        gen = await load_generator(batch.generator_id)
        if gen is None:
            raise GraphInvalid("Its workflow was deleted")
        inputs = batch.inputs
        values = {
            **prompt_values(inputs),
            "seed": req.seed,
            "width": inputs.get("width"),
            "height": inputs.get("height"),
            "batch_size": req.images,
            "checkpoint": inputs.get("checkpoint"),
            **(inputs.get("sampling") or {}),
        }
        try:
            graph = build_prompt(gen["graph"], gen["slots"], values)
        except GraphError as e:
            raise GraphInvalid(str(e)) from e
        source = None
        # A graph saved before setup cleaned it may still hold NaN.
        graph = gen_metadata.sanitize_json(graph)
        if gen["kind"] != "builtin":
            info = await self._node_info()
            if info:
                drop_missing(
                    graph, {n["class_type"] for n in graph.values()} - set(info)
                )
                fill_defaults(graph, info)
            clear_display_text(graph)
            source = gen.get("source")
        pnginfo = family_pnginfo(source, pnginfo_marks(inputs))
        if not inputs.get("run"):
            return await self._post(req._id, gen, graph, pnginfo)
        async with self.sending:
            ours = str(uuid.uuid4())
            await self._claim(req._id, ours, inputs["run"], gen)
            return await self._post(req._id, gen, graph, pnginfo, ours)

    async def _post(
        self,
        request_id: int,
        gen: dict[str, Any],
        graph: dict[str, Any],
        pnginfo: dict[str, Any] | None,
        ours: str | None = None,
    ) -> str:
        assert self.client is not None
        r = t.generation_requests
        try:
            pid = await self.client.queue_prompt(graph, pnginfo, ours)
        except ComfyRejected as e:
            e.node_errors = annotate_node_errors(e.node_errors, gen, graph)
            raise
        except ComfyUnreachable as e:
            if ours and isinstance(
                e.__cause__, (httpx.ConnectError, httpx.ConnectTimeout)
            ):
                # Never got there: it waits again.
                await self._unclaim(request_id)
            raise
        async with async_tx() as conn:
            await conn.execute(
                sa.update(r)
                .where(r.c._id == request_id)
                .values(
                    state="queued",
                    prompt_id=pid,
                    queued_at=time.time(),
                    graph=graph_hash(gen),
                )
            )
        return pid

    async def _claim(
        self, request_id: int, prompt_id: str, run: dict[str, Any], gen: dict[str, Any]
    ) -> None:
        """Mark a run's request as sent. Raises :class:`_Held` when its run
        may not send it, on the workflow ``gen`` as it is about to go."""
        r = t.generation_requests
        async with async_tx() as conn:
            done = await conn.execute(
                sa.update(r)
                .where(r.c._id == request_id, r.c.state == "pending")
                .values(state="queued", prompt_id=prompt_id, queued_at=None)
            )
            if not done.rowcount or not await run_store.may_send(conn, run, gen):
                raise _Held

    async def _unclaim(self, request_id: int) -> None:
        r = t.generation_requests
        async with async_tx() as conn:
            await conn.execute(
                sa.update(r)
                .where(r.c._id == request_id)
                .values(state="pending", prompt_id=None, queued_at=None)
            )

    # -- actions ---------------------------------------------------------------

    async def _node_info(self) -> dict[str, Any]:
        """ComfyUI's node classes and their inputs, read once per connection;
        empty when it won't say (then nothing is dropped or filled)."""
        if self._classes is None:
            assert self.client is not None
            try:
                self._classes = await self.client.node_info()
            except (ComfyError, ComfyUnreachable):
                return {}
        return self._classes

    async def _require_connection(self) -> dict[str, Any]:
        s = await comfy_settings.get_settings()
        if self.client is None:
            raise Unavailable("ComfyUI isn't set up")
        if not await self.check():
            raise Unavailable("Can't reach ComfyUI")
        if not s.get("output_library_id"):
            raise Invalid("Set ComfyUI's output folder first")
        return s

    async def queue_batch(
        self,
        body: dict[str, Any],
        *,
        test: bool = False,
        seeds: dict[str, Any] | None = None,
    ) -> int:
        """Create a batch and submit its first request. Raises Unavailable,
        Invalid or Rejected (then nothing is kept)."""
        s = await self._require_connection()
        gen_id = body.get("generator_id") or builtin_generator.BUILTIN_ID
        # A test image scanned since the last tick counts already.
        await generator_test.settle_tests(gen_id)
        gen = await load_generator(gen_id)
        if gen is None:
            raise Invalid("Unknown workflow")
        if not gen["ready"] and not test:
            raise Invalid("Run the workflow's test first")

        plan = build_batch_inputs(body, gen, s, test=test, seeds=seeds)
        async with self._tick_lock:
            batch_id = await self._insert_and_submit(
                gen, plan, (body.get("name") or "").strip()
            )
        self._wake.set()
        return batch_id

    async def queue_step(
        self,
        gen: dict[str, Any],
        plan: BatchPlan,
        name: str,
        reserve: Callable[[AsyncConnection, int], Awaitable[None]],
    ) -> int:
        """Insert the batch of a run's step, ``reserve`` counting it in the
        same transaction (what it raises undoes both). The loop sends it."""
        await self._require_connection()
        async with self._tick_lock:
            batch_id = await self._insert_and_submit(gen, plan, name, reserve)
        self._wake.set()
        return batch_id

    async def _insert_and_submit(
        self,
        gen: dict[str, Any],
        plan: BatchPlan,
        given: str,
        reserve: Callable[[AsyncConnection, int], Awaitable[None]] | None = None,
    ) -> int:
        """Caller holds ``_tick_lock``, so the loop can't see the new pending
        rows (and submit them too) or a stale queue snapshot (and call the new
        prompt lost). With ``reserve`` (a run's step) nothing is sent here."""
        b, r = t.generation_batches, t.generation_requests
        inputs = plan.inputs
        now = time.time()
        async with async_tx() as conn:
            res = await conn.execute(
                sa.insert(b).values(
                    name="",
                    auto_name=True,
                    generator_id=gen["_id"],
                    inputs=inputs,
                    state="active",
                    created_at=now,
                )
            )
            batch_id = int(res.inserted_primary_key[0])  # type: ignore[index]
            name = given or batch_name(
                number=batch_id,
                generator=gen["name"],
                characters=characters_of(inputs),
                extra=plan.name_words,
            )
            await conn.execute(
                sa.update(b)
                .where(b.c._id == batch_id)
                # A step's name is the run's: Queue again picks its own.
                .values(name=name, auto_name=not given or reserve is not None)
            )
            await conn.execute(
                sa.insert(r),
                [
                    {
                        "batch_id": batch_id,
                        "idx": i,
                        "seed": sd,
                        "images": n,
                        "state": "pending",
                    }
                    for i, (n, sd) in enumerate(zip(plan.sizes, plan.seeds))
                ],
            )
            if reserve is not None:
                await reserve(conn, batch_id)
        if reserve is not None:
            return batch_id
        # Sent now so ComfyUI checks the graph (a rejection keeps nothing),
        # then parked if other batches are ahead of it.
        try:
            pid = await self._submit(batch_id, 0)
        except Rejected:
            await self._delete_batch(batch_id)
            raise
        except (ComfyUnreachable, ComfyError) as e:
            await self._delete_batch(batch_id)
            self._down(str(e))
            raise Unavailable(str(e)) from e
        if inputs.get("test"):
            return batch_id
        if await self._has_unfinished(besides=batch_id):
            await self._park(batch_id, pid)
        else:
            self.current = batch_id
        return batch_id

    async def _park(self, batch_id: int, pid: str) -> None:
        """Take a batch's first request back out of ComfyUI's queue to wait
        its turn here. If ComfyUI has already started (or even finished) it,
        it stays and the poll loop follows it."""
        assert self.client is not None
        try:
            await self.client.delete_queued([pid])
        except (ComfyUnreachable, ComfyError) as e:
            # Still in ComfyUI's queue: it runs once out of turn.
            self._down(str(e))
            return
        try:
            running, _ = await self.client.queue()
            if pid in running or await self.client.history(pid) is not None:
                return
        except (ComfyUnreachable, ComfyError) as e:
            # Can't tell whether it ran first. Left as sent: at worst it's
            # called lost (and can be retried), never made twice.
            self._down(str(e))
            return
        r = t.generation_requests
        async with async_tx() as conn:
            await conn.execute(
                sa.update(r)
                .where(r.c.batch_id == batch_id, r.c.prompt_id == pid)
                .values(state="pending", prompt_id=None, queued_at=None)
            )

    async def _step_request(self, batch_id: int, run_id: str, n: int) -> Any:
        """The unfinished request of a run's step. Matched by the run and step
        its batch names, since a deleted batch's id can come back."""
        r, b = t.generation_requests, t.generation_batches
        async with async_conn() as conn:
            return (
                await conn.execute(
                    sa.select(r.c._id, r.c.batch_id, r.c.prompt_id, r.c.queued_at)
                    .select_from(r.join(b, b.c._id == r.c.batch_id))
                    .where(
                        b.c._id == batch_id,
                        sa.func.json_extract(b.c.inputs, "$.run.id") == run_id,
                        sa.func.json_extract(b.c.inputs, "$.run.step") == n,
                        r.c.state.in_(UNFINISHED),
                    )
                )
            ).first()

    async def withdraw(self, batch_id: int, run_id: str, n: int) -> bool:
        """Take back a run's step that wasn't sent yet, with its batch;
        whether it was."""
        async with self._tick_lock:
            req = await self._step_request(batch_id, run_id, n)
            if req is None or req.prompt_id is not None:
                return False
            await self._delete_batch(batch_id)
            return True

    async def halt(self, batch_id: int, run_id: str, n: int) -> None:
        """Stop a run's step, as far as ComfyUI confirms it: one never sent
        goes with its batch; one waiting there is taken out of its queue; one
        it runs is interrupted, and ends through its history. Unlike
        :meth:`cancel`, a request is only called cancelled once ComfyUI no
        longer has it. Can be asked again until it has ended; raises nothing
        when ComfyUI can't be reached."""
        async with self._tick_lock:
            req = await self._step_request(batch_id, run_id, n)
            if req is not None:
                await self._halt(req)

    async def _halt(self, req: Any) -> bool:
        """:meth:`halt` for one request, ``_tick_lock`` held; False when
        ComfyUI couldn't be asked, doesn't know of it (yet), or kept it queued."""
        pid = req.prompt_id
        if pid is None:
            await self._delete_batch(req.batch_id)
            return True
        if self.client is None:
            return False
        try:
            if req.queued_at is None:
                pid = await self._look_for(req._id, pid)
                if pid is None:
                    return False
            running, pending = await self.client.queue()
            if pid in pending:
                await self.client.delete_queued([pid])
                running, pending = await self.client.queue()
            if pid in running:
                # Accepted: it takes a moment to stop, and its history ends it.
                await self.client.interrupt(pid)
                return True
            if pid in pending:
                return False
            if await self.client.history(pid) is not None:
                return True
        except (ComfyUnreachable, ComfyError) as e:
            self._down(str(e))
            return False
        await self._set_state(req._id, "cancelled", finished=True)
        await self._close_finished_batches()
        return True

    async def _refuse_run(self, batch_id: int) -> None:
        async with async_conn() as conn:
            await run_store.refuse_going(conn, batch_id)

    async def _delete_batch(self, batch_id: int) -> None:
        async with async_tx() as conn:
            had = await _outputs(conn, t.generation_requests.c.batch_id == batch_id)
            await conn.execute(
                sa.delete(t.generation_batches).where(
                    t.generation_batches.c._id == batch_id
                )
            )
            if had:
                await conn.execute(regroup(had))
        if had:  # a tag's workflow counts name who made its images
            tag_index.invalidate()

    async def requeue(self, batch_id: int, *, private: bool = False) -> int:
        """Queue a batch's inputs again. A private one stays private;
        ``private`` makes it so (the browser knows it of a batch from before
        the mark)."""
        async with async_conn() as conn:
            row = (
                await conn.execute(
                    sa.select(t.generation_batches).where(
                        t.generation_batches.c._id == batch_id
                    )
                )
            ).first()
        if row is None:
            raise Invalid("Unknown batch")
        body = {
            **replay_body(row.inputs),
            "generator_id": row.generator_id,
            "name": None if row.auto_name else row.name,
        }
        body["private"] = private or bool(body["private"])
        return await self.queue_batch(body)

    async def more_seeds(
        self, image_id: str, count: int, *, private: bool = False
    ) -> int:
        """Queue ``count`` more images as the batch of ``image_id`` made it,
        each on a new seed. ``private`` as :meth:`requeue`."""
        b = t.generation_batches.c
        async with async_conn() as conn:
            row = (
                await conn.execute(
                    image_batch(
                        image_id, b._id, b.generator_id, b.inputs, b.name, b.auto_name
                    ).where(NOT_TEST)
                )
            ).first()
        if row is None:
            raise Invalid("Moiré didn't queue this image")
        body = {
            **replay_body(row.inputs),
            "generator_id": row.generator_id,
            "name": None if row.auto_name else row.name,
            "seed": {"mode": "random", "value": None},
            "count": count,
        }
        body["private"] = private or bool(body["private"])
        first = (row.inputs.get("seeds") or {}).get("batch") or row._id
        return await self.queue_batch(body, seeds={"of": image_id, "batch": first})

    async def retry(
        self, batch_id: int, request_id: int, *, single: bool = False
    ) -> None:
        async with self._tick_lock:
            await self._refuse_run(batch_id)
            await self._retry(batch_id, request_id, single=single)
        self._wake.set()

    async def retry_failed(self, batch_id: int) -> None:
        """Retry every failed or lost request of a batch, whole."""
        r = t.generation_requests
        async with self._tick_lock:
            await self._refuse_run(batch_id)
            async with async_conn() as conn:
                ids = (
                    (
                        await conn.execute(
                            sa.select(r.c._id)
                            .where(r.c.batch_id == batch_id, r.c.state.in_(FAILED))
                            .order_by(r.c.idx)
                        )
                    )
                    .scalars()
                    .all()
                )
            for request_id in ids:
                await self._retry(batch_id, request_id, single=False)
        self._wake.set()

    async def clear_failed(self, batch_id: int) -> bool:
        """Take a batch's failed requests (failed, lost, or done, with no
        images: what shows as failed) away for good. They are hidden, not
        deleted, so nothing hangs on a cascade. A batch left with nothing
        else is deleted; returns whether it was."""
        r, o = t.generation_requests, t.generation_outputs
        made = sa.select(o.c.request_id).where(o.c.request_id == r.c._id).exists()
        failed = sa.and_(r.c.state.in_((*FAILED, "done")), ~made)
        async with self._tick_lock:
            await self._refuse_run(batch_id)
            async with async_tx() as conn:
                await conn.execute(
                    sa.update(r)
                    .where(r.c.batch_id == batch_id, failed)
                    .values(state=CLEARED)
                )
                left = (
                    await conn.execute(
                        sa.select(r.c._id)
                        .where(r.c.batch_id == batch_id, r.c.state.not_in(HIDDEN))
                        .limit(1)
                    )
                ).first()
            if left is None:
                await self._delete_batch(batch_id)
        return left is None

    async def _retry(self, batch_id: int, request_id: int, *, single: bool) -> None:
        r = t.generation_requests
        async with async_conn() as conn:
            req = (
                await conn.execute(
                    sa.select(r).where(r.c._id == request_id, r.c.batch_id == batch_id)
                )
            ).first()
            outputs = (
                await conn.execute(
                    sa.select(sa.func.count())
                    .select_from(t.generation_outputs)
                    .where(t.generation_outputs.c.request_id == request_id)
                )
            ).scalar()
            top = (
                await conn.execute(
                    sa.select(sa.func.max(r.c.idx)).where(r.c.batch_id == batch_id)
                )
            ).scalar()
        if req is None or req.state not in RETRYABLE:
            raise Invalid("Only a finished request can be retried")
        if req.state == "done" and outputs:
            # Its images are in the library; retrying would drop them from the batch.
            raise Invalid("This request returned images")
        async with async_tx() as conn:
            if single and (req.images or 0) > 1:
                await conn.execute(
                    sa.update(r).where(r.c._id == request_id).values(state=REPLACED)
                )
                await conn.execute(
                    sa.insert(r),
                    [
                        {
                            "batch_id": batch_id,
                            "idx": (top or 0) + 1 + i,
                            "seed": req.seed,
                            "images": 1,
                            "state": "pending",
                        }
                        for i in range(req.images)
                    ],
                )
            else:
                had = await _outputs(conn, r.c._id == request_id)
                for table in (
                    t.generation_outputs,
                    t.generation_run_times,
                    t.generation_run_loads,
                ):
                    await conn.execute(
                        sa.delete(table).where(table.c.request_id == request_id)
                    )
                if had:
                    await conn.execute(regroup(had))
                await conn.execute(
                    sa.update(r)
                    .where(r.c._id == request_id)
                    .values(
                        state="pending",
                        prompt_id=None,
                        error=None,
                        progress=None,
                        queued_at=None,
                        finished_at=None,
                    )
                )
            await conn.execute(
                sa.update(t.generation_batches)
                .where(t.generation_batches.c._id == batch_id)
                .values(state="active")
            )
        generation_estimate.forget()

    async def cancel(self, batch_id: int, request_id: int | None = None) -> bool:
        """Cancel a batch's unfinished requests, or just one of them. A whole
        batch cancelled before any of it ran leaves nothing to keep, so it is
        deleted; returns whether it was. A going run's is only cancelled once
        ComfyUI confirms it (:meth:`halt`); raises Unavailable when it can't
        be asked."""
        async with self._tick_lock:
            async with async_conn() as conn:
                step = await run_store.going_step(conn, batch_id)
            if step is not None:
                req = await self._step_request(batch_id, *step)
                if req is None or request_id not in (None, req._id):
                    return False
                if req.prompt_id is None and request_id is not None:
                    await self._set_state(req._id, "cancelled", finished=True)
                    await self._close_finished_batches()
                elif not await self._halt(req):
                    raise Unavailable(
                        "ComfyUI hasn't confirmed the cancellation. The job is still in the queue. Try again in a moment."
                        if self.connected
                        else "Can't reach ComfyUI"
                    )
                self._wake.set()
                return req.prompt_id is None and request_id is None
            await self._cancel(batch_id, request_id)
            gone = request_id is None and not await self._ever_ran(batch_id)
            if gone:
                await self._delete_batch(batch_id)
        self._wake.set()
        return gone

    async def _ever_ran(self, batch_id: int) -> bool:
        """Some request of the batch may have run: it was sent to ComfyUI
        (the DB lags ComfyUI by a tick, so a sent one may be running already)
        or has a finished state. Parked requests were never sent."""
        r = t.generation_requests
        async with async_conn() as conn:
            row = (
                await conn.execute(
                    sa.select(r.c._id)
                    .where(
                        r.c.batch_id == batch_id,
                        sa.or_(
                            r.c.prompt_id.is_not(None),
                            r.c.state.not_in(("pending", "cancelled")),
                        ),
                    )
                    .limit(1)
                )
            ).first()
        return row is not None

    async def _cancel(self, batch_id: int, request_id: int | None) -> None:
        r = t.generation_requests
        scope = [r.c.batch_id == batch_id]
        if request_id is not None:
            scope.append(r.c._id == request_id)
        async with async_conn() as conn:
            rows = (
                await conn.execute(
                    sa.select(r.c._id, r.c.state, r.c.prompt_id).where(
                        *scope, r.c.state.in_(UNFINISHED)
                    )
                )
            ).fetchall()
        queued = [x.prompt_id for x in rows if x.state == "queued" and x.prompt_id]
        running = [x.prompt_id for x in rows if x.state == "running" and x.prompt_id]
        async with async_tx() as conn:
            await conn.execute(
                sa.update(r)
                .where(*scope, r.c.state.in_(("pending", "queued")))
                .values(state="cancelled", finished_at=time.time())
            )
        if self.client is not None:
            try:
                if queued:
                    await self.client.delete_queued(queued)
                if running:
                    # Older ComfyUI ignores the prompt_id and interrupts whatever
                    # runs, so only interrupt when ours is running right now.
                    # Its final state (cancelled) then comes from /history.
                    now_running, _ = await self.client.queue()
                    for pid in running:
                        if pid in now_running:
                            await self.client.interrupt(pid)
            except (ComfyUnreachable, ComfyError) as e:
                self._down(str(e))
        # A running request ends through /history and _finalize; one that
        # never ran ends here, so the batch's last image is queued now.
        if rows and not running:
            await self._check_batch_last(rows[0]._id)
        await self._close_finished_batches()

    async def _check_batch_last(self, request_id: int) -> None:
        """The batch's last image, for "check the last image", when the
        batch ended on a request that made none (cancelled, lost):
        ``_finalize`` only queues for a request that finished."""
        _, _, by_run, private = await self._output_context(request_id)
        if by_run:
            return
        try:
            last = await llm_auto.batch_last(request_id)
            if last:
                await llm_auto.queue([], last=last, private=private)
        except Exception:  # an LLM check never holds up Generate
            log.warning("Couldn't queue LLM checks", exc_info=True)


_manager: GenerationManager | None = None


def get_generation_manager() -> GenerationManager:
    global _manager
    if _manager is None:
        _manager = GenerationManager()
    return _manager


def reset_for_tests() -> None:
    global _manager
    _manager = None
    generation_estimate.forget()
