"""LLM memory: the notes and visual examples the user saved, the sharing
and pause settings, and a preview of what a request would carry
(services/llm/memory.py). Mounted at ``/llm/memory``."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ..services.llm import client, memory

router = APIRouter()


def _fail(e: Exception) -> HTTPException:
    if isinstance(e, memory.NotFound):
        return HTTPException(404, "No such memory or image")
    if isinstance(e, memory.Conflict):
        return HTTPException(409, "This memory changed since you opened it")
    if isinstance(e, memory.Paused):
        return HTTPException(409, "Memory is paused")
    return HTTPException(422, str(e))


async def _settings() -> dict[str, Any]:
    s = await memory.get_settings()
    return {**s, "configured": client.config() is not None, "hosted": client.hosted()}


@router.get("")
async def list_memory() -> dict:
    return {"items": await memory.list_all(), "settings": await _settings()}


class Source(BaseModel):
    kind: str = Field(default="settings", max_length=20)
    thread: str | None = Field(default=None, max_length=200)
    message: str | None = Field(default=None, max_length=200)
    image: str | None = Field(default=None, max_length=1000)


class CreateBody(BaseModel):
    kind: str = Field(default="note", max_length=20)
    text: str = Field(default="", max_length=2000)
    scope: str = Field(default="global", max_length=20)
    scope_key: str = Field(default="", max_length=500)
    facet: str = Field(default="", max_length=40)
    image_id: str | None = Field(default=None, max_length=1000)
    source: Source = Field(default_factory=Source)


@router.post("")
async def create(body: CreateBody) -> dict:
    try:
        return await memory.create(body.model_dump())
    except (memory.Invalid, memory.NotFound, memory.Paused) as e:
        raise _fail(e) from e


@router.delete("")
async def clear() -> dict:
    return {"forgotten": await memory.clear()}


@router.get("/settings")
async def get_settings() -> dict:
    return await _settings()


class SettingsBody(BaseModel):
    paused: bool | None = None
    text_local: bool | None = None
    text_hosted: bool | None = None
    pixels_local: bool | None = None
    pixels_hosted: bool | None = None


@router.put("/settings")
async def put_settings(body: SettingsBody) -> dict:
    await memory.put_settings(body.model_dump(exclude_none=True))
    return await _settings()


class PreviewBody(BaseModel):
    styles: list[str] = Field(default_factory=list, max_length=20)
    checkpoint: str = Field(default="", max_length=500)
    characters: list[str] = Field(default_factory=list, max_length=20)
    facets: list[str] = Field(default_factory=list, max_length=10)
    private: bool = False
    #: Images the user picked to attach: which of them may go.
    attach: list[str] = Field(default_factory=list, max_length=8)


@router.post("/preview")
async def preview(body: PreviewBody) -> dict:
    """What a request about this would carry to the connection in use,
    without asking any model."""
    ctx = memory.Context(
        styles=tuple(body.styles),
        checkpoint=body.checkpoint,
        characters=tuple(body.characters),
        facets=tuple(body.facets),
        private=body.private,
    )
    got = await memory.retrieve(ctx)
    return {**got.public(), "attach": await memory.attachable(body.attach, ctx)}


class PatchBody(BaseModel):
    text: str | None = Field(default=None, max_length=2000)
    scope: str | None = Field(default=None, max_length=20)
    scope_key: str | None = Field(default=None, max_length=500)
    facet: str | None = Field(default=None, max_length=40)
    #: The revision the edit was made on.
    revision: int | None = None


@router.patch("/{memory_id}")
async def update(memory_id: str, body: PatchBody) -> dict:
    patch = body.model_dump(exclude_none=True)
    revision = patch.pop("revision", None)
    try:
        return await memory.update(memory_id, patch, revision)
    except (memory.Invalid, memory.NotFound, memory.Conflict) as e:
        raise _fail(e) from e


@router.get("/{memory_id}/revisions")
async def revisions(memory_id: str) -> list[dict]:
    try:
        return await memory.revisions(memory_id)
    except memory.NotFound as e:
        raise _fail(e) from e


@router.delete("/{memory_id}")
async def forget(memory_id: str) -> dict:
    try:
        await memory.forget(memory_id)
    except memory.NotFound as e:
        raise _fail(e) from e
    return {"ok": True}
