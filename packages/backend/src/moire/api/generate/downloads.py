"""What queueing a batch would have ComfyUI download first."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ...services.generate.downloads import MAX_FILES
from ...services.generate.jobs import get_generation_manager
from .queue_errors import QUEUE_ERRORS, queue_error

router = APIRouter()


class FileIn(BaseModel):
    kind: Literal["checkpoint", "lora", "embedding"]
    name: str = Field(..., min_length=1, max_length=500)


class PlanIn(BaseModel):
    files: list[FileIn] = Field(..., max_length=MAX_FILES)


class DownloadIn(FileIn):
    #: The user's name for it; left out, as it is called already.
    save_as: str | None = Field(None, max_length=500)


@router.post("/downloads/plan")
async def plan(body: PlanIn):
    try:
        return await get_generation_manager().downloads.plan(
            [f.model_dump() for f in body.files]
        )
    except QUEUE_ERRORS as e:
        return queue_error(e)
