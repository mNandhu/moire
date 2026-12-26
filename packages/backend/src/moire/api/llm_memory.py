"""LLM memory: the notes and visual examples the user saved, the sharing
and pause settings, and a preview of what a request would carry
(services/llm/memory.py). Mounted at ``/llm/memory``."""

from __future__ import annotations

from typing import Any

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from ..services.llm import client, evidence, memory, pattern_store, patterns, strengths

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
    return {
        "items": await memory.list_all(),
        "settings": await _settings(),
        # Suggestions whose words are kept to not offer them again.
        "dismissed": await pattern_store.dismissed(),
    }


class CreateBody(BaseModel):
    kind: str = Field(default="note", max_length=20)
    text: str = Field(default="", max_length=2000)
    scope: str = Field(default="global", max_length=20)
    scope_key: str = Field(default="", max_length=500)
    facet: str = Field(default="", max_length=40)
    image_id: str | None = Field(default=None, max_length=1000)


@router.post("")
async def create(body: CreateBody) -> dict:
    return await _create(body.model_dump())


async def _create(body: dict) -> dict:
    try:
        return await memory.create(body)
    except (memory.Invalid, memory.NotFound, memory.Paused) as e:
        raise _fail(e) from e


class ChatSave(BaseModel):
    message: str = Field(max_length=1000)
    thread: str = Field(max_length=200)
    private: bool = False


@router.post("/chat")
async def save_from_chat(body: ChatSave) -> dict:
    prefix, separator, preference = body.message.partition(":")
    if body.private or not separator or prefix.strip().casefold() != "remember this":
        raise HTTPException(422, "Use Remember this: followed by a lasting preference")
    return await _create(
        {
            "text": preference,
            "source": {"kind": "chat", "thread": body.thread},
        }
    )


class ImageSave(BaseModel):
    image_id: str = Field(min_length=1, max_length=1000)
    facet: str = Field(default="", max_length=40)
    text: str = Field(default="", max_length=500)


@router.post("/example")
async def save_example(body: ImageSave) -> dict:
    return await _create(
        {
            **body.model_dump(),
            "kind": "example",
            "source": {"kind": "image", "image": body.image_id},
        }
    )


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
    trial_history: bool | None = None
    suggest: bool | None = None


@router.put("/settings")
async def put_settings(body: SettingsBody) -> dict:
    await memory.put_settings(body.model_dump(exclude_none=True))
    return await _settings()


# --- Suggestions (services/llm/patterns.py) -----------------------------------


@router.get("/patterns")
async def list_patterns() -> dict:
    return {"items": await patterns.offered()}


class LookBody(BaseModel):
    #: The conversation something was just said in; None: the user asked.
    thread: str | None = Field(default=None, max_length=200)


@router.post("/patterns/look")
async def look_for_patterns(body: LookBody) -> dict:
    cfg = client.config()
    if cfg is None:
        raise HTTPException(409, "No LLM is set up")
    try:
        result = await patterns.look_once(cfg, body.thread)
    except (client.LlmError, httpx.HTTPError) as e:
        # By itself it stays silent: the next thing said is another chance.
        if body.thread is None:
            raise HTTPException(502, f"LLM: {client.plain(e)}"[:400]) from e
        result = "failed"
    return {"result": result, "items": await patterns.offered()}


class SavePattern(BaseModel):
    text: str = Field(max_length=2000)
    #: Left out: as offered.
    scope: str | None = Field(default=None, max_length=20)
    scope_key: str | None = Field(default=None, max_length=500)
    facet: str | None = Field(default=None, max_length=40)


@router.post("/patterns/{pattern_id}/save")
async def save_pattern(pattern_id: str, body: SavePattern) -> dict:
    try:
        return await patterns.save(pattern_id, body.model_dump(exclude_none=True))
    except (memory.Invalid, memory.NotFound, memory.Conflict, memory.Paused) as e:
        raise _fail(e) from e


@router.post("/patterns/{pattern_id}/dismiss")
async def dismiss_pattern(pattern_id: str) -> dict:
    try:
        await patterns.dismiss(pattern_id)
    except memory.NotFound as e:
        raise _fail(e) from e
    return {"ok": True}


class PreviewBody(BaseModel):
    styles: list[str] = Field(default_factory=list, max_length=20)
    checkpoint: str = Field(default="", max_length=500)
    characters: list[str] = Field(default_factory=list, max_length=20)
    facets: list[str] = Field(default_factory=list, max_length=10)
    private: bool = False
    text: str | None = Field(default=None, max_length=1000)
    workflow: str | None = Field(default=None, max_length=200)
    #: The conversation's key: what trials in others showed is listed too.
    thread: str = Field(default="", max_length=100)
    ignore_memories: tuple[str, ...] = Field(default=(), max_length=100)
    #: Images the user picked to attach: which of them may go.
    attach: list[str] = Field(default_factory=list, max_length=8)


@router.post("/preview")
async def preview(body: PreviewBody) -> dict:
    """What a request about this would carry to the connection in use,
    without asking any model."""
    hosted = client.hosted()
    ctx = memory.Context(
        styles=tuple(body.styles),
        checkpoint=body.checkpoint,
        characters=tuple(body.characters),
        facets=tuple(body.facets),
        private=body.private,
        hosted=hosted,
    )
    found = evidence.Found()
    if body.text is not None:
        checkpoint = await strengths.target(body.checkpoint, body.workflow)
        ctx = memory.turn_context(
            body.text,
            checkpoint,
            body.characters,
            private=body.private,
            ignore=body.ignore_memories,
            hosted=hosted,
        )
        found = await evidence.retrieve(
            evidence.Ask(
                text=body.text,
                checkpoint=checkpoint or "",
                workflow=body.workflow or "",
                thread=body.thread,
                private=body.private,
                ignore=body.ignore_memories,
                hosted=hosted,
            )
        )
    got = await memory.retrieve(ctx)
    return {
        **got.public(),
        "observations": [evidence.public(o) for o in found.items],
        "attach": await memory.attachable(body.attach, ctx),
    }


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
