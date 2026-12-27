"""Checking Generate's outputs as they arrive, when the setting is on.

A finished run knows its images' ids before the scan has read them and the
tagger has tagged them, so each id waits (in ``llm_checks``, so a restart
resumes it) until its image has a thumbnail and AI tags, then gets one
feedback run. One at a time: the LLM server is shared with the user's own
checks.
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

import httpx
import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert

from ...database import schema as t
from ...database.db import async_conn, async_tx
from .. import app_settings
from ..ai import settings as ai_settings
from ..generate import finished
from ..generate.finished import Finished
from ..generate.states import UNFINISHED
from ..images import visibility as image_visibility
from ..library import storage_fs
from ..tags import sensitivity_filter
from ..tags.image_tags import find_image, id_candidates
from . import client, feedback

log = logging.getLogger(__name__)

ROW = "llm"
#: The settings and their defaults; the API's body is built from these.
DEFAULTS: dict[str, bool] = {
    "check_generated": False,
    "attach_latest": False,
    "check_all": False,
}
WAIT_SECONDS = 15 * 60
# How long an id with no row is waited for: the scan usually reads a placed
# output within seconds, and an output outside every library or deleted
# never gets one.
MISSING_SECONDS = 2 * 60
# How long an image waits for its AI tags when auto-tag is on, counted from
# when its thumbnail is there: past it, the tagger is missing, paused or failing, and the check reads
# the image without them.
TAGS_SECONDS = 2 * 60
POLL_SECONDS = 5
# After the server was unreachable or busy: 30 s, then doubling, up to this.
BACKOFF_SECONDS = 30
BACKOFF_MAX_SECONDS = 5 * 60
# Failed checks are forgotten after this.
KEEP_FAILED_SECONDS = 24 * 3600
# Conversation checks every image of a batch up to this many; a bigger batch
# falls back to the user's own setting rather than a vision call per image.
EVERY_OUTPUT_MAX = 16

_task: asyncio.Task | None = None
# Set by each queueing, cleared by the worker before it reads: a row
# written while it read is never left behind by a worker that just ended.
_kicked = False
# After shutdown: rows are still written (the next start resumes them),
# no worker starts.
_stopped = False


# Whether the writer gets the user's taste profile (what sets their liked
# images apart), kept apart for a local server and a hosted API: the profile
# stays on the user's machine unless they send it to a company themselves.
TASTE = {"taste_local": True, "taste_hosted": False}


def _taste_key() -> str:
    return "taste_hosted" if client.hosted() else "taste_local"


async def get_settings() -> dict[str, Any]:
    """The settings, ``use_taste`` read for the connection in use."""
    saved = await app_settings.read(ROW) or {}
    doc = {**DEFAULTS, **TASTE, **saved}
    return {
        **{k: doc[k] for k in DEFAULTS},
        "use_taste": bool(doc[_taste_key()]),
    }


async def tells_scores(provider: str | None = None) -> bool:
    """Whether ``provider`` (else the one in use) may be told what the user
    scored: a hosted one only with taste sharing on."""
    return not client.hosted(provider) or (await get_settings())["use_taste"]


async def put_settings(body: dict[str, Any]) -> dict[str, Any]:
    """Save the settings ``body`` names; the rest keep their saved value."""
    saved = await app_settings.read(ROW) or {}
    doc = {k: bool(body.get(k, saved.get(k, v))) for k, v in DEFAULTS.items()}
    for k, v in TASTE.items():
        doc[k] = bool(saved.get(k, v))
    if body.get("use_taste") is not None:
        doc[_taste_key()] = bool(body["use_taste"])
    await app_settings.write(ROW, doc)
    return await get_settings()


async def generated(done: Finished) -> None:
    """A request of Generate's has ended (:mod:`..generate.finished`). Every
    image of a small Conversation batch is checked; a bigger one is left to
    the user's own setting, and one that ended without running leaves only its
    batch's last image to check."""
    small = done.conversation and done.count <= EVERY_OUTPUT_MAX
    await queue(
        done.images or [],
        last=await batch_last(done.request_id),
        all_outputs=small and done.images is not None,
        private=done.private,
    )


async def queue(
    ids: list[str],
    *,
    last: str | None = None,
    all_outputs: bool = False,
    private: bool = False,
) -> None:
    """A request's images are placed: ``ids`` are
    the request's, ``last`` the batch's last image once its last request
    has ended (else None). With "check every image" or a small Conversation
    batch (``all_outputs``) each request's images are queued; otherwise only
    the batch's last. A ``private`` batch's stay with the user's own server:
    none is queued for a hosted provider."""
    if client.config() is None or (private and client.hosted()):
        return
    settings = await get_settings()
    if not settings["check_generated"]:
        return
    if all_outputs or settings["check_all"]:
        ids = [i for i in ids if i]
    else:
        ids = [last] if last else []
    if ids:
        await _enqueue(ids, reset=False)


