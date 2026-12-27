"""LLM features: the connection, image checks (by hand and in the
background), prompt writing and editing."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Awaitable, Callable

import httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, create_model, model_validator

from ..services.llm import (
    auto,
    brief as brief_mod,
    client,
    connection,
    feedback,
    outlines,
    pictures,
    progress,
    strengths,
    trial_store,
    writer,
)
from ..services.llm.open_suggestion import OpenSuggestion

router = APIRouter()
log = logging.getLogger(__name__)


@router.get("/status")
async def status(fresh: bool = False) -> dict:
    cfg = client.config()
    if cfg is None:
        return {"configured": False}
    try:
        cap = await client.probe(cfg, fresh=fresh, one_try=True)
    except (client.LlmError, httpx.HTTPError) as e:
        # A busy one is told in plain words; what else is wrong, as it was said.
        error = client.plain(e) if client.busy(e) else str(e)
        return {"configured": True, "ok": False, "error": error[:300]}
    return {"configured": True, "ok": True, **cap}


async def _listing() -> dict:
    row = await connection.read()
    return {
        **connection.listing(row),
        "providers": connection.providers(),
        "env": client.config() is not None and connection.in_use(row) is None,
    }


@router.get("/connection")
async def get_connection() -> dict:
    """The active connection's settings, and every saved one by name."""
    return await _listing()


class ConnectionBody(BaseModel):
    provider: str = Field(default="", max_length=40)
    model: str = Field(default="", max_length=300)
    base_url: str = Field(default="", max_length=500)
    api_key: str = Field(default="", max_length=500)
    #: A CA certificate: PEM text, or a file's path.
    ca_bundle: str = Field(default="", max_length=20000)
    #: Model calls at once: None keeps the saved value, 0 drops it
    #: for the default (one for a local server, a few for a hosted API).
    max_output_tokens: int | None = Field(
        default=None, ge=0, le=connection.MAX_OUTPUT_TOKENS
    )
    max_parallel: int | None = Field(default=None, ge=0, le=connection.MAX_PARALLEL)


class SaveBody(ConnectionBody):
    name: str | None = Field(default=None, max_length=60)


@router.put("/connection")
async def put_connection(body: SaveBody) -> dict:
    """Save the active connection (its model is its default)."""
    try:
        doc = await connection.update(body.model_dump(exclude={"name"}), body.name)
    except connection.Incomplete as e:
        raise HTTPException(400, str(e)) from e
    return connection.public(doc)


class NameBody(BaseModel):
    name: str = Field(default="", max_length=60)


@router.post("/connection/profiles")
async def add_profile(body: NameBody) -> dict:
    """A new, empty connection, made the one in use."""
    try:
        await connection.add(body.name)
    except connection.Incomplete as e:
        raise HTTPException(400, str(e)) from e
    return await _listing()


@router.patch("/connection/profiles/{pid}")
async def rename_profile(pid: str, body: NameBody) -> dict:
    try:
        await connection.rename(pid, body.name)
    except KeyError as e:
        raise HTTPException(404, "No such connection") from e
    return await _listing()


@router.delete("/connection/profiles/{pid}")
async def delete_profile(pid: str) -> dict:
    try:
        await connection.remove(pid)
    except KeyError as e:
        raise HTTPException(404, "No such connection") from e
    return await _listing()


class ActiveBody(BaseModel):
    id: str = Field(max_length=40)
    #: For now, over the connection's default; "" is its default.
    model: str = Field(default="", max_length=300)


@router.put("/connection/active")
async def set_active(body: ActiveBody) -> dict:
    """Switch connection and model, leaving each one's default as saved."""
    try:
        await connection.activate(body.id, body.model)
    except KeyError as e:
        raise HTTPException(404, "No such connection") from e
    return await _listing()


class ModelsBody(ConnectionBody):
    #: A saved connection to list for (its stored key), not the active one.
    id: str = Field(default="", max_length=40)


@router.post("/models")
async def list_models(body: ModelsBody) -> dict:
    """What a form's (unsaved) provider, or a saved connection, offers."""
    patch = body.model_dump(exclude={"id"}, exclude_unset=bool(body.id))
    cfg = await connection.draft(patch, body.id, need_model=False)
    if cfg is None:
        return {"models": []}
    try:
        return {"models": await client.list_models(cfg)}
    except (client.LlmError, httpx.HTTPError) as e:
        raise _fail(e) from e


@router.get("/settings")
async def get_settings() -> dict:
    return await auto.get_settings()


# One optional field per setting in auto.DEFAULTS, so a new one is taken
# here without a second edit. ``use_taste`` is for the connection in use.
# A field left out keeps what it was.
SettingsBody = create_model(
    "SettingsBody",
    **{key: (bool | None, None) for key in auto.DEFAULTS},
    use_taste=(bool | None, None),
)


@router.put("/settings")
async def put_settings(body: SettingsBody) -> dict:  # type: ignore[valid-type]
    patch = body.model_dump(exclude_none=True)  # type: ignore[attr-defined]
    return await auto.put_settings(patch)


