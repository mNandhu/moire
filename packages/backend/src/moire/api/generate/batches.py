"""Batches: queue, estimate, list, rename, requeue, retry, cancel."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ...services.generate import (
    comfy_settings,
    batches as generation_batches,
    estimate as generation_estimate,
    hires,
    start_image,
)
from ...services.characters import outfits
from ...services.generate.errors import Invalid, Unavailable
from ...services.generate.jobs import get_generation_manager
from ...services.generate.limits import (
    CFG_RANGE,
    CLIP_SKIP_RANGE,
    PER_REQUEST_MAX,
    STEPS_RANGE,
)
from ...services.tags.image_tags import find_image
from .downloads import MAX_FILES, DownloadIn
from .queue_errors import QUEUE_ERRORS, queue_error

router = APIRouter()


class LoraIn(BaseModel):
    name: str
    strength: float = 1.0


class SeedIn(BaseModel):
    mode: str = "random"
    value: int | None = None


class OutfitIn(BaseModel):
    #: A saved outfit's id, or "default" (the computed one).
    id: str = Field(..., min_length=1, max_length=64)
    name: str = Field("", max_length=80)
    #: The tags sent, after this batch's chip edits.
    tags: list[str] = Field(default_factory=list, max_length=outfits.MAX_TAGS)


class CharacterIn(BaseModel):
    #: The character's page key (the tagger's full name).
    tag: str = Field(..., min_length=1)
    #: Display name, for the batch's auto name.
    label: str = Field("", max_length=200)
    #: The Character block's tags as sent: character tag + identity left after drops.
    tags: list[str] = Field(default_factory=list)
    lora: LoraIn | None = None
    #: What they wear, sent right after their tags.
    outfit: OutfitIn | None = None


class PartIn(BaseModel):
    kind: str
    role: str = ""
    label: str = ""
    text: str = ""
    name: str = ""


class SamplingIn(BaseModel):
    """Left out, a setting stays as the Generator's graph has it."""

    sampler: str | None = Field(None, max_length=200)
    scheduler: str | None = Field(None, max_length=200)
    steps: int | None = Field(None, ge=STEPS_RANGE[0], le=STEPS_RANGE[1])
    cfg: float | None = Field(None, ge=CFG_RANGE[0], le=CFG_RANGE[1])
    clip_skip: int | None = Field(None, ge=CLIP_SKIP_RANGE[0], le=CLIP_SKIP_RANGE[1])


class StartIn(BaseModel):
    """The image a batch starts from."""

    image_id: str = Field(..., min_length=1)
    #: How much of it is drawn anew.
    denoise: float = Field(
        0.5, ge=start_image.DENOISE_RANGE[0], le=start_image.DENOISE_RANGE[1]
    )
    #: The user said to send a picture that isn't known to be safe.
    confirmed: bool = False


class BatchIn(BaseModel):
    generator_id: str = "builtin"
    base: str = ""
    extra: list[str] = Field(default_factory=list)
    negative_base: str = ""
    negative_extra: list[str] = Field(default_factory=list)
    checkpoint: str | None = None
    sampling: SamplingIn | None = None
    loras: list[LoraIn] = Field(default_factory=list)
    character: CharacterIn | None = None
    #: Several characters, in prompt order (``character`` is one, for older clients).
    characters: list[CharacterIn] | None = None
    #: The layered composer: ordered parts; base / extra are for old batches.
    positive: list[PartIn] | None = None
    negative: list[PartIn] | None = None
    composer: dict[str, Any] | None = None
    width: int | None = None
    height: int | None = None
    seed: SeedIn = Field(default_factory=SeedIn)
    count: int = Field(1, ge=1, le=500)
    #: Images per request; left out, the Generator's.
    per_request: int | None = Field(None, ge=1, le=PER_REQUEST_MAX)
    name: str | None = None
    #: It carries what a private turn wrote.
    private: bool = False
    start: StartIn | None = None
    #: Models to download first, as the user agreed to.
    downloads: list[DownloadIn] = Field(default_factory=list, max_length=MAX_FILES)


class RenameIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)


class MoreSeedsIn(BaseModel):
    image_id: str = Field(..., min_length=1)
    count: int = Field(4, ge=1, le=100)
    #: Known private by the browser; a batch marked so stays it regardless.
    private: bool = False
    #: As :class:`StartIn`'s, when its batch started from an image.
    confirmed: bool = False


class HiresIn(BaseModel):
    image_id: str = Field(..., min_length=1)
    #: How much larger, and how much of it is drawn anew.
    scale: float = Field(1.5, ge=hires.SCALE_RANGE[0], le=hires.SCALE_RANGE[1])
    denoise: float = Field(
        0.4, ge=start_image.DENOISE_RANGE[0], le=start_image.DENOISE_RANGE[1]
    )
    #: Left out: the workflow and checkpoint :func:`.hires.options` starts on.
    generator_id: str | None = None
    checkpoint: str | None = None
    #: As :class:`MoreSeedsIn`'s and :class:`StartIn`'s.
    private: bool = False
    confirmed: bool = False


class RequeueIn(BaseModel):
    #: As :class:`MoreSeedsIn`'s and :class:`StartIn`'s.
    private: bool = False
    confirmed: bool = False


class RetryIn(BaseModel):
    single: bool = False


# -- Batches ----------------------------------------------------------------------


def _unconfirmed(e: start_image.Unconfirmed) -> HTTPException:
    """409, with why: the picture isn't sent before the user says so."""
    return HTTPException(status_code=409, detail=str(e))


