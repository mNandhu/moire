"""LLM features (POC): connection status, image feedback, prompt writing."""

from __future__ import annotations

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ..services.llm import auto, client, feedback, writer

router = APIRouter()


@router.get("/status")
async def status(fresh: bool = False) -> dict:
    cfg = client.config()
    if cfg is None:
        return {"configured": False}
    try:
        cap = await client.probe(cfg, fresh=fresh)
    except (client.LlmError, httpx.HTTPError) as e:
        return {"configured": True, "ok": False, "error": str(e)[:300]}
    return {"configured": True, "ok": True, **cap}


@router.get("/settings")
async def get_settings() -> dict:
    return await auto.get_settings()


class SettingsBody(BaseModel):
    check_generated: bool = False
    show_insights: bool = True
    attach_latest: bool = False
    suggest_fixes: bool = True
    check_all: bool = False


@router.put("/settings")
async def put_settings(body: SettingsBody) -> dict:
    return await auto.put_settings(body.model_dump())


def _fail(e: Exception) -> HTTPException:
    return HTTPException(502, f"LLM: {e}"[:400])


@router.get("/feedback/{image_id:path}")
async def get_feedback(image_id: str) -> dict:
    got = feedback.cached(image_id)
    if got is None:
        raise HTTPException(404, "No feedback yet")
    return got


@router.post("/feedback/{image_id:path}")
async def run_feedback(image_id: str) -> dict:
    try:
        got = await feedback.run(image_id)
    except (client.LlmError, httpx.HTTPError) as e:
        raise _fail(e) from e
    if got is None:
        raise HTTPException(404, "Image not found")
    return got


@router.get("/pending/{image_id:path}")
async def pending(image_id: str) -> dict:
    return {"pending": auto.pending(image_id)}


class WriteBody(BaseModel):
    reference_id: str | None = None
    text: str = Field(min_length=1, max_length=1000)
    current: str | None = Field(default=None, max_length=4000)
    variants: int = Field(default=1, ge=1, le=4)
    use_taste: bool = True
    #: Remix: the image the prompt starts from.
    image_id: str | None = None
    #: Characters already in Generate's Character layer.
    characters: list[str] = Field(default_factory=list, max_length=8)


@router.post("/write")
async def write(body: WriteBody) -> dict:
    try:
        return await writer.write(
            body.text,
            current=body.current,
            variants=body.variants,
            use_taste=body.use_taste,
            image_id=body.image_id,
            reference_id=body.reference_id,
            characters=body.characters,
        )
    except (client.LlmError, httpx.HTTPError) as e:
        raise _fail(e) from e


class EditBody(BaseModel):
    negative_tags: list[str] = Field(default_factory=list, max_length=1000)
    reference_id: str | None = None
    text: str = Field(min_length=1, max_length=1000)
    current: str = Field(max_length=4000)
    characters: list[str] = Field(default_factory=list, max_length=8)
    tags: list[str] = Field(max_length=1000)
    layers: str = Field(max_length=16000)
    variants: int = Field(default=1, ge=1, le=3)


@router.post("/edit")
async def edit(body: EditBody) -> dict:
    try:
        return await writer.edit(**body.model_dump())
    except (client.LlmError, httpx.HTTPError) as e:
        raise _fail(e) from e
