"""Runs: calibration sweeps and experiments the server makes by itself, and
what calibrations found. ``GET /runs/{id}`` is polled like a batch."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from ...services.generate.errors import Invalid, Unavailable
from ...services.generate.runs import calibration, planning, store, sweeps
from ...services.generate.runs.engine import get_run_engine
from ...services.llm import matching
from ..llm import Attached
from .batches import BatchIn

router = APIRouter(prefix="/runs")

_ERRORS = (Invalid, Unavailable, store.NotFound, store.Active)


def _error(e: Exception) -> JSONResponse:
    """Another run going is a 409 that names it (returned); the rest are
    raised: 400, 503 and 404."""
    if isinstance(e, store.Active):
        return JSONResponse(
            status_code=409, content={"detail": str(e), "active": e.run_id}
        )
    status = {Unavailable: 503, store.NotFound: 404}.get(type(e), 400)
    raise HTTPException(status_code=status, detail=str(e)) from e


class StageIn(BaseModel):
    setting: str
    #: Numbers, checkpoint file names, or {sampler, scheduler}.
    values: list[Any] = Field(default_factory=list, max_length=sweeps.MAX_VALUES)


class PlanIn(BaseModel):
    kind: Literal["sweep", "experiment"] = "sweep"
    body: BatchIn
    #: The output it would start from.
    image: str | None = None
    private: bool = False
    lock_negative: bool = False
    #: The checkpoints the user wants compared.
    checkpoints: list[str] = Field(
        default_factory=list, max_length=sweeps.MAX_VALUES + 1
    )
    #: The stages as narrowed so far; left out, all that is proposed.
    stages: list[StageIn] | None = None


class StartIn(BaseModel):
    #: Made by the browser: the same one again is the same run.
    id: str
    kind: Literal["sweep", "experiment"]
    thread: str | None = None
    #: The turn it comes from is private, or its baseline came of one.
    private: bool = False
    body: BatchIn
    image: str | None = None
    #: A sweep's: {stages: [{setting, values}]}.
    plan: dict[str, Any] = Field(default_factory=dict)
    #: An experiment's: what it works towards, and what stays as it is.
    goal: str = Field("", max_length=1000)
    keep: list[Annotated[str, Field(max_length=200)]] = Field(
        default_factory=list, max_length=12
    )
    mode: Literal["supervised", "auto"] | None = None
    #: The images it is to match: ``{picture}``, prepared and base64, or
    #: ``{library}``, an image's id.
    references: list[Attached] = Field(
        default_factory=list, max_length=matching.MAX_REFERENCES
    )
    #: An experiment's: "prompt" and/or "weights"; with ``references`` also
    #: "checkpoint" (those in ``plan``'s ``checkpoints``), "settings", "seed".
    allowed: list[str] = Field(default_factory=list, max_length=10)
    #: What stays as it is, as the composer names it: ``tag:blue eyes``,
    #: ``Prompt``, ``Negative``.
    locks: list[str] = Field(default_factory=list, max_length=200)
    lock_negative: bool = False
    max_images: int
    max_seconds: float


class PickIn(BaseModel):
    stage: int
    #: None keeps the setting as it was before the run tried it.
    step: int | None = None
    then: Literal["next", "closer", "finish"]


class VerdictIn(BaseModel):
    step: int
    verdict: Literal["closer", "same", "worse"]


class BestIn(BaseModel):
    #: 0 is the baseline.
    step: int


class TraitsIn(BaseModel):
    traits: list[Annotated[str, Field(max_length=120)]] = Field(max_length=12)
    #: The list as it was shown when they changed it.
    was: list[str] | None = None


class ModeIn(BaseModel):
    mode: Literal["supervised", "auto"]


class DismissIn(BaseModel):
    workflow: str
    checkpoint: str | None = None


@router.post("/plan")
async def plan(body: PlanIn):
    """What a calibration could try, how many images and how long; or whether
    an experiment can be had. Queues and keeps nothing, and asks no model."""
    try:
        if body.kind == "experiment":
            return await planning.experiment(body.model_dump())
        return await planning.plan(body.model_dump())
    except _ERRORS as e:
        return _error(e)


@router.post("")
async def start(body: StartIn):
    try:
        return await get_run_engine().start_run(body.model_dump())
    except _ERRORS as e:
        return _error(e)


@router.get("")
async def list_runs(thread: str):
    """A conversation's runs, oldest first."""
    engine = get_run_engine()
    found = []
    for run in await store.of_thread(thread):
        try:
            found.append(await engine.view(run.id))
        except store.NotFound:
            # A conversation can be deleted between reads.
            continue
    return found