@router.post("/batches")
async def queue_batch(body: BatchIn):
    m = get_generation_manager()
    doc = body.model_dump()
    try:
        if s := body.start:
            doc["start"], private = await start_image.checked(
                s.image_id, s.denoise, confirmed=s.confirmed
            )
            doc["private"] = doc["private"] or private
        batch_id = await m.queue_batch(doc)
    except start_image.Unconfirmed as e:
        raise _unconfirmed(e) from e
    except QUEUE_ERRORS as e:
        return queue_error(e)
    return await generation_batches.get_batch(batch_id, m)


@router.post("/estimate")
async def estimate(body: BatchIn):
    """How long a batch would take if queued now, from past runs: its own
    seconds, the share of that spent loading its checkpoint, and the seconds
    of work queued ahead of it. ``None`` where there's no history to go on."""
    m = get_generation_manager()
    return await generation_estimate.for_new(
        body.model_dump(), await comfy_settings.get_settings(), m.started
    )


@router.get("/batches")
async def list_batches(limit: int = 50, before: int | None = None):
    return await generation_batches.list_batches(
        get_generation_manager(), limit=max(1, min(200, limit)), before=before
    )


async def _batch_or_404(batch_id: int) -> dict[str, Any]:
    out = await generation_batches.get_batch(batch_id, get_generation_manager())
    if out is None:
        raise HTTPException(status_code=404, detail="Batch not found")
    return out


@router.get("/batches/{batch_id}")
async def get_batch(batch_id: int):
    return await _batch_or_404(batch_id)


@router.patch("/batches/{batch_id}")
async def rename_batch(batch_id: int, body: RenameIn):
    if not await generation_batches.rename(batch_id, body.name):
        raise HTTPException(status_code=404, detail="Batch not found")
    return await _batch_or_404(batch_id)


@router.post("/more-seeds")
async def more_seeds(body: MoreSeedsIn):
    """More images exactly as this one was made, each on a new seed."""
    image = await find_image(body.image_id, ())
    if image is None:
        raise HTTPException(status_code=404, detail="Image not found")
    m = get_generation_manager()
    try:
        batch_id = await m.more_seeds(
            image["_id"], body.count, private=body.private, confirmed=body.confirmed
        )
    except start_image.Unconfirmed as e:
        raise _unconfirmed(e) from e
    except QUEUE_ERRORS as e:
        return queue_error(e)
    return await generation_batches.get_batch(batch_id, m)


@router.get("/hires/{image_id:path}")
async def hires_options(image_id: str):
    """What Hires of this image can run on: its workflows and checkpoints, the
    ones it starts on first."""
    image = await find_image(image_id, ())
    if image is None:
        raise HTTPException(status_code=404, detail="Image not found")
    if get_generation_manager().client is None:
        raise HTTPException(status_code=400, detail="ComfyUI isn't set up")
    try:
        return await hires.options(image["_id"])
    except Invalid as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@router.post("/hires")
async def make_hires(body: HiresIn):
    """This image drawn again larger."""
    image = await find_image(body.image_id, ())
    if image is None:
        raise HTTPException(status_code=404, detail="Image not found")
    m = get_generation_manager()
    try:
        batch_id = await hires.queue(
            m, image["_id"], **body.model_dump(exclude={"image_id"})
        )
    except start_image.Unconfirmed as e:
        raise _unconfirmed(e) from e
    except QUEUE_ERRORS as e:
        return queue_error(e)
    return await generation_batches.get_batch(batch_id, m)


@router.post("/batches/{batch_id}/requeue")
async def requeue_batch(batch_id: int, body: RequeueIn | None = None):
    m = get_generation_manager()
    body = body or RequeueIn()
    try:
        new_id = await m.requeue(
            batch_id, private=body.private, confirmed=body.confirmed
        )
    except start_image.Unconfirmed as e:
        raise _unconfirmed(e) from e
    except QUEUE_ERRORS as e:
        return queue_error(e)
    return await generation_batches.get_batch(new_id, m)


@router.post("/batches/{batch_id}/requests/{request_id}/retry")
async def retry_request(batch_id: int, request_id: int, body: RetryIn):
    try:
        await get_generation_manager().retry(batch_id, request_id, single=body.single)
    except Invalid as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return await _batch_or_404(batch_id)


@router.post("/batches/{batch_id}/retry-failed")
async def retry_failed(batch_id: int):
    if not await generation_batches.batch_exists(batch_id):
        raise HTTPException(status_code=404, detail="Batch not found")
    try:
        await get_generation_manager().retry_failed(batch_id)
    except Invalid as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return await _batch_or_404(batch_id)


@router.post("/batches/{batch_id}/clear-failed")
async def clear_failed(batch_id: int):
    """Remove the batch's failed requests; null when that left it empty, so
    it was deleted."""
    if not await generation_batches.batch_exists(batch_id):
        raise HTTPException(status_code=404, detail="Batch not found")
    try:
        gone = await get_generation_manager().clear_failed(batch_id)
    except Invalid as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    if gone:
        return None
    return await _batch_or_404(batch_id)


@router.post("/batches/{batch_id}/cancel")
async def cancel_batch(batch_id: int):
    if not await generation_batches.batch_exists(batch_id):
        raise HTTPException(status_code=404, detail="Batch not found")
    # Null when it never ran and so was deleted.
    try:
        if await get_generation_manager().cancel(batch_id):
            return None
    except Unavailable as e:
        return queue_error(e)
    return await _batch_or_404(batch_id)


@router.post("/batches/{batch_id}/requests/{request_id}/cancel")
async def cancel_request(batch_id: int, request_id: int):
    try:
        await get_generation_manager().cancel(batch_id, request_id)
    except Unavailable as e:
        return queue_error(e)
    return await _batch_or_404(batch_id)