async def batch_last(request_id: int) -> str | None:
    """The last image of the request's batch once none of its requests is
    left to run, else None. Ended without images, the request leaves it to
    an earlier one's; a batch whose tail was cancelled queues nothing."""
    r, o = t.generation_requests, t.generation_outputs
    batch = sa.select(r.c.batch_id).where(r.c._id == request_id).scalar_subquery()
    running = (
        sa.select(r.c._id)
        .where(r.c.batch_id == batch, r.c.state.in_(UNFINISHED))
        .exists()
    )
    last = (
        sa.select(o.c.image_id)
        .join(r, r.c._id == o.c.request_id)
        .where(r.c.batch_id == batch, o.c.image_id != "", ~running)
        .order_by(r.c._id.desc(), o.c.idx.desc())
        .limit(1)
    )
    async with async_conn() as conn:
        return (await conn.execute(last)).scalar()


async def ask(image_id: str) -> None:
    """One image's check, asked for (Conversation's review, a retry):
    queued whatever the setting, so it waits for its thumbnail and tags
    like the rest."""
    image_id = await _canonical(image_id)
    if client.config() is None:
        await _fail(image_id, "No LLM is set up")
        return
    await _enqueue([image_id], reset=True)


async def _canonical(image_id: str) -> str:
    """The image's own id when it has a row (the caller may spell the
    slashes the other way); as given when it has none yet."""
    doc = await find_image(image_id, [], within_filter=False)
    return doc["_id"] if doc is not None else image_id


async def _enqueue(ids: list[str], *, reset: bool) -> None:
    """Waiting rows for ``ids``. A failed check waits again; one already
    waiting keeps its deadline unless ``reset`` (asked for again)."""
    now = time.time()
    c = t.llm_checks.c
    stmt = insert(t.llm_checks).values(
        [
            {
                "image_id": i,
                "state": "waiting",
                "queued_at": now,
                "since": now,
                "until": now + WAIT_SECONDS,
            }
            for i in dict.fromkeys(ids)
        ]
    )
    fresh = {k: stmt.excluded[k] for k in ("state", "queued_at", "since", "until")} | {
        "reason": None,
        "next_at": 0,
        "tries": 0,
        "ended_at": None,
        "thumb_at": None,
    }
    async with async_tx() as conn:
        await conn.execute(
            stmt.on_conflict_do_update(
                index_elements=[c.image_id],
                set_=fresh,
                where=None if reset else c.state == "failed",
            )
        )
    _kick()


def _kick() -> None:
    global _task, _kicked
    _kicked = True
    if _stopped:
        return
    if _task is None or _task.done():
        _task = asyncio.create_task(_work())


async def _done(image_id: str) -> None:
    async with async_tx() as conn:
        await conn.execute(
            sa.delete(t.llm_checks).where(t.llm_checks.c.image_id == image_id)
        )


async def _fail(image_id: str, reason: str) -> None:
    now = time.time()
    stmt = insert(t.llm_checks).values(
        image_id=image_id,
        state="failed",
        reason=reason,
        queued_at=now,
        since=now,
        until=now,
        ended_at=now,
    )
    async with async_tx() as conn:
        await conn.execute(
            stmt.on_conflict_do_update(
                index_elements=[t.llm_checks.c.image_id],
                set_={"state": "failed", "reason": reason, "ended_at": now},
            )
        )


async def _backoff(image_id: str, tries: int, until: float, e: Exception) -> None:
    """Try again later, or fail when later is past the deadline."""
    at = time.time() + min(BACKOFF_SECONDS * 2**tries, BACKOFF_MAX_SECONDS)
    if at > until:
        await _fail(image_id, client.plain(e))
        return
    async with async_tx() as conn:
        await conn.execute(
            sa.update(t.llm_checks)
            .where(t.llm_checks.c.image_id == image_id)
            .values(next_at=at, tries=tries + 1)
        )


async def _ready(image_id: str, thumb_at: float | None) -> str:
    """Whether the image can be checked: "ready"; "wait" (no thumbnail
    yet); "tags" (a thumbnail, its AI tags still to come: ``thumb_at`` is
    when it was first seen so); "missing" (no row: not scanned yet, deleted,
    or outside every library); or "hidden" (the sensitivity filter hides it,
    or its level is still unknown with no tags coming)."""
    doc = await find_image(
        image_id,
        ["ai", "thumb_key"],
        {"level": image_visibility.image_level()},
        within_filter=False,
    )
    if doc is None:
        return "missing"
    top = sensitivity_filter.max_level()
    if top is not None and doc["level"] is not None and doc["level"] > top:
        return "hidden"
    if not doc.get("thumb_key"):
        return "wait"
    path = storage_fs.thumb_path(doc["thumb_key"])
    if path is None or not path.exists():
        return "wait"
    if (
        not doc.get("ai")
        and (thumb_at is None or time.time() - thumb_at < TAGS_SECONDS)
        and (await ai_settings.get_ai_settings()).get("auto_tag")
    ):
        return "tags"
    # No level yet and no tags coming to bring one: the filter hides it.
    if top is not None and doc["level"] is None:
        return "hidden"
    return "ready"


