"""Generate's conversations (services/llm/conversations.py), the same list on
every browser. Mounted at ``/llm/conversations``.

Bodies are read by hand: a validation error must not repeat what was sent."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request

from ..services.llm import conversations
from ..services.llm.trial_store import Invalid, NotFound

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
