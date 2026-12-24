from __future__ import annotations

import asyncio
from io import BytesIO

from fastapi import APIRouter, HTTPException, Request
from PIL import Image
from pydantic import BaseModel, Field, create_model


from ..services.ai import (
    coverage as ai_coverage_service,
    face_detect,
    fetch_image,
    likeness_model,
    outline_model,
)
from ..services.characters import attire
from ..services.tags import image_tags
from ..services.ai.settings import (
    DEFAULT_AI_SETTINGS,
    get_ai_settings,
    update_ai_settings,
)
from ..services.ai import estimate as ai_estimate
from ..services.ai.jobs import get_ai_job_manager
from ..services.ai.tagger import (
    TagParams,
    decode_image,
    get_tagger_manager,
    model_status_view,
    resolved_model_target,
)
from ..services.ai.tagger_download import get_download_manager
from ..services.ai.face_worker import get_face_worker

router = APIRouter()


# One optional field per AI setting, typed from its default, so a new setting
# in DEFAULT_AI_SETTINGS is accepted here without a second edit.
SettingsPatch = create_model(
    "SettingsPatch",
    **{key: (type(value) | None, None) for key, value in DEFAULT_AI_SETTINGS.items()},
)


class TagRequest(BaseModel):
    ids: list[str] = Field(default_factory=list)
    force: bool = False
    # Re-tag: clear each image's AI tags and rating first, so what it ends
    # with is only this run's (or nothing, if the run is cancelled).
    retag: bool = False


class TagUntaggedRequest(BaseModel):
    #: None (the default) queues every image without AI tags.
    limit: int | None = Field(default=None, ge=1)
    library_id: str | None = None
    #: Only images with no sensitivity level yet (hidden as unknown).
    unknown: bool = False


@router.get("/settings")
async def ai_get_settings():
    return await get_ai_settings()


@router.post("/settings")
async def ai_set_settings(patch: SettingsPatch):
    before = await face_detect.model_cache_dir()
    s = await update_ai_settings(patch.model_dump(exclude_none=True))
    # Face detection just switched on, or now looks in a folder that may
    # hold the model: crop the avatars (a no-op unless it is ready).
    if s.get("face_detect") and (
        patch.face_detect or await face_detect.model_cache_dir() != before
    ):
        get_face_worker().start_avatars()
    return s


@router.get("/status")
async def ai_status():
    jm = get_ai_job_manager()
    s = await get_ai_settings()
    return {
        **model_status_view(s),
        "jobs": {
            "recent": [j.public() for j in jm.list_jobs(limit=10)],
            "queue_depth": jm.queue_depth(),
        },
        "estimate": await ai_estimate.estimate(resolved_model_target(s)[0]),
        "settings": s,
    }


@router.post("/model/load")
async def ai_model_load():
    s = await get_ai_settings()
    repo, cache_dir = resolved_model_target(s)
    started = get_tagger_manager().start_load(model_repo=repo, cache_dir=cache_dir)
    return {
        "ok": True,
        "started": started,
        "model": get_tagger_manager().status(),
        "model_load": get_tagger_manager().load_status(),
    }


@router.get("/model/load-status")
async def ai_model_load_status():
    return get_tagger_manager().load_status()


@router.post("/model/load-cancel")
async def ai_model_load_cancel():
    ok = await get_tagger_manager().cancel_load()
    return {"ok": ok, "model_load": get_tagger_manager().load_status()}


@router.get("/model/download-status")
async def ai_model_download_status():
    s = await get_ai_settings()
    repo, cache_dir = resolved_model_target(s)
    return (
        get_download_manager().get_state(model_repo=repo, cache_dir=cache_dir).as_dict()
    )


@router.post("/model/download-cancel")
async def ai_model_download_cancel():
    s = await get_ai_settings()
    repo, cache_dir = resolved_model_target(s)
    ok = await get_download_manager().cancel(model_repo=repo, cache_dir=cache_dir)
    return {
        "ok": ok,
        "download": get_download_manager()
        .get_state(model_repo=repo, cache_dir=cache_dir)
        .as_dict(),
    }


@router.get("/faces")
async def faces_status():
    """The face detector (character avatars): switched on, downloaded, the
    download's progress, and how many images wait to be looked at."""
    return await face_detect.status()


@router.get("/faces/image/{image_id:path}")
async def image_face(image_id: str):
    """The face in one image, found now if it hasn't been looked at, and the
    image's shape: where the avatar crop editor starts. ``face`` is null
    without one, or while face detection is off."""
    found = await face_detect.face_of(image_id)
    if found is None:
        raise HTTPException(status_code=404, detail="Image not found")
    return found


@router.post("/faces/download")
async def faces_download():
    await face_detect.start_download()
    return await face_detect.status()


@router.post("/faces/download-cancel")
async def faces_download_cancel():
    ok = await face_detect.cancel_download()
    return {"ok": ok, **(await face_detect.status())}


@router.get("/outlines")
async def outlines_status():
    """The outline model (AI insights): switched on, downloaded, and the
    download's progress."""
    return await outline_model.status()


@router.post("/outlines/download")
async def outlines_download():
    await outline_model.start_download()
    return await outline_model.status()


@router.post("/outlines/download-cancel")
async def outlines_download_cancel():
    ok = await outline_model.cancel_download()
    return {"ok": ok, **(await outline_model.status())}


@router.get("/likeness")
async def likeness_status():
    """The character likeness model (experiments towards an image): switched
    on, downloaded, and the download's progress."""
    return await likeness_model.status()