async def _step(row: Any) -> None:
    """One look at a waiting image."""
    image_id = row.image_id
    if await feedback.cached(image_id) is not None:
        await _done(image_id)
        return
    ready = await _ready(image_id, row.thumb_at)
    if ready == "hidden":  # not to be looked at while the filter is on
        await _done(image_id)
        return
    if ready == "ready":
        try:
            # Behind the user's own calls: the server is shared.
            with client.background():
                await feedback.run(image_id)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            if client.transient(e):
                log.info("LLM check of %s waits: %s", image_id, e)
                await _backoff(image_id, row.tries, row.until, e)
                return
            raise
        await _done(image_id)
        return
    now = time.time()
    if ready == "tags" and row.thumb_at is None:
        async with async_tx() as conn:
            await conn.execute(
                sa.update(t.llm_checks)
                .where(t.llm_checks.c.image_id == image_id)
                .values(thumb_at=now)
            )
    if ready == "missing" and now - row.since > MISSING_SECONDS:
        await _fail(image_id, "The image isn't in any library")
    elif now > row.until:
        await _fail(image_id, "The image wasn't ready in time")


async def _prune() -> None:
    """Forget old failures, and failures of images that are gone. A waiting
    image with no row is left alone: its scan may not have read it yet."""
    c = t.llm_checks.c
    gone = ~sa.exists().where(t.images.c._id == c.image_id)
    async with async_tx() as conn:
        await conn.execute(
            sa.delete(t.llm_checks).where(
                c.state == "failed",
                (c.ended_at < time.time() - KEEP_FAILED_SECONDS) | gone,
            )
        )


async def _work() -> None:
    global _kicked
    await _prune()
    while True:
        _kicked = False
        async with async_conn() as conn:
            rows = (
                await conn.execute(
                    sa.select(t.llm_checks)
                    .where(t.llm_checks.c.state == "waiting")
                    .order_by(t.llm_checks.c.queued_at, t.llm_checks.c.image_id)
                )
            ).fetchall()
        if not rows and not _kicked:
            return
        now = time.time()
        for row in rows:
            # A check the user asked for is under way: its result is read
            # on the next pass.
            if row.next_at > now or feedback.running(row.image_id):
                continue
            try:
                await _step(row)
            except asyncio.CancelledError:
                raise
            except Exception as e:  # one bad image doesn't stop the rest
                log.warning("LLM check of %s failed: %s", row.image_id, e)
                known = isinstance(e, (client.LlmError, httpx.HTTPError))
                await _fail(
                    row.image_id, client.plain(e) if known else "The check failed"
                )
        if rows:
            await asyncio.sleep(POLL_SECONDS)


async def start() -> None:
    """At startup: Generate's images are heard of from now on, what was
    waiting gets a fresh deadline and the worker starts."""
    global _stopped
    finished.listen(generated)
    _stopped = False
    now = time.time()
    async with async_tx() as conn:
        await conn.execute(
            sa.update(t.llm_checks)
            .where(t.llm_checks.c.state == "waiting")
            .values(
                since=now, until=now + WAIT_SECONDS, next_at=0, tries=0, thumb_at=None
            )
        )
    _kick()


async def stop() -> None:
    """At shutdown: the worker ends; what it waited for resumes at the next
    start."""
    global _task, _stopped
    _stopped = True
    if _task is not None:
        _task.cancel()
        await asyncio.gather(_task, return_exceptions=True)
        _task = None


async def state(image_id: str) -> dict[str, Any]:
    """Whether the image's check waits or runs (a queued one, or one asked
    for by hand), and why its last queued one failed ("": it didn't)."""
    c = t.llm_checks.c
    ids = id_candidates(image_id)
    async with async_conn() as conn:
        row = (
            await conn.execute(
                sa.select(c.state, c.reason).where(c.image_id.in_(ids)).limit(1)
            )
        ).first()
    return {
        "pending": any(feedback.running(i) for i in ids)
        or (row is not None and row.state == "waiting"),
        "failed": (row.reason or "")
        if row is not None and row.state == "failed"
        else "",
    }


async def forget(image_id: str) -> None:
    """The image was just checked by hand: a failure kept for it is old."""
    c = t.llm_checks.c
    async with async_tx() as conn:
        await conn.execute(
            sa.delete(t.llm_checks).where(
                c.image_id.in_(id_candidates(image_id)), c.state == "failed"
            )
        )
