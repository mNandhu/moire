from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel
import anyio  # type: ignore[import-not-found]
import os
import random

from ..database.db import async_conn, async_tx
from ..database import schema as t
from ..services.metadata import gen_metadata, gen_raw
from ..services.tags import categories as tag_categories, image_tags
from ..services.tags.kinds import is_prompt
from ..services.images import feed as image_feed
from ..services.tags import index as tag_index, sensitivity_filter
from ..services.generate import image_batch, image_recipe
from ..services.images import delete as image_delete, search as image_search
from ..services.images import shuffle as image_shuffle
from ..services.library import thumb_version
from ..services.images.feed import FeedFilter, FeedFilterError
from ..services.tags.image_tags import find_image as _find_image_doc  # type: ignore
from . import image_facets, image_media
from ..models.responses import FeedRow, GroupRow, ImageDetail, documents

router = APIRouter()


class RatingPatch(BaseModel):
    rating: str


# `expected`: write only over this value, else 409 (an undo must not replace
# a newer one).
class ScorePatch(BaseModel):
    score: int
    expected: int | None = None


class QuarantinePatch(BaseModel):
    quarantined: bool
    expected: bool | None = None


class PurgeBody(BaseModel):
    confirm: bool = False


async def _attach_thumb_urls(items: list[dict]) -> None:
    """Replace each row's thumb_key with its versioned streaming thumb route."""
    await thumb_version.urls_for_rows(items)
    for it in items:
        it.pop("thumb_key", None)


def feed_filter(
    q: str | None = Query(default=None, max_length=1000),
    library_id: str | None = Query(default=None),
    no_tags: int | None = Query(default=None, alias="no_tags"),
    no_ai_tags: int | None = Query(default=None, alias="no_ai_tags"),
    ai_tagged: int | None = Query(default=None),
    quarantined: int | None = Query(default=None),
    needs_mapping: int | None = Query(default=None),
    pterms: list[str] | None = Query(default=None),
    plogic: str = Query(default="and"),
    model: list[str] | None = Query(default=None),
    shape: list[str] | None = Query(default=None),
    min_w: int | None = Query(default=None, ge=0),
    max_w: int | None = Query(default=None, ge=0),
    min_h: int | None = Query(default=None, ge=0),
    max_h: int | None = Query(default=None, ge=0),
    group_id: str | None = Query(default=None),
    gen_batch: int | None = Query(default=None),
    workflow: str | None = Query(default=None, max_length=256),
    workflow_sig: str | None = Query(default=None, max_length=256),
    generator: str | None = Query(default=None, max_length=256),
    min_score: int | None = Query(default=None),
    unscored: int | None = Query(default=None),
    unviewed_days: int | None = Query(default=None),
    made_from: float | None = Query(default=None),
    made_to: float | None = Query(default=None),
    sort: str = Query(default="newest"),
) -> FeedFilter:
    """The gallery filter from the query string: one parameter set for every
    route that answers "which images match", so they can't drift."""
    try:
        return FeedFilter(
            q=q,
            library_id=library_id,
            no_tags=no_tags,
            no_ai_tags=no_ai_tags,
            ai_tagged=ai_tagged,
            quarantined=quarantined,
            needs_mapping=needs_mapping,
            pterms=pterms,
            plogic=plogic,
            model=model,
            shape=shape,
            min_w=min_w,
            max_w=max_w,
            min_h=min_h,
            max_h=max_h,
            group_id=group_id,
            gen_batch=gen_batch,
            workflow_id=workflow,
            workflow_sig=workflow_sig,
            generator=generator,
            min_score=min_score,
            unscored=unscored,
            unviewed_days=unviewed_days,
            made_from=made_from,
            made_to=made_to,
            sort=sort,
        )
    except FeedFilterError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.get("", **documents(list[FeedRow]))
async def list_images(
    f: FeedFilter = Depends(feed_filter),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=200, ge=1, le=1000),
    cursor: str | None = Query(default=None),
):
    if cursor and len(cursor) > 1024:
        raise HTTPException(status_code=422, detail="cursor too long")

    headers: dict[str, str] = {}
    if not cursor and offset:
        headers["X-Moire-Warn"] = (
            "offset pagination is deprecated; prefer cursor-based pagination"
        )

    try:
        items, next_cursor = await image_feed.list_feed(
            f, cursor=cursor, limit=limit, offset=offset
        )
    except FeedFilterError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    # The next page's cursor, from the values the server sorted on; the body
    # stays a plain list so other callers are unaffected.
    if next_cursor:
        headers["X-Next-Cursor"] = next_cursor
    await _attach_thumb_urls(items)
    # Rows are plain JSON values already: skip jsonable_encoder's walk, which
    # cost more than the query on a 1000-row page.
    return JSONResponse(items, headers=headers)


SELECT_ALL_CAP = image_feed.SELECT_ALL_CAP


@router.get("/ids")
async def list_image_ids(f: FeedFilter = Depends(feed_filter)):
    """Every image matching the gallery filter, as ids ("Select all"). Same
    filter as the feed, batch grouping aside: these are images, not batches."""
    try:
        ids = await image_feed.list_ids(f, limit=SELECT_ALL_CAP + 1)
    except FeedFilterError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    return JSONResponse(
        {"ids": ids[:SELECT_ALL_CAP], "truncated": len(ids) > SELECT_ALL_CAP}
    )


