"""Hires: a library image drawn again larger from its own picture.

The picture is scaled and drawn over lightly (:mod:`.start_image`), on the
recipe it was made with: its batch's when Moiré queued it, else what its file
says, else its AI tags. On which workflow: any that can start from an image
(:mod:`.redraw`) and takes a size. Those that suit it lead: set up to take an
image and of its base model, then its own, rewired. On one that doesn't, or
when the base model isn't known, the prompt and the picture are all that
carry over: LoRAs and sampling are another model's.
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
from .batches import bases_of, batch_of_image, checkpoint_default
from .builtin_generator import BUILTIN_ID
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
    """How the image was made: its batch (None when Moiré didn't queue it),
    that batch's Generator (None once deleted), and what its file says."""

    image_id: str
    batch: dict[str, Any] | None
    gen: dict[str, Any] | None
    file: dict[str, Any]
    tags: list[str]
    width: int
    height: int


async def _made(image_id: str) -> _Made:
    im = t.images.c
    async with async_conn() as conn:
        batch = await batch_of_image(conn, image_id)
        row = (
            await conn.execute(
                sa.select(im.width, im.height, im.gen, im.tags).where(
                    im._id == image_id
                )
            )
        ).first()
    if row is None or not row.width or not row.height:
        raise Invalid("This image's size isn't known")
    # A test run's recipe is the test's own.
    if batch is not None and batch["inputs"].get("test"):
        batch = None
    return _Made(
        image_id,
        batch,
        await load_generator(batch["generator_id"]) if batch else None,
        row.gen if isinstance(row.gen, dict) else {},
        list(row.tags or []),
        row.width,
        row.height,
    )


def _prompts(made: _Made) -> tuple[str, str, str | None]:
    """Its prompt and negative as plain text, and where the prompt is from:
    ``"image"``, ``"ai_tags"`` when the file has none, or None. Pure."""
    if made.batch:
        inputs = made.batch["inputs"]
        texts = inputs.get("positive_text"), inputs.get("negative_text")
    else:
        texts = made.file.get("prompt"), made.file.get("negative")
    prompt, negative = (remix.strip_networks(x or "") for x in texts)
    if prompt or made.batch:
        return prompt, negative, "image"
    prompt = remix.ai_prompt(made.tags)
    return prompt, negative, "ai_tags" if prompt else None


def _own_checkpoint(made: _Made, have: list[str]) -> str | None:
    """The checkpoint it was made with, as ComfyUI lists it: the batch's, its
    workflow's own, or the one the file names."""
    gen = made.gen
    own = slot_value(gen["graph"], gen["slots"].get("checkpoint")) if gen else None
    asked = made.batch["inputs"].get("checkpoint") if made.batch else None
    for name in (asked, own, made.file.get("model")):
        if found := remix._match_checkpoint(name, have):
            return found
    return None


def _extra_loras(made: _Made) -> list[dict[str, Any]]:
    """LoRAs its workflow loaded by itself: the file names them, the batch
    doesn't (picked, or written into its prompt). Without a batch, all."""
    if made.batch is None:
        return [
            lo for lo in made.file.get("loras") or [] if isinstance(lo.get("name"), str)
        ]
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
    if made.file.get("loras"):
        return True
    inputs = made.batch["inputs"] if made.batch else None
    return bool(
        inputs
        and (inputs["loras"] or any(c.get("lora") for c in characters_of(inputs)))
    )


class _Workflow(NamedTuple):
    """A Generator that can draw the image again."""

    gen: dict[str, Any]
    #: It runs the image's base model.
    of_base: bool
    #: And takes the LoRAs it was made with: its whole recipe goes along.
    whole: bool
    #: And has a checkpoint to start on: it may run unasked.
    suits: bool
    #: What it may run, and the one it starts on (None: the user's to pick).
    #: Empty without the slot: it runs what its graph loads.
    checkpoints: list[str]
    checkpoint: str | None


class _Offer(NamedTuple):
    base: str | None
    #: The image's own, when ComfyUI has it.
    checkpoint: str | None
    workflows: list[_Workflow]


async def _offer(made: _Made) -> _Offer:
    """Every Generator that can draw it again larger, the one to start on
    first: those that suit it (set up to take an image before rewired ones,
    its own first among the former and the latter), then the rest."""
    installed = (await comfy_models.installed())["checkpoint"]
    checkpoint = _own_checkpoint(made, installed)
    known = (await model_profiles.bases())[0]

    def base_of(name: str | None) -> str | None:
        if not name:
            return None
        return known.get(ckpt_key(name)) or base_models.guess(name)

    base = base_of(checkpoint or made.file.get("model"))
    loras = _uses_loras(made)
    found: list[tuple[tuple[bool, bool, bool], _Workflow]] = []
    for gen_id in (*await generator_setup.custom_ids(), BUILTIN_ID):
        gen = await load_generator(gen_id)
        if gen is None or not gen["ready"]:
            continue
        slots = gen["slots"]
        how = redraw.starts(gen["graph"], slots)
        # One set up for an image that sets its own size can't draw it larger.
        if how is None or (
            how == "needs" and not (slots.get("width") and slots.get("height"))
        ):
            continue
        mine = made.gen is not None and gen_id == made.gen["_id"]
        runs = await bases_of(gen)
        of_base = mine or (base is not None and base_models.fits(runs, base))
        whole = mine or (of_base and (takes_loras(slots) or not loras))
        names: list[str] = []
        first = None
        if slots.get("checkpoint"):
            if of_base:
                # Of its base model: another's needs another prompt and LoRAs.
                names = [
                    n
                    for n in installed
                    if n == checkpoint
                    or (base and (b := base_of(n)) and base_models.overlap([b], [base]))
                ]
                first = checkpoint
            else:
                names = [n for n in installed if base_models.fits(runs, base_of(n))]
                own = remix._match_checkpoint(checkpoint_default(gen), installed)
                first = own if own in names else None
        suits = mine or (whole and (first is not None or not slots.get("checkpoint")))
        found.append(
            (
                (not suits, how != "needs", not mine),
                _Workflow(gen, of_base, whole, suits, names, first),
            )
        )
    found.sort(key=lambda x: x[0])
    return _Offer(base, checkpoint, [w for _, w in found])


async def options(image_id: str) -> dict[str, Any]:
    """What the button offers for an image."""
    made = await _made(image_id)
    offer = await _offer(made)
    return {
        "base": offer.base,
        "checkpoint": offer.checkpoint,
        "prompt_from": _prompts(made)[2],
        "width": made.width,
        "height": made.height,
        "max_scale": min(SCALE_RANGE[1], MAX_SIDE / max(made.width, made.height)),
        "workflows": [
            {
                "_id": w.gen["_id"],
                "name": w.gen["name"],
                "suits": w.suits,
                "picks_checkpoint": bool(w.gen["slots"].get("checkpoint")),
                "checkpoints": w.checkpoints,
                "checkpoint": w.checkpoint,
            }
            for w in offer.workflows
        ],
    }


async def _loras(made: _Made) -> list[dict[str, Any]]:
    """The batch's LoRAs, and those its workflow loaded by itself, which
    another one doesn't."""
    mine = list(made.batch["inputs"]["loras"]) if made.batch else []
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


async def _recipe(made: _Made, on: _Workflow) -> dict[str, Any]:
    """The queue body that draws it on this workflow: its batch's own where
    that suits it, else its prompt as plain text with what fits besides."""
    batch = made.batch
    if batch and on.whole:
        inputs = batch["inputs"]
        body = replay_body(inputs)
        if made.gen is not None and on.gen["_id"] == made.gen["_id"]:
            return body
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
        return body
    prompt, negative, _ = _prompts(made)
    sampling: dict[str, Any] = {}
    if on.of_base:
        sampling = (
            (batch["inputs"].get("sampling") or {})
            if batch
            else await remix.image_sampling(made.image_id)
        )
    return {
        "base": prompt,
        "negative_base": negative,
        "loras": await _loras(made)
        if on.of_base and takes_loras(on.gen["slots"])
        else [],
        "sampling": sampling,
        "private": bool(batch and batch["inputs"].get("private")),
    }


def _seed(made: _Made) -> dict[str, Any]:
    """The one it was made with, or a new one where nothing says."""
    seed = made.batch["seed"] if made.batch else made.file.get("seed")
    if isinstance(seed, int) and 0 <= seed < 2**64:
        return {"mode": "fixed", "value": seed}
    return {"mode": "random"}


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
    # Left out: one that suits it, never a guess among the others.
    on = next(
        (
            w
            for w in offer.workflows
            if (w.suits if generator_id is None else w.gen["_id"] == generator_id)
        ),
        None,
    )
    if on is None:
        raise Invalid(
            "That workflow can't draw this image larger"
            if generator_id
            else "Choose a workflow to draw this image larger"
        )
    if checkpoint and checkpoint not in on.checkpoints:
        raise Invalid("That checkpoint doesn't go with this workflow")
    batch = made.batch
    # Left to its workflow then, and the same one runs now: left to it again.
    left = (
        batch is not None
        and made.gen is not None
        and on.gen["_id"] == made.gen["_id"]
        and not batch["inputs"].get("checkpoint")
    )
    if on.gen["slots"].get("checkpoint") and not (checkpoint or on.checkpoint or left):
        raise Invalid("Choose a checkpoint: ComfyUI doesn't have this image's")
    start, was_private = await start_image.checked(
        image_id, denoise, confirmed=confirmed, scale=scale
    )
    body = {
        **await _recipe(made, on),
        "generator_id": on.gen["_id"],
        "name": batch["name"] if batch and not batch["auto_name"] else None,
        "checkpoint": checkpoint or on.checkpoint,
        "seed": _seed(made),
        "count": 1,
        "per_request": 1,
        "width": width,
        "height": height,
        "start": start,
    }
    body["private"] = private or was_private or bool(body["private"])
    if batch:
        body["downloads"] = await manager.downloads.wanted_again(batch["inputs"])
    return await manager.queue_batch(body)
