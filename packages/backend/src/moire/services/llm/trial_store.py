"""Reading trials from the generation tables and, only while trial history
is on, keeping them (docs/dev/llm-memory.md, M3; the pure part is
:mod:`trials`).

One path whether history is on or off: :func:`snapshot` reads what the
baseline image and the trial batch actually ran with and diffs them;
:func:`record_trial` and :func:`record_outcome` then also write, but only
while the memory setting ``trial_history`` is on, memory isn't paused and
the turn isn't private. Off, the caller keeps what comes back (the browser
thread) and the server keeps nothing.

A chat request carries its own thread's comparisons, which it sends itself;
those of other conversations come only through :mod:`.evidence`, which holds
the conditions for it.
"""

from __future__ import annotations

import re
import time
import uuid
from contextlib import nullcontext
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncConnection

from ...database import schema as t
from ...database.db import async_conn, async_tx
from ..generate import batches as generation_batches, recipe_diff
from ..generate.generators_store import load_generator
from ..images import visibility
from ..tags import sensitivity_filter
from ..tags.image_tags import find_image
from . import memory, trials

_T, _O = t.llm_trials, t.llm_outcomes
_KEY = re.compile(r"[A-Za-z0-9_-]{8,100}")
_EVENT = re.compile(r"[A-Za-z0-9_-]{8,100}")
#: The facets a split or an intended effect can name (memory's).
FACETS = memory.FACETS


class Invalid(ValueError):
    pass


class NotFound(LookupError):
    pass


def thread_key(raw: Any) -> str:
    if not isinstance(raw, str) or not _KEY.fullmatch(raw):
        raise Invalid("a thread key is 8 to 100 letters, digits, - or _")
    return raw


async def enabled() -> bool:
    """Whether trials and outcomes are kept on the server: the setting on
    and memory not paused."""
    s = await memory.get_settings()
    return bool(s.get("trial_history")) and not s["paused"]


# --- Reading what ran ---------------------------------------------------------


async def image_state(conn, image_id: str) -> str:
    """ "ok", "hidden" (quarantine or the sensitivity filter) or "deleted"."""
    there = (
        await conn.execute(sa.select(t.images.c._id).where(t.images.c._id == image_id))
    ).first()
    if there is None:
        return "deleted"
    seen = (
        await conn.execute(
            sa.select(t.images.c._id).where(
                t.images.c._id == image_id, visibility.visible()
            )
        )
    ).first()
    return "ok" if seen else "hidden"


async def provenance(conn, image_id: str) -> dict[str, Any]:
    """Where an image came from: its batch, the request's seed and its place
    in the request; only ``image`` when Moiré didn't queue it (or the batch
    is gone)."""
    b = await generation_batches.batch_of_image(conn, image_id)
    if not b:
        return {"image": image_id}
    return {"image": image_id, "batch": b["id"], "seed": b["seed"], "index": b["index"]}


async def _batch_created(conn, batch_id: int) -> float | None:
    return (
        await conn.execute(
            sa.select(t.generation_batches.c.created_at).where(
                t.generation_batches.c._id == batch_id
            )
        )
    ).scalar()


async def baseline_recipe(image_id: str) -> tuple[dict[str, Any], str]:
    """The recipe a baseline image actually ran with (its batch's, else its
    file's metadata, else nothing known) and its state (ok, hidden,
    deleted)."""
    async with async_conn() as conn:
        state = await image_state(conn, image_id)
        b = await generation_batches.batch_of_image(conn, image_id)
        created = await _batch_created(conn, b["id"]) if b else None
    if b:
        gen = await load_generator(b["generator_id"])
        snap = recipe_diff.from_batch(
            b["inputs"],
            gen,
            seed=b["seed"],
            index=b["index"],
            images=b["images"],
            generator_id=b["generator_id"],
            created_at=created,
        )
        return snap, state
    img = await find_image(image_id, ["gen", "width", "height"], within_filter=False)
    if img and isinstance(img.get("gen"), dict):
        return recipe_diff.from_metadata(
            img["gen"], width=img.get("width"), height=img.get("height")
        ), state
    return {"source": "none", "missing": ["recipe"], "seed": None, "index": None}, state