@router.get("/random", **documents(list[FeedRow]))
async def random_images(
    f: FeedFilter = Depends(feed_filter),
    limit: int = Query(default=50, ge=1, le=image_feed.RANDOM_RUN_CAP),
):
    """Random images matching the gallery filter ("I'm feeling lucky"), a
    new pick each call. Hidden images stay out, as in the feed."""
    try:
        items = await image_feed.random_run(f, limit=limit, start=random.random())
    except FeedFilterError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    await _attach_thumb_urls(items)
    return JSONResponse(items)


@router.post("/reshuffle")
async def reshuffle_images():
    """Re-roll every image's shuffle key: the shuffled feed's next order."""
    return {"images": await image_shuffle.reshuffle()}


@router.get("/search")
async def search_images(
    q: str = Query(min_length=1, max_length=200),
    limit: int = Query(default=8, ge=1, le=50),
):
    """Images whose file name (or folder, inside the library) holds `q`,
    for the Ctrl/Cmd+K search. Hidden images are left out."""
    rows = await image_search.search(q, limit)
    await _attach_thumb_urls(rows)
    return rows


@router.get("/prompt-search")
async def search_prompts(
    q: str = Query(min_length=1, max_length=200),
    limit: int = Query(default=2, ge=1, le=20),
    quarantined: int | None = Query(default=None),
):
    """The newest images of the view (``quarantined=1`` the Quarantined
    view, as the feed takes it) whose positive prompt holds ``q``, each with
    the part of the prompt around it: the gallery search's "Prompt contains"
    row. What the sensitivity filter hides is left out."""
    return await image_search.search_prompts(q, limit, quarantined)


# Route order is load-bearing: fixed paths (/models, /stats, /groups...) must
# be registered before the `/{image_id:path}` catch-all below, or it swallows
# them as image ids. Sub-routers are included here, in that order.
router.include_router(image_media.router)
router.include_router(image_facets.router)


@router.get("/groups", **documents(list[GroupRow]))
async def list_groups(
    f: FeedFilter = Depends(feed_filter),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=200, ge=1, le=1000),
    cursor: str | None = Query(default=None),
):
    """Batch-collapsed view of the same feed: images sharing a gen_group_id fold
    into one entry (the member first in the sort is the representative, plus
    the count of members matching the filter). Prompt-less / ungrouped images
    stand alone. Cursor-paged like `/images` (`X-Next-Cursor`); a batch shows
    once however its members fall across pages. group_id is honored like any
    other filter (it narrows the view to that one batch)."""
    if cursor and len(cursor) > 1024:
        raise HTTPException(status_code=422, detail="cursor too long")
    try:
        out, next_cursor = await image_feed.list_groups(
            f, cursor=cursor, limit=limit, offset=offset
        )
    except FeedFilterError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    await _attach_thumb_urls(out)
    headers = {"X-Next-Cursor": next_cursor} if next_cursor else {}
    return JSONResponse(out, headers=headers)


#: The most images one comparison holds (features/compare/lib/compareUrl.ts).
MAX_COMPARED = 8


@router.get("/compare")
async def compare_images(
    image: list[str] = Query(min_length=1, max_length=MAX_COMPARED),
):
    """What each image was made with, in the order asked for, for the Compare
    view to lay side by side; null for one that is gone or hidden."""
    return [await image_recipe.compared(i) for i in dict.fromkeys(image)]


@router.get("/{image_id:path}/workflow")
async def get_image_workflow(image_id: str):
    """Generation data for copy-workflow / remix.

    Format-aware: ComfyUI returns the `workflow` (UI graph, drops onto canvas)
    plus the `prompt` (API graph); A1111 returns the `parameters` string.
    """
    if not await _find_image_doc(image_id, ()):
        raise HTTPException(status_code=404, detail="Image not found")
    async with async_conn() as conn:
        raw = await gen_raw.raw_for(conn, image_id)
    if not raw:
        raise HTTPException(status_code=404, detail="No generation data for image")

    # Sanitize on the way out: the stored graph can carry NaN/Infinity (ComfyUI's
    # `is_changed`) which Starlette's strict JSON renderer 500s on.
    source = raw.get("source")
    if source == "comfyui":
        return gen_metadata.sanitize_json(
            {
                "source": "comfyui",
                "workflow": raw.get("workflow"),
                "prompt": raw.get("prompt"),
            }
        )
    if source == "a1111":
        return {"source": "a1111", "parameters": raw.get("parameters")}
    return {"source": source}


async def tagger_blind(tags: list[str]) -> list[str]:
    """The prompt tags of ``tags`` outside the tagger's word list (general
    tags and character names); none without a tagger set up."""
    vocab = await tag_categories.load()
    known = vocab.general | vocab.names
    if not known:
        return []
    return [
        name
        for tag in tags
        if is_prompt(tag)
        and (name := tag.split(":", 1)[1]).lower() not in known
        # Rating words are what the tagger rates, not a tag it looks for.
        and image_tags.normalize_rating(name) is None
    ]


