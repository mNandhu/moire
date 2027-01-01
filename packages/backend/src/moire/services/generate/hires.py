"""Hires: one image Moiré queued, drawn again larger from its own picture.

Its batch's recipe and its seed stay; the picture is scaled and drawn over
lightly (:mod:`.start_image`). On which workflow: one set up to take an image
(an ``image`` slot) that runs the image's base model, else the image's own,
rewired (:mod:`.redraw`). With neither there is none until one is set up.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any, NamedTuple

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from ..metadata import base_models
from ..metadata.model_names import ckpt_key, model_stem
from . import (
    comfy_models,
    generator_setup,
    model_profiles,
    redraw,
    remix,
    start_image,
)
from .batches import batch_of_image, bases_of
from .errors import Invalid
from .generator_graph import merge_loras, sampling_defaults, slot_value
from .generators_store import load_generator
from .inputs import characters_of, replay_body

if TYPE_CHECKING:
    from .jobs import GenerationManager

SCALE_RANGE = (1.0, 4.0)
#: The longest side it will ask for.
MAX_SIDE = 4096

_LORA_TAG = re.compile(r"<lora:([^:>]+)", re.IGNORECASE)


def target_size(width: int, height: int, scale: float) -> tuple[int, int]:
    """The size scaled, in the steps of 8 a latent takes. Pure."""
    w, h = (max(8, round(n * scale / 8) * 8) for n in (width, height))
    return w, h


def takes_loras(slots: dict[str, Any]) -> bool:
    return bool(slots.get("lora_model") or slots.get("lora_text"))


class _Made(NamedTuple):
    """How the image was made: its batch, that batch's Generator (None once
    deleted), and what its file says."""

    image_id: str
    batch: dict[str, Any]
    gen: dict[str, Any] | None
    file: dict[str, Any]
    width: int
    height: int


async def _made(image_id: str) -> _Made:
    im = t.images.c
    async with async_conn() as conn:
        batch = await batch_of_image(conn, image_id)
        row = (
            await conn.execute(
                sa.select(im.width, im.height, im.gen).where(im._id == image_id)
            )
        ).first()
    if batch is None or row is None or batch["inputs"].get("test"):
        raise Invalid("Moiré didn't queue this image")
    if not row.width or not row.height:
        raise Invalid("This image's size isn't known")
    return _Made(
        image_id,
        batch,
        await load_generator(batch["generator_id"]),
        row.gen if isinstance(row.gen, dict) else {},
        row.width,
        row.height,
    )


def _own_checkpoint(made: _Made, have: list[str]) -> str | None:
    """The checkpoint it was made with, as ComfyUI lists it: the batch's, its
    workflow's own, or the one the file names."""
    gen = made.gen
    own = slot_value(gen["graph"], gen["slots"].get("checkpoint")) if gen else None
    for name in (made.batch["inputs"].get("checkpoint"), own, made.file.get("model")):
        if found := remix._match_checkpoint(name, have):
            return found
    return None


def _extra_loras(made: _Made) -> list[dict[str, Any]]:
    """LoRAs its workflow loaded by itself: the file names them, the batch
    doesn't (picked, or written into its prompt)."""
    inputs = made.batch["inputs"]
    sent = merge_loras([c.get("lora") for c in characters_of(inputs)], inputs["loras"])
    have = {model_stem(p.name) for p in sent} | {
        model_stem(n) for n in _LORA_TAG.findall(inputs.get("positive_text") or "")
    }
    return [
        lo
        for lo in made.file.get("loras") or []
        if isinstance(lo.get("name"), str) and model_stem(lo["name"]) not in have
    ]


def _uses_loras(made: _Made) -> bool:
    inputs = made.batch["inputs"]
    return bool(
        inputs["loras"]
        or any(c.get("lora") for c in characters_of(inputs))
        or made.file.get("loras")
    )


async def _workflows(made: _Made, base: str | None) -> list[dict[str, Any]]:
    """The Generators that can draw it again, the one to start on first: those
    that take an image and run its base model (its own first), then its own
    rewired. One that can't take the LoRAs it was made with is no match."""
    own, out = made.gen, []
    loras = _uses_loras(made)
    for gen_id in await generator_setup.custom_ids():
        gen = await load_generator(gen_id)
        if gen is None or not gen["ready"] or not gen["slots"].get("image"):
            continue
        # One that sets its own size can't draw it larger.
        if not (gen["slots"].get("width") and gen["slots"].get("height")):
            continue
        mine = own is not None and gen["_id"] == own["_id"]
        if mine or (
            base_models.fits(await bases_of(gen), base)
            and (takes_loras(gen["slots"]) or not loras)
        ):
            out.append((not mine, gen))
    out.sort(key=lambda x: x[0])
    found = [gen for _, gen in out]
    if (
        own is not None
        and own["ready"]
        and redraw.starts(own["graph"], own["slots"]) == "can"
    ):
        found.append(own)
    return found


