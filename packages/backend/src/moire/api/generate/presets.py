"""Prompt and LoRA presets, LoRA activation words, and styles."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException

from ...services.generate import (
    lora_presets,
    preset_store,
    prompt_presets,
    styles,
    usual,
)
from ...services.generate.jobs import get_generation_manager
from ...services.generate.lora_words import suggestions as lora_suggestions

router = APIRouter()


# -- Prompt and LoRA presets ------------------------------------------------------


def preset_routes(prefix: str, store: preset_store.Store, what: str = "Preset") -> None:
    """The four CRUD routes for one preset kind; PresetError is a 400."""

    @router.get(prefix)
    async def list_presets():
        return await store.listing()

    @router.post(prefix)
    async def create_preset(body: dict[str, Any]):
        try:
            return await store.create(body)
        except preset_store.PresetError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e

    @router.put(prefix + "/{preset_id}")
    async def update_preset(preset_id: str, body: dict[str, Any]):
        try:
            row = await store.update(preset_id, body)
        except preset_store.PresetError as e:
            raise HTTPException(status_code=400, detail=str(e)) from e
        if row is None:
            raise HTTPException(status_code=404, detail=f"{what} not found")
        return row

    @router.delete(prefix + "/{preset_id}")
    async def delete_preset(preset_id: str):
        if not await store.delete(preset_id):
            raise HTTPException(status_code=404, detail=f"{what} not found")
        return {"ok": True}


preset_routes("/presets", prompt_presets.store)
preset_routes("/lora-presets", lora_presets.store)
preset_routes("/styles", styles.store, "Style")


@router.post("/styles/{style_id}/restore")
async def restore_style(style_id: str):
    """One just deleted, back under its id."""
    row = await styles.store.restore(style_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Style not found")
    return row


@router.get("/style-words")
async def style_words(image_id: str):
    """An image's prompt words, and which of them are its style's, to save
    one from it."""
    found = await styles.words_of(image_id)
    if found is None:
        raise HTTPException(status_code=404, detail="Image not found")
    return found


@router.get("/lora-words")
async def lora_words(name: str, describe: bool = False):
    """Suggested activation words for the installed LoRA file ``name``;
    ``describe`` keeps training tags common in the library (a character
    LoRA's hair and eyes). With ComfyUI known to be down, the library's
    words alone: no wait on its connect timeout for the file's. Not checked
    yet (just started) counts as up."""
    m = get_generation_manager()
    up = m.connected or m.error is None
    return await lora_suggestions(name, m.client if up else None, describe=describe)


@router.get("/usual")
async def usual_layers(checkpoint: str = ""):
    """The prefix and negative usually used with ``checkpoint``, if any."""
    return await usual.usual(checkpoint)
