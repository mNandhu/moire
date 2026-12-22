"""Generate's conversations (services/llm/conversations.py), the same list on
every browser. Mounted at ``/llm/conversations``.

Bodies are read by hand: a validation error must not repeat what was sent."""

from __future__ import annotations

import base64
from typing import Any

import anyio
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse

from ..services.library import storage_fs
from ..services.llm import conversations, pictures
from ..services.llm.trial_store import Invalid, NotFound, thread_key

router = APIRouter()


def _fail(e: Exception) -> HTTPException:
    if isinstance(e, conversations.Deleted):
        return HTTPException(410, str(e))
    return HTTPException(404 if isinstance(e, NotFound) else 422, str(e))


@router.get("")
async def list_conversations() -> list[dict]:
    return await conversations.listing()


@router.get("/{key}")
async def read_conversation(key: str, since: int = 0) -> dict:
    try:
        return await conversations.read(key, since)
    except (conversations.Deleted, Invalid, NotFound) as e:
        raise _fail(e) from e


async def _body(request: Request) -> dict[str, Any]:
    try:
        body = await request.json()
    except ValueError:
        body = None
    rev, last, parts, by = (
        (body.get("rev"), body.get("last", 0), body.get("parts"), body.get("by", ""))
        if isinstance(body, dict)
        else (None,) * 4
    )
    if (
        not isinstance(rev, int)
        or isinstance(rev, bool)
        or rev < 0
        or not isinstance(last, int | float)
        or not isinstance(parts, dict)
        or not isinstance(by, str)
    ):
        raise HTTPException(422, "a write needs its revision and parts")
    return {"rev": rev, "last": float(last), "parts": parts, "by": by[:64]}


@router.post("/{key}")
async def write_conversation(key: str, request: Request) -> dict:
    body = await _body(request)
    try:
        return await conversations.write(key, **body)
    except (conversations.Deleted, Invalid, NotFound) as e:
        raise _fail(e) from e


@router.delete("/{key}")
async def delete_conversation(key: str) -> dict:
    try:
        return await conversations.delete(key)
    except Invalid as e:
        raise _fail(e) from e


async def _image_body(request: Request, limit: int) -> bytes:
    """The body as it is, in memory: a form's upload would be spooled to a
    file, and a private turn's image must not be written anywhere."""
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > limit:
            raise HTTPException(413, f"That image is over {limit // 1_000_000} MB.")
    return bytes(data)


def _bad(e: pictures.BadPicture) -> HTTPException:
    return HTTPException(413 if isinstance(e, pictures.TooBig) else 422, str(e))


@router.post("/images/prepare")
async def prepare_image(request: Request) -> dict:
    """An image file (the body) made ready to attach to a message: checked,
    scaled down and stripped. Nothing is kept; the browser holds it."""
    raw = await _image_body(request, pictures.MAX_BYTES)
    try:
        data = await anyio.to_thread.run_sync(pictures.prepare, raw)  # type: ignore[attr-defined]
    except pictures.BadPicture as e:
        raise _bad(e) from e
    return {"id": pictures.id_of(data), "data": base64.b64encode(data).decode()}


@router.put("/{key}/images/{picture}")
async def keep_image(key: str, picture: str, request: Request) -> dict:
    """Keeps a prepared image that a turn of the conversation names."""
    raw = await _image_body(request, pictures.MAX_PREPARED)
    try:
        key = thread_key(key)
        data = await anyio.to_thread.run_sync(pictures.checked, raw)  # type: ignore[attr-defined]
        if not await pictures.keep(key, picture, data):
            raise HTTPException(404, "No turn of this conversation has this image")
    except pictures.BadPicture as e:
        raise _bad(e) from e
    except Invalid as e:
        raise _fail(e) from e
    return {"ok": True}


@router.head("/{key}/images/{picture}")
@router.get("/{key}/images/{picture}")
async def read_image(key: str, picture: str) -> FileResponse:
    try:
        key = thread_key(key)
    except Invalid as e:
        raise _fail(e) from e
    path = (
        await anyio.to_thread.run_sync(storage_fs.chat_image_path, key, picture)  # type: ignore[attr-defined]
        if pictures.is_id(picture)
        else None
    )
    if path is None:
        raise HTTPException(404, "No such image")
    # Taken off the server, it is gone from caches as well.
    return FileResponse(
        path, media_type="image/webp", headers={"Cache-Control": "no-store"}
    )