def _fail(e: Exception) -> HTTPException:
    if isinstance(e, client.CannotAttach):
        return HTTPException(422, str(e))
    # Not set up is this app's state, not a bad answer from the LLM.
    return HTTPException(
        409 if isinstance(e, client.NotSetUp) else 502, f"LLM: {client.plain(e)}"[:400]
    )


@router.get("/feedback/{image_id:path}")
async def get_feedback(image_id: str) -> dict:
    got = await feedback.cached(image_id, outdated=True)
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
    await auto.forget(image_id)
    return got


@router.get("/outlines/{image_id:path}")
async def get_outlines(image_id: str) -> dict:
    """The outlines of the image's findings, made now if they aren't yet.
    ``ready`` is false without the outline model, or with it switched off."""
    got = await feedback.cached(image_id)
    if got is None:
        raise HTTPException(404, "No feedback yet")
    found = await outlines.of_check(got)
    current = await feedback.cached(image_id)
    if current is not None and current["at"] != got["at"]:
        found = await outlines.of_check(current)
        latest = await feedback.cached(image_id)
        current = (
            latest if latest is not None and latest["at"] == current["at"] else None
        )
    return outlines.only(found, current)


@router.get("/pending/{image_id:path}")
async def pending(image_id: str) -> dict:
    """Whether the image's background check is waiting, or why it failed."""
    return await auto.state(image_id)


@router.post("/pending/{image_id:path}")
async def ask_check(image_id: str) -> dict:
    """Queue the image's check, whatever the auto-check setting."""
    await auto.ask(image_id)
    return await auto.state(image_id)


def _streamed(run: Callable[[], Awaitable[dict]]) -> StreamingResponse:
    """``run``'s answer as newline-delimited JSON: each lookup as it starts
    and ends, or fails (:mod:`progress`), then ``{"result": ...}``, or ``{"error",
    "status"}`` as the plain route would have failed."""
    queue: asyncio.Queue[dict] = asyncio.Queue()

    async def work() -> None:
        with progress.listen(queue.put_nowait):
            try:
                queue.put_nowait({"result": await run()})
            except (client.LlmError, httpx.HTTPError) as e:
                err = _fail(e)
                queue.put_nowait({"error": err.detail, "status": err.status_code})
            except Exception:
                log.exception("LLM answer failed")
                queue.put_nowait({"error": "LLM: the answer failed", "status": 500})

    async def lines() -> AsyncIterator[str]:
        task = asyncio.create_task(work())
        try:
            while True:
                item = await queue.get()
                yield json.dumps(item) + "\n"
                if "result" in item or "error" in item:
                    break
        finally:
            # The client gone: the answer nobody waits for stops.
            task.cancel()

    return StreamingResponse(lines(), media_type="application/x-ndjson")


class Attached(BaseModel):
    """An image of the user's own, prepared (base64) and never kept, or a
    library image's id."""

    picture: str | None = Field(default=None, max_length=3_000_000, repr=False)
    library: str | None = Field(default=None, min_length=1, max_length=4000)

    @model_validator(mode="after")
    def _one(self) -> Attached:
        if bool(self.picture) == bool(self.library):
            raise ValueError("Give one image")
        return self


def _prompt_length(text: str | None, refines: bool) -> None:
    """A prompt is up to 4,000 characters; with an open suggestion's words
    added, it may run past that."""
    if text and len(text) > 4000 and not refines:
        raise ValueError("The prompt is longer than 4,000 characters")


class WriteBody(BaseModel):
    #: The answer as a stream: lookups as they happen, then the result.
    stream: bool = False
    chat: bool = False
    conversation: str = Field(default="", max_length=16000)
    #: The conversation branch's working brief (a chat only).
    brief: brief_mod.Brief | None = None
    #: Read what the message adds to the brief: not for the app's own.
    capture: bool = True
    private: bool = False
    ignore_memories: tuple[str, ...] = Field(default=(), max_length=100)
    reference_id: str | None = None
    #: What the user added to the message, in order, in place of
    #: ``reference_id``: when one can't be shown, that is said and nothing
    #: is sent.
    attachments: list[Attached] = Field(
        default_factory=list, max_length=pictures.MAX_ATTACHED
    )
    text: str = Field(min_length=1, max_length=1000)
    current: str | None = Field(default=None, max_length=8000)
    #: ``current`` is the last prompt written, still open: this refines it.
    open_suggestion: bool = False
    variants: int = Field(default=1, ge=1, le=4)
    #: None: as Settings says for the connection in use.
    use_taste: bool | None = None
    #: Characters already in Generate's Character layer.
    characters: list[str] = Field(default_factory=list, max_length=8)
    #: What they bring, their look and outfit: "Name: tag, tag" lines.
    layers: str = Field(default="", max_length=16000)
    #: The draft's checkpoint, else its Generator (whose default it runs).
    checkpoint: str | None = Field(default=None, max_length=400)
    workflow: str | None = Field(default=None, max_length=200)
    #: The conversation's key and whether its checkpoint is locked: what
    #: the turn may read of other conversations and propose (advice.turn).
    thread: str = Field(default="", max_length=100)
    checkpoint_locked: bool = False

    @model_validator(mode="after")
    def _own_length(self) -> WriteBody:
        _prompt_length(self.current, self.open_suggestion)
        return self