async def trial_recipe(batch_id: int, created: float | None) -> dict[str, Any]:
    """The trial batch's recipe as queued, with each request's seed. Raises
    :class:`NotFound` when there is no such batch (or another under its id:
    ``created`` must match when given)."""
    b, r = t.generation_batches, t.generation_requests
    async with async_conn() as conn:
        row = (
            await conn.execute(
                sa.select(b.c.inputs, b.c.generator_id, b.c.created_at).where(
                    b.c._id == batch_id
                )
            )
        ).first()
        if row is None or not isinstance(row.inputs, dict):
            raise NotFound("no such batch")
        if (
            created is not None
            and row.created_at is not None
            and abs(row.created_at - created) > 1e-3
        ):
            raise NotFound("no such batch")
        seeds = [
            s
            for (s,) in await conn.execute(
                sa.select(r.c.seed).where(r.c.batch_id == batch_id).order_by(r.c.idx)
            )
        ]
    gen = await load_generator(row.generator_id)
    snap = recipe_diff.from_batch(
        row.inputs,
        gen,
        seed=None,
        index=None,
        images=row.inputs.get("per_request"),
        generator_id=row.generator_id,
        created_at=row.created_at,
    )
    snap["seeds"] = seeds[:50]
    snap["created"] = row.created_at
    return snap


#: The most applied changes read (the latest), and the longest value of
#: one: a prompt's own limit.
MAX_PROPOSED = 1000
MAX_VALUE = 4000


def clean_proposed(raw: Any) -> list[dict[str, Any]] | None:
    """The applied proposal's changes as sent: None when not said. Read
    whole, so the diff attributes every change; what is kept of them is
    :func:`recipe_diff.explaining`."""
    if raw is None:
        return None
    if not isinstance(raw, list):
        raise Invalid("proposed is a list of changes")
    out = []
    for c in raw[-MAX_PROPOSED:]:
        if not isinstance(c, dict):
            continue
        out.append(
            {
                "field": str(c.get("field") or "")[:20],
                "before": str(c.get("before") or "")[:MAX_VALUE] or None,
                "after": str(c.get("after") or "")[:MAX_VALUE] or None,
            }
        )
    return out


