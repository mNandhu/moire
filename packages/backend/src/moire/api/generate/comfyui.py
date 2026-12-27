"""ComfyUI connection settings, models and the generation status."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ...services.generate import (
    comfy_connection,
    comfy_models,
    batches as generation_batches,
    estimate as generation_estimate,
    model_profiles,
    model_pages,
    model_renames,
    resource_covers,
)
from ...services.library import ops as library_ops
from ...services.generate.jobs import get_generation_manager

router = APIRouter()


class ComfyPatch(BaseModel):
    address: str | None = None
    headers: dict[str, str] | None = None
    builtin_per_request: int | None = None
    download_outputs: bool | None = None
    #: PEM certificate for an HTTPS ComfyUI with a self-signed certificate.
    ca_cert: str | None = None
    #: Folder ComfyUI saves into; registered as (or matched to) a library.
    output_path: str | None = None
    #: ComfyUI's own output folder as Moiré sees it ("" forgets it).
    output_root: str | None = None
    #: What a character picked in Generate starts wearing: none / default.
    new_character_outfit: str | None = None


class LoraChoice(BaseModel):
    stem: str
    name: str | None = None


class ProfileIn(BaseModel):
    """A change to a model's profile (``model_profiles.clean``): ``bases``, and
    for a checkpoint or a base model its defaults, each null to unset it. A
    checkpoint's ``prefix_text`` and ``negative_text`` write its own preset."""

    kind: Literal["base", "checkpoint", "lora"]
    name: str
    patch: dict[str, Any]


class ModelNameIn(BaseModel):
    """The user's own name for a model; null goes back to its original one."""

    kind: Literal["checkpoint", "lora", "embedding"]
    name: str
    label: str | None = None


# -- ComfyUI connection -----------------------------------------------------------


@router.get("/comfyui")
async def get_comfyui():
    return await comfy_connection.settings_view()


@router.put("/comfyui")
async def put_comfyui(body: ComfyPatch):
    try:
        await comfy_connection.apply_patch(body.model_dump(exclude_none=True))
    except (library_ops.BadPath, comfy_connection.SettingsError) as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except library_ops.NotFound as e:
        raise HTTPException(status_code=404, detail="Library not found") from e
    return await comfy_connection.settings_view()


@router.post("/comfyui/test")
async def test_comfyui():
    m = get_generation_manager()
    if m.client is None:
        await m.configure()
    ok = await m.check(refresh_models=True)
    return {**m.status(), "ok": ok}


@router.post("/comfyui/refresh")
async def refresh_models():
    m = get_generation_manager()
    if not await m.check(refresh_models=True):
        raise HTTPException(status_code=503, detail=m.error or "ComfyUI unreachable")
    return await get_models()


@router.get("/comfyui/models")
async def get_models():
    installed = await comfy_models.installed()
    return {
        "checkpoints": installed["checkpoint"],
        "loras": installed["lora"],
        "embeddings": installed["embedding"],
        "diffusion_models": installed.get("diffusion_model", []),
        **{f"{k}s": v for k, v in (await comfy_models.sampling()).items()},
        "matching": await comfy_models.matching(),
    }


@router.get("/comfyui/profiles")
async def get_profiles():
    """Each installed checkpoint's and LoRA's base model, and the defaults
    set for them."""
    return await model_profiles.view()


@router.put("/comfyui/profiles")
async def put_profile(body: ProfileIn):
    try:
        await model_profiles.update(body.kind, body.name, body.patch)
    except model_profiles.ProfileError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return await model_profiles.view()


@router.get("/comfyui/names")
async def get_model_names():
    """The user's own names for models, and the files renamed since."""
    return await model_renames.view()


@router.put("/comfyui/names")
async def put_model_name(body: ModelNameIn):
    try:
        await model_renames.set_label(body.kind, body.name, body.label)
    except model_renames.RenameError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return await model_renames.view()


@router.get("/comfyui/covers")
async def get_covers():
    """How many images used each checkpoint, LoRA and embedding, and the best
    of them."""
    return await resource_covers.view()


@router.get("/comfyui/models/{kind}")
async def get_model_page(kind: model_pages.Kind, name: str):
    """What the library knows of one checkpoint, LoRA or embedding, by file
    name or stem, or of one workflow, by id."""
    return await model_pages.page(kind, name)


@router.put("/comfyui/lora-choices")
async def put_lora_choice(body: LoraChoice):
    await comfy_models.set_choice(body.stem, body.name)
    return {"ok": True}


@router.get("/status")
async def status():
    """Connection, global busy, and the queue card's active batches."""
    m = get_generation_manager()
    queue = await generation_estimate.queue_plan(m.started, m.current)
    active = await generation_batches.active_summary(m)
    for a in active:
        # Seconds left on the batch; None when some request can't be told.
        a["eta"] = queue["batches"].get(a["_id"])
        # Seconds until it starts and is done, its turns among the others counted.
        a["starts_in"] = queue["starts"].get(a["_id"])
        a["done_in"] = queue["ends"].get(a["_id"])
        # Seconds its running request is past its estimate.
        a["over"] = queue["over"].get(a["_id"], 0.0)
    return {**m.status(), "active": active, "eta": queue["total"]}