async def _attached(body: WriteBody | EditBody) -> dict:
    """The request's images as the writer takes them, checked before anything
    is answered. A library image alone in a chat is a reference like the
    output being viewed, only never left out."""
    given = body.attachments
    if body.chat and len(given) == 1 and given[0].library:
        return {"reference_id": given[0].library, "attachment": True}
    try:
        images = [
            x.library or await asyncio.to_thread(pictures.decoded, x.picture or "")
            for x in given
        ]
    except pictures.BadPicture as e:
        raise HTTPException(422, str(e)) from e
    return {"reference_id": body.reference_id, "images": images}


async def _target(checkpoint: str | None, workflow: str | None) -> str | None:
    """The draft's checkpoint, or none: it only adds an optional note."""
    try:
        return await strengths.target(checkpoint, workflow)
    except Exception:
        log.warning("Couldn't resolve the draft's checkpoint", exc_info=True)
        return checkpoint


@router.post("/write", response_model=None)
async def write(body: WriteBody) -> dict | StreamingResponse:
    images = await _attached(body)
    if body.stream:
        return _streamed(lambda: _write(body, images))
    try:
        return await _write(body, images)
    except (client.LlmError, httpx.HTTPError) as e:
        raise _fail(e) from e


async def _write(body: WriteBody, images: dict) -> dict:
    return await writer.write(
        body.text,
        current=body.current,
        conversation=body.conversation,
        chat=body.chat,
        variants=body.variants,
        use_taste=(
            (await auto.get_settings())["use_taste"]
            if body.use_taste is None
            else body.use_taste
        ),
        **images,
        characters=body.characters,
        layers=body.layers,
        checkpoint=await _target(body.checkpoint, body.workflow),
        workflow=body.workflow,
        thread=body.thread,
        checkpoint_locked=body.checkpoint_locked,
        brief=await trial_store.checked(body.brief),
        capture=body.capture,
        private=body.private,
        ignore_memories=body.ignore_memories,
        open_suggestion=body.open_suggestion,
    )


class EditBody(BaseModel):
    stream: bool = False
    chat: bool = False
    conversation: str = Field(default="", max_length=16000)
    brief: brief_mod.Brief | None = None
    capture: bool = True
    private: bool = False
    ignore_memories: tuple[str, ...] = Field(default=(), max_length=100)
    negative_tags: list[str] = Field(default_factory=list, max_length=2000)
    #: The user's own negative prompt; ``negative_tags`` has a preset's too.
    negative: str = Field(default="", max_length=16000)
    #: What the user locked: a section ("Prompt") or a tag ("tag:blue eyes").
    locks: tuple[str, ...] = Field(default=(), max_length=1000)
    reference_id: str | None = None
    #: What the user added to the message, in order, in place of
    #: ``reference_id``: when one can't be shown, that is said and nothing
    #: is sent.
    attachments: list[Attached] = Field(
        default_factory=list, max_length=pictures.MAX_ATTACHED
    )
    text: str = Field(min_length=1, max_length=1000)
    #: As long as a prompt may be, and what an open suggestion adds to one.
    current: str = Field(max_length=8000)
    characters: list[str] = Field(default_factory=list, max_length=8)
    tags: list[str] = Field(max_length=2000)
    layers: str = Field(max_length=16000)
    variants: int = Field(default=1, ge=1, le=3)
    checkpoint: str | None = Field(default=None, max_length=400)
    workflow: str | None = Field(default=None, max_length=200)
    #: The conversation's key and whether its checkpoint is locked: what
    #: the turn may read of other conversations and propose (advice.turn).
    thread: str = Field(default="", max_length=100)
    checkpoint_locked: bool = False
    #: The last suggestion, still open, that this message is sent over: the
    #: prompt fields here are then as it would make them.
    open_suggestion: OpenSuggestion | None = None

    @model_validator(mode="after")
    def _own_length(self) -> EditBody:
        _prompt_length(self.current, bool(self.open_suggestion))
        return self


@router.post("/edit", response_model=None)
async def edit(body: EditBody) -> dict | StreamingResponse:
    images = await _attached(body)
    if body.stream:
        return _streamed(lambda: _edit(body, images))
    try:
        return await _edit(body, images)
    except (client.LlmError, httpx.HTTPError) as e:
        raise _fail(e) from e


async def _edit(body: EditBody, images: dict) -> dict:
    args = body.model_dump(exclude={"stream", "brief", "attachments"}) | images
    args["open_suggestion"] = body.open_suggestion
    args["brief"] = await trial_store.checked(body.brief)
    args["checkpoint"] = await _target(body.checkpoint, body.workflow)
    return await writer.edit(**args)
