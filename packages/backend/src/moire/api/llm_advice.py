"""Which checkpoint suits a prompt (services/llm/advice.py): every
checkpoint ComfyUI lists against the current prompt, and all that is known
of one. Mounted at ``/llm/advice``."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from ..services.llm import advice, evidence, strengths

router = APIRouter()


class Scores(BaseModel):
    count: int
    #: Of the scored images; None without any.
    mean: float | None
    #: How many at 1 to 5 stars.
    stars: list[int]


class Tally(BaseModel):
    """Trials by the user's effect verdict; the rest of ``total`` had no
    clear effect."""

    helped: int
    hurt: int
    total: int


class TagMark(BaseModel):
    tag: str
    state: strengths.State
    #: Of the images whose prompt had the tag, unweighted; None when unknown.
    rate: float | None
    n: int
    seen: int
    #: Rare on every checkpoint: the tagger may just not see it.
    unsure: bool


class Checkpoint(BaseModel):
    key: str
    name: str
    #: The installed files under this key, as ComfyUI names them.
    files: list[str]
    installed: bool
    current: bool
    images: int
    #: Of those, made in this workflow by Moiré: 0 is "not tried here".
    ran_here: int
    scores: Scores
    trials: Tally
    tags: list[TagMark]
    #: Against the one in use (None for itself): the tags it clearly draws
    #: more and less often.
    verdict: advice.Verdict | None
    more: list[str]
    less: list[str]


class Switch(BaseModel):
    """A checkpoint change as proposed: ``after`` is the file ComfyUI lists."""

    field: Literal["Checkpoint"]
    before: str | None
    after: str


class Listing(BaseModel):
    tags: list[str]
    #: The prompt's tags the tagger never sees, so nothing is known of them.
    unjudged: list[str]
    current: str | None
    fixed: bool
    locked: bool
    verdict: advice.Verdict
    #: The key of the one that draws more of the prompt, if any is said to.
    suggest: str | None
    switch: Switch | None
    #: Why ``suggest`` comes without a ``switch``.
    held: Literal["locked", "fixed", "ambiguous"] | None
    checkpoints: list[Checkpoint]


class AdviceBody(BaseModel):
    prompt: str = Field(default="", max_length=16000)
    checkpoint: str | None = Field(default=None, max_length=400)
    workflow: str | None = Field(default=None, max_length=200)
    locked: bool = False


@router.post("")
async def for_prompt(body: AdviceBody) -> Listing:
    got = await advice.listing(
        body.prompt, body.checkpoint, body.workflow, locked=body.locked
    )
    return Listing(**got)


class TagRate(BaseModel):
    tag: str
    n: int
    seen: int
    rate: float
    #: Its rate on every other checkpoint, with enough images.
    others: float | None
    checks: int
    #: The rate once the LLM's checks correct the tagger's misses.
    drawn: float | None


class Observation(Tally):
    id: str
    #: What the trials changed, each as one line.
    changes: list[str]
    summary: str
    aspect: str | None
    workflow: str | None
    level: Literal["change", "recipe"]
    lead: bool
    confidence: Literal["normal", "lower"]
    reasons: list[str]


class Profile(BaseModel):
    key: str
    name: str
    files: list[str]
    installed: bool
    images: int
    #: Those its tags are counted on (prompted, and read by the tagger).
    judged: int
    first: float | None
    last: float | None
    ran_here: int
    reliable: list[TagRate]
    dropped: list[TagRate]
    scores: Scores
    #: The latest judged first.
    observations: list[Observation]
    unknown: list[Literal["images", "tags", "scores", "trials", "workflow"]]


@router.get("/profile")
async def one(checkpoint: str | None = None, workflow: str | None = None) -> Profile:
    """The named checkpoint, or the one the workflow runs."""
    name = checkpoint or await strengths.target(None, workflow)
    if not name:
        raise HTTPException(404, "No checkpoint")
    return Profile(**await advice.profile(name, workflow))


@router.get("/observations")
async def observations(
    ids: list[str] = Query(max_length=100), thread: str | None = None
) -> list[Observation]:
    """What a turn's ``obs_`` ids stand for now: one whose trials are deleted
    or hidden isn't listed. ``thread``: the turn's own conversation."""
    return [Observation(**o) for o in await evidence.by_ids(ids, thread)]
