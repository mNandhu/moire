"""How a run's step goes to ComfyUI, and comes back out of it.

A step is counted in its run's budget and never made twice, so unlike another
request it is marked as sent, under a prompt id of ours, before it is. One
ComfyUI never answered for is looked for there, never sent again, and one is
only called cancelled once ComfyUI no longer has it.
"""

from __future__ import annotations

import asyncio
import time
from typing import TYPE_CHECKING, Any

import sqlalchemy as sa

from ....database import schema as t
from ....database.db import async_conn, async_tx
from ..comfy_client import ComfyError, ComfyUnreachable
from ..states import UNFINISHED
from . import store as run_store

if TYPE_CHECKING:
    from ..jobs import GenerationManager


class Held(Exception):
    """The step wasn't sent: its run may not send it now (``store.may_send``)."""


#: How long a step ComfyUI never answered for is looked for there.
UNSURE_SECONDS = 30
UNRESOLVED = "ComfyUI never answered, so this image may or may not have been made"


class StepSender:
    def __init__(self, manager: GenerationManager) -> None:
        self.manager = manager
        # Held while a step is marked as sent and posted, and by what stops
        # the run: neither comes in the middle of the other. Never taken with
        # a transaction open.
        self.lock = asyncio.Lock()
        # When a step ComfyUI never answered for was first not found there.
        self._unsure: dict[str, float] = {}

    async def look_for(self, request_id: int, pid: str) -> str | None:
        """What ComfyUI calls a step it never answered for: ``pid``, or a name
        of its own (kept then). None while it isn't there. It isn't sent
        again: after :data:`UNSURE_SECONDS` it is left as lost."""
        assert self.manager.client is not None
        found = await self.manager.client.find(pid)
        if found is not None:
            self._unsure.pop(pid, None)
            await self.manager.set_state(
                request_id, "queued", prompt_id=found, queued_at=time.time()
            )
            return found
        now = time.monotonic()
        if now - self._unsure.setdefault(pid, now) >= UNSURE_SECONDS:
            del self._unsure[pid]
            error = {"type": "unresolved", "message": UNRESOLVED}
            await self.manager.set_state(request_id, "lost", finished=True, error=error)
        return None

    async def claim(
        self, request_id: int, prompt_id: str, run: dict[str, Any], gen: dict[str, Any]
    ) -> None:
        """Mark a run's request as sent. Raises :class:`Held` when its run
        may not send it, on the workflow ``gen`` as it is about to go."""
        r = t.generation_requests
        async with async_tx() as conn:
            done = await conn.execute(
                sa.update(r)
                .where(r.c._id == request_id, r.c.state == "pending")
                .values(state="queued", prompt_id=prompt_id, queued_at=None)
            )
            if not done.rowcount or not await run_store.may_send(conn, run, gen):
                raise Held

    async def unclaim(self, request_id: int) -> None:
        r = t.generation_requests
        async with async_tx() as conn:
            await conn.execute(
                sa.update(r)
                .where(r.c._id == request_id)
                .values(state="pending", prompt_id=None, queued_at=None)
            )

    async def request(self, batch_id: int, run_id: str, n: int) -> Any:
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
        async with self.manager.tick_lock:
            req = await self.request(batch_id, run_id, n)
            if req is None or req.prompt_id is not None:
                return False
            await self.manager.delete_batch(batch_id)
            return True

    async def halt(self, batch_id: int, run_id: str, n: int) -> None:
        """Stop a run's step, as far as ComfyUI confirms it: one never sent
        goes with its batch; one waiting there is taken out of its queue; one
        it runs is interrupted, and ends through its history. Unlike
        :meth:`.GenerationManager.cancel`, a request is only called cancelled once ComfyUI no
        longer has it. Can be asked again until it has ended; raises nothing
        when ComfyUI can't be reached."""
        async with self.manager.tick_lock:
            req = await self.request(batch_id, run_id, n)
            if req is not None:
                await self.halt_request(req)

    async def halt_request(self, req: Any) -> bool:
        """:meth:`halt` for one request, the manager's ``tick_lock`` held; False when
        ComfyUI couldn't be asked, doesn't know of it (yet), or kept it queued."""
        pid = req.prompt_id
        if pid is None:
            await self.manager.delete_batch(req.batch_id)
            return True
        if self.manager.client is None:
            return False
        try:
            if req.queued_at is None:
                pid = await self.look_for(req._id, pid)
                if pid is None:
                    return False
            running, pending = await self.manager.client.queue()
            if pid in pending:
                await self.manager.client.delete_queued([pid])
                running, pending = await self.manager.client.queue()
            if pid in running:
                # Accepted: it takes a moment to stop, and its history ends it.
                await self.manager.client.interrupt(pid)
                return True
            if pid in pending:
                return False
            if await self.manager.client.history(pid) is not None:
                return True
        except (ComfyUnreachable, ComfyError) as e:
            self.manager.down(str(e))
            return False
        await self.manager.set_state(req._id, "cancelled", finished=True)
        await self.manager.close_finished_batches()
        return True

    async def refuse(self, batch_id: int) -> None:
        """Raise when a run that is still going made the batch."""
        async with async_conn() as conn:
            await run_store.refuse_going(conn, batch_id)
