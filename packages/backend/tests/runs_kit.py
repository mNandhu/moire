"""What the run tests share: a fake ComfyUI that is ready, images arriving in
the library as a scan brings them, and the engine driven by hand."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from typing import Any

import sqlalchemy as sa

from moire.database import schema as t
from moire.database.db import async_conn
from moire.services import activity
from moire.services.generate import comfy_settings, jobs as generation_jobs
from moire.services.generate.jobs import get_generation_manager
from moire.services.generate.runs import engine as run_engine, model, store
from moire.services.generate.runs.engine import get_run_engine
from moire.services.library import storage_fs
from tests.fake_comfy import FakeComfy

OUT = "OUT"
CKPT = "illustriousXL_v01.safetensors"
BODY = {
    "base": "1girl, solo, night, fog",
    "checkpoint": CKPT,
    "width": 832,
    "height": 1216,
    "sampling": {"cfg": 6, "steps": 28, "sampler": "euler", "scheduler": "normal"},
    "seed": {"mode": "fixed", "value": 100},
}


class Kit:
    def __init__(self, client: Any, fake: FakeComfy, seed: Any) -> None:
        self.client, self.fake, self.seed = client, fake, seed

    # -- the library and ComfyUI -----------------------------------------------

    async def scan(self, paths: list[str], **kw: Any) -> list[str]:
        """The output library's scan, thumbnails and all."""
        ids = [f"{OUT}:{p}" for p in paths]
        for image in ids:
            key = storage_fs.put_thumb(OUT, image, b"thumb")
            await asyncio.to_thread(
                self.seed,
                image,
                library_id=OUT,
                width=832,
                height=1216,
                thumb_key=key,
                **kw,
            )
        return ids

    async def ready(self) -> None:
        r = await self.client.post("/generate/generators/builtin/test", json={})
        assert r.status_code == 200, r.text
        await self.scan(self.fake.finish(self.fake.order[-1], images=1))
        await get_generation_manager().tick()

    async def turn(self) -> None:
        """One turn of both loops: what a run queued is sent, what ended is
        read."""
        await get_run_engine().tick()
        await get_generation_manager().tick()

    async def make(self, *, scan: bool = True, **kw: Any) -> None:
        """Has the next step queued and sent, plays it to its end and reads
        what came of it. What follows is the next pass's."""
        sent = len(self.fake.order)
        await self.turn()
        assert len(self.fake.order) == sent + 1, "nothing was sent"
        paths = self.fake.finish(self.fake.order[-1], **kw)
        await get_generation_manager().tick()
        if scan:
            await self.scan(paths)
        await self.read()

    async def read(self, run_id: str = "run-00001") -> None:
        """The part of a pass that settles the open step, alone."""
        run = await store.get(run_id)
        for step in await store.steps_of(run_id):
            if step.state in model.OPEN:
                await get_run_engine()._settle(run, step)

    async def restart(self) -> None:
        """The server gone and back, ComfyUI as it is."""
        await get_generation_manager().stop()
        generation_jobs.reset_for_tests()
        run_engine.reset_for_tests()
        await get_run_engine().recover()
        m = get_generation_manager()
        m.transport = self.fake.transport()
        await m.configure()

    # -- the API ---------------------------------------------------------------

    async def start(self, run_id: str = "run-00001", expect: int = 200, **kw: Any):
        body = {
            "id": run_id,
            "kind": "sweep",
            "body": BODY,
            "plan": {"stages": [{"setting": "cfg", "values": [4, 8]}]},
            "max_images": 10,
            "max_seconds": 600,
            **kw,
        }
        r = await self.client.post("/generate/runs", json=body)
        assert r.status_code == expect, r.text
        return r.json()

    async def run(self, run_id: str = "run-00001") -> dict[str, Any]:
        r = await self.client.get(f"/generate/runs/{run_id}")
        assert r.status_code == 200, r.text
        return r.json()

    async def do(
        self, what: str, run_id: str = "run-00001", expect: int = 200, **body: Any
    ):
        r = await self.client.post(f"/generate/runs/{run_id}/{what}", json=body)
        assert r.status_code == expect, r.text
        return r.json()

    async def at(self, run_id: str = "run-00001") -> tuple[str, str | None]:
        run = await self.run(run_id)
        return run["state"], run["reason"]

    async def states(self, run_id: str = "run-00001") -> list[str]:
        return [s["state"] for s in (await self.run(run_id))["steps"]]


async def batches() -> list[dict[str, Any]]:
    """Every batch kept but the workflow's test."""
    b = t.generation_batches
    q = (
        sa.select(b)
        .where(sa.func.coalesce(sa.func.json_extract(b.c.inputs, "$.test"), 0) == 0)
        .order_by(b.c._id)
    )
    async with async_conn() as conn:
        return [dict(r._mapping) for r in await conn.execute(q)]


def announced(kind: str = "run") -> list[tuple[str, str]]:
    return [
        (e.get("state"), e.get("reason"))
        for e in activity.events()["items"]
        if e["kind"] == kind
    ]


@asynccontextmanager
async def ready_kit(client: Any, seed: Any):
    """The ``kit`` fixture."""
    generation_jobs.reset_for_tests()
    run_engine.reset_for_tests()
    activity._events.clear()
    fake = FakeComfy()
    m = get_generation_manager()
    m.transport = fake.transport()
    await comfy_settings.update_settings(
        {"address": "http://fake", "output_library_id": OUT}
    )
    await m.configure()
    k = Kit(client, fake, seed)
    await k.ready()
    yield k
    await get_run_engine().stop()
    await get_generation_manager().stop()
    generation_jobs.reset_for_tests()
    run_engine.reset_for_tests()
