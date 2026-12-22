"""Conversation trials and comparisons (services/llm/trial_store.py, M3):
snapshot a trial at queue time, record the user's explicit judgments, list
what is kept with the observations derived from it, restore a baseline's
recipe, and delete a thread's evidence. Mounted at ``/llm/trials``.

Every write route answers the same whether trial history is on or off;
``stored`` says whether anything was kept."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, HTTPException
from pydantic import BaseModel, Field

from ..database.db import async_conn
from ..services.generate import batches as generation_batches
from ..services.llm import trial_store

router = APIRouter()


def _fail(e: Exception) -> HTTPException:
    if isinstance(e, trial_store.NotFound):
        return HTTPException(404, str(e) or "Not found")
    return HTTPException(422, str(e))


class Change(BaseModel):
    #: Any length: clean_proposed bounds what is read and kept, since a
    #: trial is never refused for what a proposal held.
    field: str = ""
    before: str | None = None
    after: str | None = None


class TrialBody(BaseModel):
    thread: str = Field(max_length=100)
    #: The image the branch builds from.
    baseline: str = Field(min_length=1, max_length=1000)
    batch: int
    #: The batch's creation time, so another batch under a reused id is
    #: never taken for it.
    created: float | None = None
    branch: int | None = None
    #: The changes of the proposal applied before queueing; None: unknown.
    proposed: list[Change] | None = None
    private: bool = False


@router.post("")
async def record_trial(body: TrialBody) -> dict:
    try:
        return await trial_store.record_trial(
            body.thread,
            body.baseline,
            body.batch,
            created=body.created,
            branch=body.branch,
            proposed=None
            if body.proposed is None
            else [c.model_dump() for c in body.proposed],
            private=body.private,
        )
    except (trial_store.Invalid, trial_store.NotFound) as e:
        raise _fail(e) from e


class OutcomeBody(BaseModel):
    thread: str = Field(max_length=100)
    #: The client's own unique id for this judgment: a resend stores once.
    id: str = Field(max_length=100)
    first: str = Field(max_length=1000)
    second: str = Field(max_length=1000)
    preference: str | None = Field(default=None, max_length=10)
    aspects: dict[str, str] = Field(default_factory=dict, max_length=8)
    effect: str | None = Field(default=None, max_length=10)
    aspect: str = Field(default="", max_length=40)
    note: str = Field(default="", max_length=300)
    #: The trial batch the comparison is about, if any, and when it was
    #: made (an id can come back after its batch is deleted).
    batch: int | None = None
    created: float | None = None
    #: The thread's own copy of that trial (as POST "" returned it), for
    #: when the server keeps none.
    trial: dict[str, Any] | None = None
    #: The trial batch's output ids as the thread kept them.
    outputs: list[str] = Field(default_factory=list, max_length=500)
    #: The branch it was judged on: each keeps its own judgment of a pair.
    branch: int | None = None
    private: bool = False


@router.post("/outcomes")
async def record_outcome(body: OutcomeBody) -> dict:
    raw = body.model_dump(
        exclude={
            "thread",
            "batch",
            "created",
            "trial",
            "outputs",
            "branch",
            "private",
        }
    )
    try:
        return await trial_store.record_outcome(
            body.thread,
            raw,
            batch=body.batch,
            created=body.created,
            trial_copy=body.trial,
            outputs=body.outputs,
            branch=body.branch,
            private=body.private,
        )
    except (trial_store.Invalid, trial_store.NotFound) as e:
        raise _fail(e) from e


@router.delete("/outcomes")
async def clear_outcome(
    thread: str,
    first: str,
    second: str,
    ids: list[str] = Body(),
    branch: int | None = None,
) -> dict:
    try:
        return await trial_store.clear_pair(thread, first, second, ids, branch)
    except trial_store.Invalid as e:
        raise _fail(e) from e


@router.get("")
async def list_trials(thread: str | None = None) -> dict:
    try:
        return await trial_store.list_trials(thread)
    except trial_store.Invalid as e:
        raise _fail(e) from e


@router.delete("")
async def delete_thread(thread: str) -> dict:
    try:
        return await trial_store.delete_thread(thread)
    except trial_store.Invalid as e:
        raise _fail(e) from e


@router.delete("/all")
async def clear() -> dict:
    return await trial_store.clear()


@router.get("/baseline/{image_id:path}")
async def baseline(image_id: str) -> dict:
    """What a baseline image ran with, for restoring it: its state (ok,
    hidden, deleted), the batch and request it came from when Moiré queued
    it (the composer replays those), and the recipe snapshot either way
    (from the batch, else the file's metadata)."""
    recipe, state = await trial_store.baseline_recipe(image_id)
    async with async_conn() as conn:
        batch = await generation_batches.batch_of_image(conn, image_id)
    return {"image": image_id, "state": state, "batch": batch, "recipe": recipe}