async def _offer(made: _Made) -> dict[str, Any]:
    installed = (await comfy_models.installed())["checkpoint"]
    checkpoint = _own_checkpoint(made, installed)
    bases = (await model_profiles.bases())[0]

    def base_of(name: str | None) -> str | None:
        if not name:
            return None
        return bases.get(ckpt_key(name)) or base_models.guess(name)

    base = base_of(checkpoint or made.file.get("model"))
    return {
        "base": base,
        "checkpoint": checkpoint,
        # Of its base model: another's needs another prompt and LoRAs.
        "checkpoints": [
            name
            for name in installed
            if name == checkpoint
            or (base and (b := base_of(name)) and base_models.overlap([b], [base]))
        ],
        "workflows": await _workflows(made, base),
    }


async def options(image_id: str) -> dict[str, Any]:
    """What the button offers for an image. Raises Invalid for one Moiré
    didn't queue."""
    made = await _made(image_id)
    offer = await _offer(made)
    return {
        **offer,
        "width": made.width,
        "height": made.height,
        "max_scale": min(SCALE_RANGE[1], MAX_SIDE / max(made.width, made.height)),
        "workflows": [
            {
                "_id": g["_id"],
                "name": g["name"],
                # Without the slot it runs what its graph loads.
                "picks_checkpoint": bool(g["slots"].get("checkpoint")),
            }
            for g in offer["workflows"]
        ],
    }


async def _loras(made: _Made) -> list[dict[str, Any]]:
    """The batch's LoRAs, and those its workflow loaded by itself, which
    another one doesn't."""
    mine = list(made.batch["inputs"]["loras"])
    extra = _extra_loras(made)
    if not extra:
        return mine
    installed = (await comfy_models.installed())["lora"]
    table = await remix._lora_table([model_stem(lo["name"]) for lo in extra], installed)
    return mine + [
        {"name": m["name"], "strength": m["strength"]}
        for m in remix.matched_loras(extra, table)
        if m["installed"]
    ]


async def queue(
    manager: GenerationManager,
    image_id: str,
    *,
    scale: float,
    denoise: float,
    generator_id: str | None = None,
    checkpoint: str | None = None,
    private: bool = False,
    confirmed: bool = False,
) -> int:
    """Queue ``image_id`` drawn again ``scale`` times larger; the batch's id.
    Raises :class:`.start_image.Unconfirmed`, or what queueing a batch does."""
    made = await _made(image_id)
    width, height = target_size(made.width, made.height, scale)
    if max(width, height) > MAX_SIDE:
        raise Invalid(f"{width} x {height} is too large: {MAX_SIDE} a side at most")
    offer = await _offer(made)
    gen = next(
        (g for g in offer["workflows"] if generator_id in (None, g["_id"])), None
    )
    if gen is None:
        raise Invalid("No workflow can draw this image larger yet")
    if checkpoint and checkpoint not in offer["checkpoints"]:
        raise Invalid("That checkpoint is of another base model")
    same = made.gen is not None and gen["_id"] == made.gen["_id"]
    # Left to its workflow then, and the same one runs now: left to it again.
    left = same and not made.batch["inputs"].get("checkpoint")
    if (
        gen["slots"].get("checkpoint")
        and not (checkpoint or offer["checkpoint"])
        and not left
    ):
        raise Invalid("ComfyUI doesn't have this image's checkpoint")
    start, was_private = await start_image.checked(
        image_id, denoise, confirmed=confirmed, scale=scale
    )
    inputs = made.batch["inputs"]
    body = {
        **replay_body(inputs),
        "generator_id": gen["_id"],
        "name": None if made.batch["auto_name"] else made.batch["name"],
        "checkpoint": checkpoint or offer["checkpoint"],
        "seed": {"mode": "fixed", "value": made.batch["seed"]},
        "count": 1,
        "per_request": 1,
        "width": width,
        "height": height,
        "start": start,
    }
    if not same:
        body["loras"] = await _loras(made)
        if made.gen and made.gen["kind"] == "custom":
            # What its workflow was set to, where the batch said nothing.
            body["sampling"] = remix.checked_sampling(
                {
                    **sampling_defaults(made.gen["graph"], made.gen["slots"]),
                    **(inputs.get("sampling") or {}),
                },
                await comfy_models.sampling(),
            )
    body["private"] = private or was_private or bool(body["private"])
    body["downloads"] = await manager.downloads.wanted_again(inputs)
    return await manager.queue_batch(body)
