"""Browsing CivitAI, and which of its models the installed ones are. Off until
turned on: every route but the switch says so."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from .generate.comfyui import WorkflowIn
from ..services.civitai import catalogue, links, recipe, settings
from ..services.civitai.workflow import WorkflowError
from ..services.civitai.client import CivitaiError
from ..services.tags import index as tag_index

router = APIRouter()

Kind = Literal["checkpoint", "lora", "embedding"]
#: Any of these base models; all where there are none.
Bases = Annotated[list[str], Query(max_length=30)]


async def _on() -> None:
    if not await settings.enabled():
        raise HTTPException(status_code=409, detail="CivitAI is turned off")


On = Depends(_on)


def _failed(e: CivitaiError) -> HTTPException:
    status = e.status if e.status in (404, 429) else 502
    return HTTPException(status_code=status, detail=str(e))


class SettingsIn(BaseModel):
    enabled: bool | None = None
    #: Whether models are looked for by their files' names.
    guess: bool | None = None


class KeyIn(BaseModel):
    """The user's API key; empty: none."""

    key: str = Field(max_length=200)


class FileIn(BaseModel):
    """An installed file."""

    kind: Kind
    name: str


class LinkIn(BaseModel):
    """Which version an installed file is. None: not one of CivitAI's."""

    kind: Kind
    name: str
    version_id: int | None = None


class ResourceIn(BaseModel):
    kind: Kind | None = None
    version_id: int | None = None
    name: str | None = None
    weight: float | None = None


class ImageSettingsIn(BaseModel):
    sampler: str | None = None
    steps: float | None = None
    cfg: float | None = None
    size: tuple[int, int] | None = None


class ImageIn(BaseModel):
    """An image as ``/images`` lists it, and the version it was under."""

    prompt: str | None = None
    negative: str | None = None
    width: int | None = None
    height: int | None = None
    settings: ImageSettingsIn
    resources: list[ResourceIn] = Field(max_length=catalogue.MAX_VERSIONS)
    version: int | None = None


class PickIn(BaseModel):
    version_id: int


@router.get("")
async def get_settings():
    """The key itself never leaves the server, only whether there is one."""
    return {
        "enabled": await settings.enabled(),
        "guess": await settings.guesses(),
        "has_key": bool(await settings.api_key()),
    }


@router.put("")
async def put_settings(body: SettingsIn):
    if body.enabled is not None:
        await settings.set_enabled(body.enabled)
    if body.guess is not None:
        await settings.set_guesses(body.guess)
    await links.match_soon()
    # A LoRA's base model may now be CivitAI's word.
    tag_index.invalidate()
    return await get_settings()


@router.put("/key")
async def put_key(body: KeyIn):
    await settings.set_api_key(body.key)
    return await get_settings()


async def _workflow():
    graph, name = await settings.workflow()
    return {"name": name, "graph": graph}


@router.get("/workflow")
async def get_workflow():
    return await _workflow()


@router.put("/workflow")
async def put_workflow(body: WorkflowIn):
    try:
        await settings.set_workflow(body.graph, body.name)
    except WorkflowError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return await _workflow()


@router.get("/models", dependencies=[On])
async def get_models(
    kind: Kind,
    base: Bases = (),
    q: str | None = None,
    sort: catalogue.Sort = "downloads",
    cursor: str | None = None,
    tag: Annotated[str | None, Query(max_length=100)] = None,
    period: catalogue.Period | None = None,
    made: catalogue.Made | None = None,
    format: catalogue.Format | None = None,
    by: Annotated[str | None, Query(max_length=100)] = None,
    hide: Annotated[list[catalogue.Hide], Query()] = (),
):
    try:
        return await catalogue.models(
            kind, base, q, sort, cursor, tag, period, made, format, by, hide
        )
    except CivitaiError as e:
        raise _failed(e) from e


@router.get("/suggest", dependencies=[On])
async def get_suggestions(
    kind: Kind,
    q: Annotated[str, Query(min_length=1, max_length=200)],
    base: Bases = (),
):
    try:
        return await catalogue.suggest(kind, base, q)
    except CivitaiError as e:
        raise _failed(e) from e


@router.get("/models/{model_id}", dependencies=[On])
async def get_model(model_id: int):
    try:
        return await catalogue.model(model_id)
    except CivitaiError as e:
        raise _failed(e) from e


@router.get("/images", dependencies=[On])
async def get_images(
    version: int,
    sort: catalogue.ImageSort = "reactions",
    cursor: str | None = None,
    by: Annotated[str | None, Query(max_length=100)] = None,
):
    try:
        return await catalogue.images(version, sort, cursor, by)
    except CivitaiError as e:
        raise _failed(e) from e


@router.get("/versions", dependencies=[On])
async def get_versions(
    ids: Annotated[list[int], Query(max_length=catalogue.MAX_VERSIONS)],
):
    try:
        return await catalogue.shown_versions(ids)
    except CivitaiError as e:
        raise _failed(e) from e


@router.post("/recipe", dependencies=[On])
async def post_recipe(body: ImageIn):
    """What Generate starts from to make an image like this one."""
    try:
        return await recipe.recipe(body.model_dump())
    except CivitaiError as e:
        raise _failed(e) from e


@router.post("/picks", dependencies=[On])
async def post_pick(body: PickIn):
    """A version picked for Generate, installed or not."""
    try:
        await links.expect([body.version_id])
    except CivitaiError as e:
        raise _failed(e) from e
    return await links.view()


@router.get("/links")
async def get_links():
    """The installed files CivitAI knows; none while it is off."""
    return await links.view()


@router.post("/links/find", dependencies=[On])
async def find_link(body: FileIn):
    """Links the file to the version of just its name; ``found`` False when
    CivitAI's search has none, or several."""
    try:
        found = await links.find(body.kind, body.name)
    except links.LinkError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except CivitaiError as e:
        raise _failed(e) from e
    return {**await links.view(), "found": found}


@router.put("/links", dependencies=[On])
async def put_link(body: LinkIn):
    try:
        await links.put(body.kind, body.name, body.version_id)
    except links.LinkError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except CivitaiError as e:
        raise _failed(e) from e
    return await links.view()