@router.post("/likeness/download")
async def likeness_download():
    await likeness_model.start_download()
    return await likeness_model.status()


@router.post("/likeness/download-cancel")
async def likeness_download_cancel():
    ok = await likeness_model.cancel_download()
    return {"ok": ok, **(await likeness_model.status())}


@router.post("/model/unload")
async def ai_model_unload():
    await get_tagger_manager().unload()
    return {"ok": True, "model": get_tagger_manager().status()}


@router.post("/tag")
async def ai_tag(req: TagRequest):
    jm = get_ai_job_manager()
    if req.retag:
        for image_id in req.ids:
            await image_tags.clear_ai(image_id)
    # Urgent: runs between the images of a long run, and takes over images
    # that run still holds (it skips them once this job has tagged them).
    job = await jm.enqueue(
        ids=req.ids, force=bool(req.force), urgent=True, cleared=req.retag
    )
    return {"job_id": job.id, "queued": job.total, "skipped": job.skipped}


# A dropped-in picture, not a library image: big enough for any real one.
MAX_TAG_IMAGE_BYTES = fetch_image.MAX_BYTES
# Decoding and padding to a square costs ~(longest side)^2 * 4 bytes, so a
# small, highly compressed picture can't be allowed to be huge.
MAX_TAG_IMAGE_SIDE = 8192
MAX_TAG_IMAGE_PIXELS = 40_000_000


def _decode_capped(body: bytes):
    """``decode_image``, after checking the header's size (cheap: no pixels
    read yet). Blocking: call from a thread."""
    with Image.open(BytesIO(body)) as probe:
        w, h = probe.size
    if max(w, h) > MAX_TAG_IMAGE_SIDE or w * h > MAX_TAG_IMAGE_PIXELS:
        raise HTTPException(status_code=413, detail="Picture is too large")
    return decode_image(body)


class TagImageUrl(BaseModel):
    url: str = Field(max_length=4096)


async def _tag_bytes(body: bytes) -> dict:
    """What the tagger sees in a picture's bytes, storing nothing.
    ``identity`` and ``outfit`` split the general tags into body features
    (hair, eyes, ...) and attire, most likely first. Loads the model if it isn't."""
    try:
        img = await asyncio.to_thread(_decode_capped, body)
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=400, detail="Not an image this can read"
        ) from None
    settings = await get_ai_settings()
    repo, cache_dir = resolved_model_target(settings)
    result = await get_tagger_manager().predict_image(
        image=img,
        model_repo=repo,
        cache_dir=cache_dir,
        params=TagParams.from_settings(settings),
    )
    general = result.get("general_tags") or []
    return {
        "identity": [tag for tag, _p in general if attire.is_identity(tag)],
        "outfit": [tag for tag, _p in general if attire.is_attire(tag)],
        "general_tags": general,
        "character_tags": result.get("character_tags") or [],
        "rating": result.get("rating") or {},
    }


@router.post("/tag-image")
async def ai_tag_image(request: Request):
    """Tag a picture sent as the raw request body (any image type): for
    filling in a new character's tags from a picture of them."""
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > MAX_TAG_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Picture is too large")
    # Counted as it streams in: a body without (or lying in) Content-Length
    # is cut off at the cap, not buffered whole first.
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > MAX_TAG_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="Picture is too large")
    if not buf:
        raise HTTPException(status_code=400, detail="No image sent")
    return await _tag_bytes(bytes(buf))


@router.post("/tag-image-url")
async def ai_tag_image_url(req: TagImageUrl):
    """Tag the picture at a public link (``services/ai/fetch_image`` keeps the
    fetch off loopback, the LAN and metadata addresses)."""
    try:
        body = await fetch_image.fetch_image(req.url)
    except fetch_image.FetchError as e:
        raise HTTPException(status_code=400, detail=str(e)) from None
    return await _tag_bytes(body)


@router.post("/tag-untagged")
async def ai_tag_untagged(req: TagUntaggedRequest):
    jm = get_ai_job_manager()
    job = await jm.enqueue_untagged(
        limit=req.limit, library_id=req.library_id, unknown=req.unknown
    )
    if job is None:
        return {"job_id": None, "queued": 0}
    return {"job_id": job.id, "queued": job.total, "skipped": job.skipped}


@router.post("/clear-ai-tags")
async def ai_clear_all_ai_tags():
    """Remove AI-generated tags and AI metadata from ALL images.

    Keeps manual tags (manual: prefix).
    """
    matched, modified = await image_tags.clear_ai_all()
    return {"matched": matched, "modified": modified}


@router.get("/jobs")
async def ai_list_jobs(limit: int = 20):
    jm = get_ai_job_manager()
    return [j.public() for j in jm.list_jobs(limit=limit)]


@router.get("/jobs/{job_id}")
async def ai_get_job(job_id: str):
    jm = get_ai_job_manager()
    j = jm.get_job(job_id)
    if j is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return j.public()


@router.post("/jobs/{job_id}/cancel")
async def ai_cancel_job(job_id: str):
    jm = get_ai_job_manager()
    was_on = bool((await get_ai_settings()).get("auto_tag"))
    ok = await jm.cancel(job_id)
    j = jm.get_job(job_id)
    return {
        "ok": ok,
        "job": (j.public() if j else None),
        # Cancelling a run over the backlog turns auto-tag off (ai_jobs.cancel).
        "auto_tag_off": was_on and not (await get_ai_settings()).get("auto_tag"),
    }


@router.get("/coverage")
async def ai_coverage():
    """AI-tag coverage, globally and per library (quarantined images excluded)."""
    return await ai_coverage_service.coverage()