@router.get("/active")
async def active():
    """The run that isn't ended, or null."""
    run = await store.active()
    try:
        return await get_run_engine().view(run.id) if run else None
    except store.NotFound:
        return None


@router.get("/findings")
async def findings(workflow: str, checkpoint: str | None = None):
    """What was picked for a checkpoint in a workflow, and whether to offer
    a calibration."""
    try:
        return await calibration.findings(workflow, checkpoint)
    except _ERRORS as e:
        return _error(e)


@router.post("/findings/dismiss")
async def dismiss(body: DismissIn):
    """The offer turned down for a checkpoint in a workflow."""
    try:
        await calibration.dismiss(body.workflow, body.checkpoint)
        return await calibration.findings(body.workflow, body.checkpoint)
    except _ERRORS as e:
        return _error(e)


@router.delete("/findings")
async def clear_findings():
    """Every finding, and every offer turned down."""
    return await calibration.clear()


@router.delete("/findings/{finding_id}")
async def forget_finding(finding_id: str):
    return {"findings": await calibration.forget(finding_id)}


@router.get("/{run_id}")
async def get_run(run_id: str):
    try:
        return await get_run_engine().view(run_id)
    except _ERRORS as e:
        return _error(e)


@router.post("/{run_id}/pause")
async def pause(run_id: str):
    try:
        return await get_run_engine().pause(run_id)
    except _ERRORS as e:
        return _error(e)


@router.post("/{run_id}/resume")
async def resume(run_id: str):
    try:
        return await get_run_engine().resume(run_id)
    except _ERRORS as e:
        return _error(e)


@router.post("/{run_id}/stop")
async def stop(run_id: str):
    try:
        return await get_run_engine().stop_run(run_id)
    except _ERRORS as e:
        return _error(e)


@router.post("/{run_id}/mode")
async def set_mode(run_id: str, body: ModeIn):
    try:
        return await get_run_engine().set_mode(run_id, body.mode)
    except _ERRORS as e:
        return _error(e)


@router.post("/{run_id}/traits")
async def set_traits(run_id: str, body: TraitsIn):
    """Put right what an image must have to match the references."""
    try:
        return await get_run_engine().set_traits(run_id, body.traits, body.was)
    except _ERRORS as e:
        return _error(e)


@router.post("/{run_id}/steps/{n}/approve")
async def approve(run_id: str, n: int):
    """Queue the step held for approval."""
    try:
        return await get_run_engine().decide(run_id, n, True)
    except _ERRORS as e:
        return _error(e)


@router.post("/{run_id}/steps/{n}/skip")
async def skip(run_id: str, n: int):
    """Drop the step held for approval, and have another proposed."""
    try:
        return await get_run_engine().decide(run_id, n, False)
    except _ERRORS as e:
        return _error(e)


@router.post("/{run_id}/pick")
async def pick(run_id: str, body: PickIn):
    """Pick a stage's image, and what follows."""
    try:
        return await get_run_engine().pick(run_id, body.stage, body.step, body.then)
    except _ERRORS as e:
        return _error(e)


@router.post("/{run_id}/verdict")
async def verdict(run_id: str, body: VerdictIn):
    """How a step's image compares with the best before it, on the goal."""
    try:
        return await get_run_engine().verdict(run_id, body.step, body.verdict)
    except _ERRORS as e:
        return _error(e)


@router.post("/{run_id}/best")
async def make_best(run_id: str, body: BestIn):
    """Make another step the one to build on."""
    try:
        return await get_run_engine().make_best(run_id, body.step)
    except _ERRORS as e:
        return _error(e)
