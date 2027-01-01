"""The Generator test gate: a Generator is ready to queue only after its test
run's image reached the library. :func:`start_test` queues the run;
:func:`settle_tests` flips ``ready`` once the image is there (the manager's
tick calls it, and queueing settles its own Generator first)."""

from __future__ import annotations

import time
from typing import TYPE_CHECKING, Any

import sqlalchemy as sa

from ...database.db import async_conn, async_tx
from ...database import schema as t
from . import comfy_models, batches as generation_batches
from .errors import Invalid, Unavailable
from .generators_store import load_generator

if TYPE_CHECKING:
    from .jobs import GenerationManager


#: Enough drawn anew that a plain grey picture becomes an image.
TEST_DENOISE = 0.9


def _default_checkpoint(gen: dict[str, Any], installed: list[str]) -> str | None:
    """The workflow's own checkpoint when ComfyUI has it, else the first one
    there. Mirrored by the setup page's picker (``TestStep.tsx``)."""
    own = generation_batches.checkpoint_default(gen)
    if own in installed:
        return own
    return installed[0] if installed else None


async def start_test(
    manager: GenerationManager,
    generator_id: str,
    checkpoint: str | None,
    downloads: list[dict[str, Any]] | None = None,
) -> int:
    """Queue the Generator's test run: one image, with one installed LoRA
    chained at strength 0 so a bad insertion point fails here. Without a
    ``checkpoint`` it runs on the workflow's own: another family's may not
    work with the rest of its graph (its CLIP and VAE). ``downloads``: as a
    batch's, a ``checkpoint`` ComfyUI has yet to download."""
    gen = await load_generator(generator_id)
    if gen is None:
        raise Invalid("Unknown workflow")
    # Connecting loads the model index the first time; read it after.
    if not await manager.check():
        raise Unavailable("Can't reach ComfyUI")
    installed = await comfy_models.installed()
    # Only where Moiré can splice one in: a graph without an insertion point
    # takes no LoRAs at all.
    loras = (
        [{"name": installed["lora"][0], "strength": 0.0}]
        if installed["lora"] and gen["slots"].get("lora_model")
        else []
    )
    defaults = (gen.get("source") or {}).get("defaults") or {}
    batch_id = await manager.queue_batch(
        {
            "generator_id": generator_id,
            # A custom Generator's own prompt: the test runs what it will run.
            "base": defaults.get("base") or "1girl, solo, simple background",
            "negative_base": defaults.get("negative") or "",
            "checkpoint": checkpoint
            or _default_checkpoint(gen, installed["checkpoint"]),
            "loras": loras,
            "count": 1,
            "name": "Test run",
            "start": {"of": None, "denoise": TEST_DENOISE}
            if gen["slots"].get("image")
            else None,
            "downloads": downloads or [],
        },
        test=True,
    )
    async with async_tx() as conn:
        await conn.execute(
            sa.update(t.generators)
            .where(t.generators.c._id == generator_id)
            .values(
                test={"batch_id": batch_id, "started_at": time.time()},
                ready=False,
                updated_at=time.time(),
            )
        )
    return batch_id


def _arrived(batch_id):
    """Some output of the test batch is in the library (what
    ``generation_batches.test_status`` reports as its ``image_id``)."""
    return generation_batches.arrived_outputs(batch_id).exists()


async def settle_tests(generator_id: str | None = None) -> None:
    """Mark ready each Generator (or just ``generator_id``) whose test run's
    image has reached the library."""
    g = t.generators
    batch = g.c.test["batch_id"].as_integer()
    where = [sa.not_(g.c.ready), batch.isnot(None), _arrived(batch)]
    if generator_id is not None:
        where.append(g.c._id == generator_id)
    # Read first so an idle tick takes no write lock. The update checks it
    # all again: a save or a new test since the read leaves it not ready.
    async with async_conn() as conn:
        due = (await conn.execute(sa.select(g.c._id).where(*where).limit(1))).first()
    if due is not None:
        async with async_tx() as conn:
            await conn.execute(sa.update(g).where(*where).values(ready=True))
