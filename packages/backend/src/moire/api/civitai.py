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


async def _on() -> None:
    if not await settings.enabled():
        raise HTTPException(status_code=409, detail="CivitAI is turned off")


On = Depends(_on)


def _failed(e: CivitaiError) -> HTTPException:
    status = e.status if e.status in (404, 429) else 502
    return HTTPException(status_code=status, detail=str(e))


class SettingsIn(BaseModel):
    enabled: bool


class KeyIn(BaseModel):
    """The user's API key; empty: none."""

    key: str = Field(max_length=200)


class LinkIn(BaseModel):
    """Which version an installed file is: ``version_id``, or a pasted
    ``url``. Neither: not one of CivitAI's."""

    kind: Kind
    name: str
    version_id: int | None = None
    url: str | None = None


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
        "has_key": bool(await settings.api_key()),
    }


@router.put("")
async def put_settings(body: SettingsIn):
    await settings.set_enabled(body.enabled)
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
    base: str | None = None,
    q: str | None = None,
    sort: catalogue.Sort = "downloads",
    cursor: str | None = None,
):
    try:
        return await catalogue.models(kind, base, q, sort, cursor)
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
):
    try:
        return await catalogue.images(version, sort, cursor)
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


@router.put("/links", dependencies=[On])
async def put_link(body: LinkIn):
    version_id = body.version_id
    try:
        if body.url:
            model_id, version_id = links.parse_url(body.url)
            if version_id is None and model_id is None:
                raise HTTPException(400, "That isn't a CivitAI model's address")
            if version_id is None:
                found = (await catalogue.model(model_id))["versions"]
                if len(found) != 1:
                    raise HTTPException(
                        400, "Open the version on CivitAI and copy its address"
                    )
                version_id = found[0]["id"]
        await links.put(body.kind, body.name, version_id)
    except links.LinkError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except CivitaiError as e:
        raise _failed(e) from e
    return await links.view()