async def snapshot(
    baseline_image: str,
    batch_id: int,
    created: float | None = None,
    proposed: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """A trial as it ran: both recipes, the baseline's state and the diff
    (from the snapshots, never from the proposal). Writes nothing."""
    run = await trial_recipe(batch_id, created)
    base, state = await baseline_recipe(baseline_image)
    proposed = clean_proposed(proposed)
    diff = recipe_diff.diff(base, run, proposed)
    return {
        "batch": batch_id,
        "batch_created": run.get("created"),
        "baseline_image": baseline_image,
        "baseline_state": state,
        "baseline": base,
        "trial": run,
        "proposed": recipe_diff.explaining(diff, proposed),
        "diff": diff,
    }


# --- Keeping them -------------------------------------------------------------


def _trial_row(row: Any) -> dict[str, Any]:
    return {
        "id": row._id,
        "thread_key": row.thread_key,
        "branch": row.branch,
        "batch": row.batch_id,
        "batch_created": row.batch_created,
        "baseline_image": row.baseline_image,
        "baseline": row.baseline,
        "trial": row.trial,
        "proposed": row.proposed,
        "diff": row.diff,
        "created_at": row.created_at,
    }


async def _stored_trial(
    conn, key: str, batch_id: int, created: float | None = None
) -> dict[str, Any] | None:
    """The thread's kept trial of batch ``batch_id``: the latest one, and
    with ``created`` only the batch made then (an id can come back after
    its batch is deleted)."""
    q = sa.select(_T).where(_T.c.thread_key == key, _T.c.batch_id == batch_id)
    if created is not None:
        q = q.where(sa.func.abs(_T.c.batch_created - created) < 1e-3)
    row = (await conn.execute(q.order_by(_T.c.created_at.desc()))).first()
    return _trial_row(row) if row else None


async def _gone(key: str) -> bool:
    """Whether the thread was deleted (services/llm/conversations.py): a page
    still open on it elsewhere keeps nothing more under its key."""
    async with async_conn() as conn:
        return await _gone_on(conn, key)


async def _gone_on(conn, key: str) -> bool:
    c = t.conversations
    q = sa.select(c.c._id).where(c.c._id == key, c.c.deleted_at.is_not(None))
    return (await conn.execute(q)).first() is not None


async def _keeps_still(conn, key: str) -> bool:
    """Asked again on the write itself: the thread may have been deleted, or
    history turned off, while the snapshots were read."""
    return await enabled() and not await _gone_on(conn, key)


async def _made_privately(conn, batch_id: int | None, *images: str) -> bool:
    """Whether the trial's batch or one of these images is marked private,
    whatever the caller knows: the conversation that made it may be gone, or
    on another device."""
    b = t.generation_batches.c
    if batch_id is not None:
        inputs = (
            await conn.execute(sa.select(b.inputs).where(b._id == batch_id))
        ).scalar()
        if isinstance(inputs, dict) and generation_batches.made_privately(inputs):
            return True
    for image in images:
        if await generation_batches.private_image(conn, image):
            return True
    return False


async def record_trial(
    key: str,
    baseline_image: str,
    batch_id: int,
    *,
    created: float | None = None,
    branch: int | None = None,
    proposed: list[dict[str, Any]] | None = None,
    private: bool = False,
    connection: AsyncConnection | None = None,
) -> dict[str, Any]:
    """Snapshot a trial at queue time; kept only while history is on and
    the turn isn't private. A trial already kept for the thread and batch
    stays as it was (snapshots are immutable). Returns the trial and
    ``stored``."""
    key = thread_key(key)
    async with (
        nullcontext(connection) if connection is not None else async_conn()
    ) as conn:
        private = private or await _made_privately(conn, batch_id, baseline_image)
    keep = not private and await enabled() and not await _gone(key)
    if keep and created is not None:
        async with (
            nullcontext(connection) if connection is not None else async_conn()
        ) as conn:
            have = await _stored_trial(conn, key, batch_id, created)
        if have:
            return {**_public(have), "stored": True}
    snap = await snapshot(baseline_image, batch_id, created, proposed)
    snap["branch"] = branch
    if not keep:
        return {**_public(snap), "stored": False}
    row = {
        "_id": uuid.uuid4().hex,
        "thread_key": key,
        "branch": branch,
        "batch_id": batch_id,
        "batch_created": snap["batch_created"],
        "baseline_image": baseline_image,
        "baseline": snap["baseline"],
        "trial": snap["trial"],
        "proposed": snap["proposed"],
        "diff": snap["diff"],
        "created_at": time.time(),
    }
    async with (
        nullcontext(connection) if connection is not None else async_tx()
    ) as conn:
        if not await _keeps_still(conn, key):
            return {**_public(snap), "stored": False}
        await conn.execute(sqlite_insert(_T).values(**row).on_conflict_do_nothing())
        have = await _stored_trial(conn, key, batch_id, snap["batch_created"])
    return {**_public(have or {**snap, "id": row["_id"]}), "stored": True}


def _public(trial: dict[str, Any]) -> dict[str, Any]:
    """A trial as the API returns it (what the thread keeps when history is
    off): the snapshots without the stored row's bookkeeping."""
    keep = (
        "id",
        "branch",
        "batch",
        "batch_created",
        "baseline_image",
        "baseline_state",
        "baseline",
        "trial",
        "proposed",
        "diff",
    )
    return {k: trial.get(k) for k in keep if k in trial}


def _side(raw: Any) -> str | None:
    return raw if raw in trials.SIDES else None


def clean_event(raw: dict[str, Any]) -> dict[str, Any]:
    """An outcome event as sent, checked: an explicit judgment (a preference
    or an effect, at least one) of two different images. Raises
    :class:`Invalid`."""
    eid = raw.get("id")
    if not isinstance(eid, str) or not _EVENT.fullmatch(eid):
        raise Invalid("an outcome needs its own id")
    first, second = raw.get("first"), raw.get("second")
    if (
        not isinstance(first, str)
        or not isinstance(second, str)
        or not first
        or not second
    ):
        raise Invalid("an outcome compares two images")
    if first == second:
        raise Invalid("compare two different images")
    pref = raw.get("preference")
    if pref is not None and pref not in trials.PREFERENCES:
        raise Invalid(f"unknown preference {pref!r}")
    effect = raw.get("effect")
    if effect is not None and effect not in trials.EFFECTS:
        raise Invalid(f"unknown effect {effect!r}")
    if pref is None and effect is None:
        raise Invalid("an outcome is the user's preference or effect verdict")
    aspects: dict[str, str] = {}
    for k, v in (
        (raw.get("aspects") or {}).items()
        if isinstance(raw.get("aspects"), dict)
        else []
    ):
        if k in FACETS and _side(v):
            aspects[k] = v
    if pref == "split" and not aspects:
        raise Invalid("a split names which image each aspect went to")
    aspect = str(raw.get("aspect") or "").strip().lower()
    if aspect and aspect not in FACETS:
        raise Invalid(f"unknown aspect {aspect!r}")
    note = " ".join(str(raw.get("note") or "").split())[:300]
    if note and not sensitivity_filter.text_allowed(note):
        note = ""
    return {
        "id": eid,
        "first": first[:1000],
        "second": second[:1000],
        "preference": pref,
        "aspects": aspects if pref == "split" else {},
        "effect": effect,
        "aspect": aspect,
        "note": note,
    }


def _clean_copy(raw: Any) -> dict[str, Any] | None:
    """The trial the thread kept (history off), for assessing only: the
    shape :func:`snapshot` returns, its diff computed again here."""
    if not isinstance(raw, dict):
        return None
    base, run = raw.get("baseline"), raw.get("trial")
    if (
        not isinstance(base, dict)
        or not isinstance(run, dict)
        or not isinstance(raw.get("batch"), int)
    ):
        return None
    proposed = (
        clean_proposed(raw.get("proposed"))
        if isinstance(raw.get("proposed"), list)
        else None
    )
    return {
        "batch": raw["batch"],
        "batch_created": raw.get("batch_created")
        if isinstance(raw.get("batch_created"), (int, float))
        else None,
        "baseline_image": str(raw.get("baseline_image") or ""),
        "baseline": base,
        "trial": run,
        "proposed": proposed,
        "diff": recipe_diff.diff(base, run, proposed),
    }


def preferred(event: dict[str, Any], r1: str, r2: str) -> bool | None:
    """Whether the trial's output was the image preferred: None for both,
    neither, a split or no preference, or when neither is a trial output."""
    pref = event.get("preference")
    if pref == "first" and "trial" in (r1, r2):
        return r1 == "trial"
    if pref == "second" and "trial" in (r1, r2):
        return r2 == "trial"
    return None


async def record_outcome(
    key: str,
    raw: dict[str, Any],
    *,
    batch: int | None = None,
    created: float | None = None,
    trial_copy: Any = None,
    outputs: list[str] | None = None,
    branch: int | None = None,
    private: bool = False,
    connection: AsyncConnection | None = None,
) -> dict[str, Any]:
    """One explicit judgment: checked, its images' provenance read now,
    what it can teach assessed (:func:`trials.assess`), and kept only while
    history is on and the turn isn't private. A resend of the same event id
    stores nothing new and returns what was kept. ``batch``: the trial batch
    the comparison is about, if any, ``created`` its creation time (an id
    can come back); ``trial_copy``: the thread's own copy
    of that trial, used when none is kept here; ``outputs``: the trial
    batch's output ids as the thread kept them, which still place an image
    in it once the batch is deleted (its seed then unknown); ``branch``:
    the thread's branch it was judged on."""
    key = thread_key(key)
    event = clean_event(raw)
    # A trial snapshotted on a private turn keeps its judgments private too.
    private = private or (
        isinstance(trial_copy, dict) and trial_copy.get("private") is True
    )
    async with (
        nullcontext(connection) if connection is not None else async_conn()
    ) as conn:
        private = private or await _made_privately(
            conn, None, event["first"], event["second"]
        )
    keep = not private and await enabled() and not await _gone(key)
    async with (
        nullcontext(connection) if connection is not None else async_conn()
    ) as conn:
        if keep:
            dup = (
                await conn.execute(sa.select(_O).where(_O.c._id == event["id"]))
            ).first()
            if dup is not None:
                return {
                    **await _outcome_view(conn, dup),
                    "stored": True,
                    "duplicate": True,
                }
        first = await provenance(conn, event["first"])
        second = await provenance(conn, event["second"])
    for img in (first, second):
        if "batch" not in img and batch is not None and img["image"] in (outputs or []):
            img["batch"] = batch
    async with (
        nullcontext(connection) if connection is not None else async_conn()
    ) as conn:
        trial = (
            await _stored_trial(conn, key, batch, created)
            if batch is not None
            else None
        )
    trial_id = trial["id"] if trial else None
    if trial is None and batch is not None:
        copy = _clean_copy(trial_copy)
        trial = copy if copy is not None and copy["batch"] == batch else None
        if keep and trial is not None and trial["baseline_image"]:
            # Kept now from what the server itself still reads; the
            # thread's copy only assesses when the batch is gone.
            try:
                kept = await record_trial(
                    key,
                    trial["baseline_image"],
                    batch,
                    created=created
                    if created is not None
                    else trial.get("batch_created"),
                    branch=branch,
                    proposed=trial["proposed"],
                    connection=connection,
                )
                trial, trial_id = kept, kept.get("id")
            except NotFound:
                pass
    r1, r2 = trials.roles(
        first, second, (trial or {}).get("baseline_image"), (trial or {}).get("batch")
    )
    first["role"], second["role"] = r1, r2
    evidence = trials.assess(trial, first, second)
    if evidence["level"] == "preference" and event["effect"] is not None:
        evidence["reasons"] = [
            *evidence["reasons"],
            "an effect verdict needs the baseline and a trial output",
        ]
    outcome = {
        **event,
        "first": first,
        "second": second,
        "preferred": preferred(event, r1, r2),
        "batch": batch,
        "at": time.time(),
    }
    if not keep:
        return {"outcome": outcome, "evidence": evidence, "stored": False}
    async with (
        nullcontext(connection) if connection is not None else async_tx()
    ) as conn:
        if not await _keeps_still(conn, key):
            return {"outcome": outcome, "evidence": evidence, "stored": False}
        await conn.execute(
            sqlite_insert(_O)
            .values(
                _id=event["id"],
                thread_key=key,
                trial_id=trial_id,
                branch=branch,
                first=first,
                second=second,
                preference=event["preference"],
                aspects=event["aspects"] or None,
                effect=event["effect"],
                aspect=event["aspect"],
                note=event["note"],
                created_at=time.time(),
            )
            .on_conflict_do_nothing()
        )
    return {"outcome": outcome, "evidence": evidence, "stored": True}


async def _outcome_view(conn, row: Any) -> dict[str, Any]:
    trial = None
    if row.trial_id:
        tr = (await conn.execute(sa.select(_T).where(_T.c._id == row.trial_id))).first()
        trial = _trial_row(tr) if tr else None
    return _assessed(row, trial)


def _assessed(row: Any, trial: dict[str, Any] | None) -> dict[str, Any]:
    first, second = dict(row.first or {}), dict(row.second or {})
    evidence = trials.assess(trial, first, second)
    event = {
        "id": row._id,
        "preference": row.preference,
        "aspects": row.aspects or {},
        "effect": row.effect,
        "aspect": row.aspect or "",
        "note": row.note or "",
    }
    r1, r2 = first.get("role", "other"), second.get("role", "other")
    outcome = {
        **event,
        "first": first,
        "second": second,
        "preferred": preferred(event, r1, r2),
        "trial": trial["id"] if trial else None,
        "branch": row.branch,
        "at": row.created_at,
    }
    return {"outcome": outcome, "evidence": evidence}


def observation_input(
    view: dict[str, Any], trial: dict[str, Any] | None
) -> dict[str, Any]:
    """An assessed outcome as :func:`trials.observations` reads it."""
    o, ev = view["outcome"], view["evidence"]
    run = (trial or {}).get("trial") or {}
    return {
        "trial": (trial or {}).get("id"),
        "branch": o.get("branch"),
        "first": o["first"].get("image"),
        "second": o["second"].get("image"),
        "effect": o["effect"] if ev["level"] in ("change", "recipe") else None,
        "preferred": o["preferred"],
        "aspect": o["aspect"],
        "checkpoint": run.get("checkpoint"),
        "workflow": run.get("workflow"),
        "at": o.get("at"),
        **ev,
    }


async def list_trials(key: str | None = None) -> dict[str, Any]:
    """The kept trials (a thread's, or all), each with its outcomes, and the
    observations derived from them now, each with the trials that support
    and contradict it."""
    async with async_conn() as conn:
        q = sa.select(_T).order_by(_T.c.created_at)
        o = sa.select(_O).order_by(_O.c.created_at)
        if key is not None:
            key = thread_key(key)
            q, o = q.where(_T.c.thread_key == key), o.where(_O.c.thread_key == key)
        rows = [_trial_row(r) for r in await conn.execute(q)]
        events = list(await conn.execute(o))
    by_id = {r["id"]: {**r, "outcomes": []} for r in rows}
    loose, inputs = [], []
    for e in events:
        trial = by_id.get(e.trial_id) if e.trial_id else None
        view = _assessed(e, trial)
        (trial["outcomes"] if trial else loose).append(view)
        inputs.append(observation_input(view, trial))
    return {
        "trials": list(by_id.values()),
        "comparisons": loose,
        "observations": trials.observations(inputs),
    }


async def observed(without_thread: str | None = None) -> list[dict[str, Any]]:
    """What the kept trials show now, over every conversation (or all but
    ``without_thread``). A comparison naming an image that is hidden now
    (quarantine or the sensitivity filter) doesn't count; one of a deleted
    image still does. The group judged last comes last."""
    im = t.images
    sides = [sa.func.json_extract(s, "$.image") for s in (_O.c.first, _O.c.second)]
    # The hidden ones of the images named, once: not a walk of every image,
    # nor a lookup per outcome.
    named = sa.union(
        sa.select(_T.c.baseline_image.label("id")), *(sa.select(s) for s in sides)
    ).subquery()
    hidden = sa.select(im.c._id).where(
        im.c._id.in_(sa.select(named.c.id)), sa.not_(visibility.visible())
    )
    counted = (
        sa.select(_O)
        .join(_T, _T.c._id == _O.c.trial_id)
        .where(
            _T.c.baseline_image.not_in(hidden),
            *(side.not_in(hidden) for side in sides),
            *([_O.c.thread_key != without_thread] if without_thread else []),
        )
        .order_by(_O.c.created_at)
    )
    async with async_conn() as conn:
        # Mostly there are none (history is off by default): no scan then.
        if (await conn.execute(sa.select(_O.c._id).limit(1))).first() is None:
            return []
        events = (await conn.execute(counted)).all()
        kept = {r._id: _trial_row(r) for r in await conn.execute(sa.select(_T))}
    pairs = [(e, kept[e.trial_id]) for e in events if e.trial_id in kept]
    return trials.observations(
        [observation_input(_assessed(e, trial), trial) for e, trial in pairs]
    )


async def delete_thread(key: str) -> dict[str, int]:
    """Everything kept for a thread: its trials and outcomes."""
    key = thread_key(key)
    async with async_tx() as conn:
        return await delete_thread_tx(conn, key)


async def delete_thread_tx(conn, key: str) -> dict[str, int]:
    """:func:`delete_thread` within the caller's transaction."""
    o = await conn.execute(sa.delete(_O).where(_O.c.thread_key == key))
    tr = await conn.execute(sa.delete(_T).where(_T.c.thread_key == key))
    return {"trials": tr.rowcount or 0, "outcomes": o.rowcount or 0}


async def clear_pair(
    key: str,
    a: str,
    b: str,
    ids: list[str],
    branch: int | None = None,
    *,
    connection: AsyncConnection | None = None,
) -> dict[str, int]:
    """The named outcomes kept for a thread's comparison of images ``a`` and
    ``b`` (either order) on ``branch`` (None: on any): the user cleared
    their judgment, so it no longer counts anywhere. One kept without its
    branch goes too: it could never be cleared otherwise. Its trial stays."""
    key = thread_key(key)
    if not a or not b or a == b:
        raise Invalid("a comparison is of two images")
    one = sa.func.json_extract(_O.c.first, "$.image")
    two = sa.func.json_extract(_O.c.second, "$.image")
    async with (
        nullcontext(connection) if connection is not None else async_tx()
    ) as conn:
        o = await conn.execute(
            sa.delete(_O).where(
                _O.c.thread_key == key,
                _O.c._id.in_(ids),
                sa.or_(sa.and_(one == a, two == b), sa.and_(one == b, two == a)),
                *(
                    []
                    if branch is None
                    else [sa.or_(_O.c.branch == branch, _O.c.branch.is_(None))]
                ),
            )
        )
    return {"outcomes": o.rowcount or 0}


async def clear() -> dict[str, int]:
    """Every kept trial and outcome."""
    async with async_tx() as conn:
        o = await conn.execute(sa.delete(_O))
        tr = await conn.execute(sa.delete(_T))
    return {"trials": tr.rowcount or 0, "outcomes": o.rowcount or 0}


# --- At send time -------------------------------------------------------------


async def checked(brief: Any) -> Any:
    """The request's ``brief`` with its comparisons rechecked now: one
    naming an image that is hidden (quarantine or the sensitivity filter)
    is dropped, a note or a change the filter hides is left out, and the
    label map goes no further than here. A deleted image keeps its
    evidence. The brief itself when there is nothing to check."""
    if brief is None or not (
        brief.verdicts or brief.comparisons or brief.images or brief.baseline_prompt
    ):
        return brief
    labels = {k: v for k, v in brief.images.items() if isinstance(v, str)}
    ids = set(labels.values()) | {v.image_id for v in brief.verdicts if v.image_id}
    hidden_ids: set[str] = set()
    if ids:
        async with async_conn() as conn:
            for image_id in ids:
                if await image_state(conn, image_id) == "hidden":
                    hidden_ids.add(image_id)
    hidden = {label for label, image_id in labels.items() if image_id in hidden_ids}
    verdicts = [
        v.model_copy(
            update={
                "image_id": None,
                **{
                    field: value if sensitivity_filter.text_allowed(value) else None
                    for field in ("facet", "note", "said")
                    if (value := getattr(v, field))
                },
            }
        )
        for v in brief.verdicts
        if (v.image_id or labels.get(v.image)) not in hidden_ids
    ]
    kept = []
    for c in brief.comparisons:
        if c.first in hidden or c.second in hidden:
            continue
        # A change the filter hides is withheld, not dropped, so the count
        # of changes (what the evidence rests on) stays true.
        changes = [
            x
            if sensitivity_filter.text_allowed(f"{x.before or ''} {x.after or ''}")
            else x.model_copy(
                update={"before": None, "after": "(withheld)", "by": None}
            )
            for x in c.changes
        ]
        note = c.note if c.note and sensitivity_filter.text_allowed(c.note) else None
        kept.append(c.model_copy(update={"changes": changes, "note": note}))
    # The baseline's prompt goes only for a baseline checked visible here.
    prompt, negative = brief.baseline_prompt, brief.baseline_negative
    cast = brief.baseline_characters
    if (
        brief.baseline not in labels
        or brief.baseline in hidden
        or (prompt and not sensitivity_filter.text_allowed(prompt))
    ):
        prompt = negative = cast = None
    # Withheld is unknown, never empty: going back then leaves the cast be.
    if cast and not all(sensitivity_filter.text_allowed(c) for c in cast):
        cast = None
    if negative and not sensitivity_filter.text_allowed(negative):
        negative = None
    return brief.model_copy(
        update={
            "verdicts": verdicts,
            "comparisons": kept,
            "images": {},
            "baseline_prompt": prompt,
            "baseline_negative": negative,
            "baseline_characters": cast,
        }
    )