@router.get("/{image_id:path}", **documents(ImageDetail))
async def get_image(image_id: str):
    img = await _find_image_doc(
        image_id,
        extra={"gen_batch": image_batch.batch_id_of_image(t.images.c._id)},
    )
    if not img:
        # There but hidden by the sensitivity filter: say so (the viewer
        # shows that, not "not found").
        if await _find_image_doc(image_id, (), within_filter=False):
            raise HTTPException(
                status_code=403, detail="Hidden by the sensitivity filter"
            )
        raise HTTPException(status_code=404, detail="Image not found")
    # Bookkeeping (the shuffle order's key, when it was last opened), nothing
    # the image view shows.
    img.pop("shuffle_key", None)
    img.pop("last_viewed_at", None)
    # Prompt words above the filter's level: the viewer blurs them. With
    # the level they were read under, so a document cached from before a
    # filter change is told apart from a fresh one.
    gen = img.get("gen") or {}
    img["hidden_spans"] = {
        field: sensitivity_filter.hidden_prompt_spans(gen.get(field), gen.get("source"))
        for field in ("prompt", "negative")
    }
    shown = sensitivity_filter.state()
    img["hidden_level"] = shown["max_level"]
    img["hidden_blur"] = shown["blur_prompts"]
    img["tagger_blind"] = await tagger_blind(img.get("tags") or [])
    await thumb_version.urls_for_rows([img])
    return img


@router.post("/{image_id:path}/rating")
async def set_image_rating(image_id: str, body: RatingPatch):
    rating = image_tags.normalize_rating(body.rating)
    if rating is None:
        raise HTTPException(
            status_code=422,
            detail="rating must be one of '-', 'general', 'sensitive', 'questionable', 'explicit'",
        )
    result = await image_tags.set_rating(image_id, rating)
    if result is None:
        raise HTTPException(status_code=404, detail="Image not found")
    rid, rating = result
    # Unrated hands the rating back to the AI tagger: answer with its pick.
    return {"_id": rid, "rating": rating}


@router.post("/{image_id:path}/score")
async def set_image_score(image_id: str, body: ScorePatch):
    """Set the 0-5 quality score (distinct from the content-safety `rating`)."""
    if not (0 <= body.score <= 5):
        raise HTTPException(status_code=422, detail="score must be 0-5")
    try:
        res = await image_tags.set_score(image_id, body.score, body.expected)
    except image_tags.ChangedSince:
        raise HTTPException(status_code=409, detail="The score has changed since")
    if res is None:
        raise HTTPException(status_code=404, detail="Image not found")
    rid, previous = res
    return {"_id": rid, "score": body.score, "previous": previous}


@router.post("/{image_id:path}/viewed", status_code=204)
async def mark_image_viewed(image_id: str):
    """Note that the image view showed the image now (the "not opened
    lately" filter reads it). An image the sensitivity filter hides is not
    found, as the view can't show it."""
    if not await _find_image_doc(image_id, ()):
        raise HTTPException(status_code=404, detail="Image not found")
    if await image_tags.set_viewed(image_id) is None:
        raise HTTPException(status_code=404, detail="Image not found")


@router.post("/{image_id:path}/quarantine")
async def set_image_quarantine(image_id: str, body: QuarantinePatch):
    """Toggle the DB-only quarantine flag (hides from default feed; no disk I/O)."""
    try:
        res = await image_tags.set_quarantine(image_id, body.quarantined, body.expected)
    except image_tags.ChangedSince:
        raise HTTPException(status_code=409, detail="Quarantine has changed since")
    if res is None:
        raise HTTPException(status_code=404, detail="Image not found")
    rid, previous = res
    return {"_id": rid, "quarantined": body.quarantined, "previous": previous}


@router.post("/{image_id:path}/purge")
async def purge_image(image_id: str, body: PurgeBody):
    """Permanently delete the original file from disk + all DB/thumb records.

    Irreversible. A DB-only delete would resurrect on the next scan (the file is
    rediscovered), so purge must remove the file itself. Guarded by `confirm`.
    """
    if not body.confirm:
        raise HTTPException(status_code=400, detail="purge requires confirm=true")
    img = await _find_image_doc(image_id, ("path", "thumb_key"), within_filter=False)
    if not img:
        raise HTTPException(status_code=404, detail="Image not found")

    rid = img["_id"]
    path = img.get("path")
    if path:

        def _unlink():
            try:
                os.remove(path)
            except FileNotFoundError:
                pass

        await anyio.to_thread.run_sync(_unlink)  # type: ignore[attr-defined]

    async with async_tx() as conn:
        # image_tags / image_gen_terms rows cascade via the FK.
        keys = await image_delete.delete_rows_async(
            conn, [rid], thumb_keys=[img.get("thumb_key")]
        )
    # Cascaded away this image's join rows, so the tag counts moved.
    tag_index.invalidate()
    await anyio.to_thread.run_sync(image_delete.drop_thumbs, keys)  # type: ignore[attr-defined]

    return {"_id": rid, "purged": True}
