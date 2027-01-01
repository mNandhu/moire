"""Read side of generation: batch list, batch detail, and a Generator's view
with its test run's status (the gate itself is :mod:`generator_test`). Outputs are joined to ``images`` here, so "waiting for scan" is simply an
output whose image row doesn't exist yet.
"""

from __future__ import annotations

import time
from typing import TYPE_CHECKING, Any

import sqlalchemy as sa

from ...database.db import async_conn, async_tx
from ...database import schema as t
from . import (
    estimate as generation_estimate,
    generator_setup,
    model_profiles,
    redraw,
)
from ..images import visibility as image_visibility
from ..library import thumb_version
from .clip_skip import with_clip_skip
from .generator_discovery import fixed_values
from .generator_graph import sampling_defaults, slot_value
from .states import FAILED, HIDDEN, UNFINISHED
from .generators_store import load_generator
from .image_batch import NOT_TEST, image_batch
from .image_marks import is_marked

if TYPE_CHECKING:
    from .jobs import GenerationManager

_b, _r, _o, _i = (
    t.generation_batches,
    t.generation_requests,
    t.generation_outputs,
    t.images,
)

# Requests the UI shows: a request split by "Retry one at a time" is replaced
# by its singles.
_VISIBLE = _r.c.state.not_in(HIDDEN)
# How long a finished request's missing output counts as still arriving.
ARRIVING_SECONDS = 300


def batch_state(states: list[str], connected: bool) -> str:
    """running / paused (ComfyUI down mid-batch) / done / failed (some
    requests failed or were lost) / cancelled. Pure."""
    if not states:
        return "done"
    if any(s in UNFINISHED for s in states):
        return "running" if connected else "paused"
    if all(s == "cancelled" for s in states):
        return "cancelled"
    if any(s in FAILED for s in states):
        return "failed"
    return "done"


async def _outputs(conn, reqs: list[Any]) -> dict[int, list[dict[str, Any]]]:
    """Each request's outputs. ``arriving``: made, not in the library yet
    (downloading or waiting for the scan), for a while after the request
    finished; past that, a missing one was deleted."""
    if not reqs:
        return {}
    request_ids = [q._id for q in reqs]
    recent = time.time() - ARRIVING_SECONDS
    fresh = {q._id for q in reqs if (q.finished_at or 0) > recent}
    rows = (
        await conn.execute(
            sa.select(
                _o.c.request_id,
                _o.c.idx,
                _o.c.image_id,
                _o.c.filename,
                _i.c._id.label("found"),
                _i.c.quarantined,
                _i.c.score,
                _i.c.width,
                _i.c.height,
                image_visibility.within_filter().label("shown"),
            )
            .select_from(_o.outerjoin(_i, _i.c._id == _o.c.image_id))
            .where(_o.c.request_id.in_(request_ids))
            .order_by(_o.c.request_id, _o.c.idx)
        )
    ).fetchall()
    # An output the sensitivity filter hides is listed (the batch's count
    # stays true) with no picture.
    thumbs = await thumb_version.urls(
        r.image_id for r in rows if r.found is not None and r.shown
    )
    out: dict[int, list[dict[str, Any]]] = {}
    for row in rows:
        out.setdefault(row.request_id, []).append(
            {
                "idx": row.idx,
                "image_id": row.image_id,
                "filename": row.filename,
                "in_library": row.found is not None,
                "arriving": row.found is None and row.request_id in fresh,
                "quarantined": bool(row.quarantined),
                "hidden": row.found is not None and not row.shown,
                "score": row.score,
                "width": row.width,
                "height": row.height,
                "thumb_url": thumbs.get(row.image_id),
            }
        )
    return out


async def batch_exists(batch_id: int) -> bool:
    async with async_conn() as conn:
        found = (
            await conn.execute(sa.select(_b.c._id).where(_b.c._id == batch_id))
        ).first()
    return found is not None


async def get_batch(batch_id: int, manager: GenerationManager) -> dict[str, Any] | None:
    async with async_conn() as conn:
        batch = (await conn.execute(sa.select(_b).where(_b.c._id == batch_id))).first()
        if batch is None:
            return None
        reqs = (
            await conn.execute(
                sa.select(_r)
                .where(_r.c.batch_id == batch_id, _VISIBLE)
                .order_by(_r.c.idx)
            )
        ).fetchall()
        outputs = await _outputs(conn, reqs)
        original = await _original(conn, batch.inputs)
        ran = dict(
            (
                await conn.execute(
                    sa.select(
                        t.generation_run_times.c.request_id,
                        t.generation_run_times.c.seconds,
                    ).where(
                        t.generation_run_times.c.request_id.in_([q._id for q in reqs])
                    )
                )
            ).fetchall()
        )
    gen = await load_generator(batch.generator_id)
    unfinished = any(q.state in UNFINISHED for q in reqs)
    expected = (
        (await generation_estimate.queue_plan(manager.started, manager.current))[
            "requests"
        ]
        if unfinished
        else {}
    )
    requests = []
    for q in reqs:
        requests.append(
            {
                "_id": q._id,
                "idx": q.idx,
                "state": q.state,
                "seed": q.seed,
                "images": q.images,
                "error": q.error,
                "progress": manager.progress.get(q.prompt_id) if q.prompt_id else None,
                "queued_at": q.queued_at,
                "finished_at": q.finished_at,
                # Seconds ComfyUI spent on it; None before it ends.
                "ran": ran.get(q._id),
                # Before it ends: the seconds it should take (None without
                # history), and how long ComfyUI has been running it (None
                # until it starts; seconds, so the client's clock doesn't matter).
                "expected": expected.get(q._id),
                "elapsed": manager.running_for(q.prompt_id),
                "outputs": outputs.get(q._id, []),
            }
        )
    return {
        "_id": batch._id,
        "name": batch.name,
        "auto_name": batch.auto_name,
        "generator": {"_id": batch.generator_id, "name": gen["name"] if gen else None},
        "inputs": batch.inputs,
        "created_at": batch.created_at,
        "state": batch_state([q["state"] for q in requests], manager.connected),
        "requests": requests,
        # More seeds, a starting image: the one it is of, while there is one to
        # show.
        "original": original,
        "downloads": await manager.downloads.views(batch.inputs),
    }


async def _original(conn, inputs: Any) -> dict[str, Any] | None:
    """The image a More seeds batch is of, or a batch starts from, as an
    output of it would be; None for other batches, and when it is gone or
    hidden by the sensitivity filter."""
    inputs = inputs or {}
    of = next(
        (of for k in ("seeds", "start") if (of := (inputs.get(k) or {}).get("of"))),
        None,
    )
    return await _shown(conn, of) if of else None


async def start_of_image(conn, batch: dict[str, Any] | None) -> dict[str, Any] | None:
    """The image the batch of a Moiré output (:func:`batch_of_image`) drew
    over, and its denoise; None as for :func:`_original`."""
    start = ((batch or {}).get("inputs") or {}).get("start") or {}
    shown = await _shown(conn, start["of"]) if start.get("of") else None
    if shown is None:
        return None
    return {
        "denoise": start.get("denoise"),
        **{k: shown[k] for k in ("image_id", "width", "height", "thumb_url")},
    }


async def _shown(conn, of: str) -> dict[str, Any] | None:
    """Library image ``of`` as an output; None when it is gone or hidden."""
    row = (
        await conn.execute(
            sa.select(
                _i.c._id, _i.c.quarantined, _i.c.score, _i.c.width, _i.c.height
            ).where(_i.c._id == of, image_visibility.within_filter())
        )
    ).first()
    if row is None:
        return None
    return {
        "idx": 0,
        "image_id": row._id,
        "filename": None,
        "in_library": True,
        "arriving": False,
        "quarantined": bool(row.quarantined),
        "hidden": False,
        "score": row.score,
        "width": row.width,
        "height": row.height,
        "thumb_url": (await thumb_version.urls([row._id])).get(row._id),
    }


def made_privately(inputs: dict[str, Any]) -> bool:
    """Whether a batch says it came of a private turn. Pure."""
    return inputs.get("private") is True


async def private_image(conn, image_id: str) -> bool:
    """Whether a private batch made this image: its batch's word, or the
    image's own mark once no batch lists it. A file much newer than the mark
    is another image at the same path."""
    batch = await batch_of_image(conn, image_id)
    if batch is not None:
        return made_privately(batch["inputs"])
    return await is_marked(conn, t.private_images, image_id)


async def batch_of_image(conn, image_id: str) -> dict[str, Any] | None:
    """The batch and request a Moiré output came from, else None."""
    row = (
        await conn.execute(
            image_batch(
                image_id,
                _b.c._id,
                _b.c.name,
                _b.c.auto_name,
                _b.c.generator_id,
                _b.c.inputs,
                _b.c.created_at,
                _r.c.seed,
                _r.c.images,
                _o.c.idx,
            )
        )
    ).first()
    if row is None or not isinstance(row.inputs, dict):
        return None
    return {
        "id": row._id,
        "name": row.name,
        "auto_name": bool(row.auto_name),
        "generator_id": row.generator_id,
        "inputs": row.inputs,
        "created_at": row.created_at,
        "seed": row.seed,
        "images": row.images,
        "index": row.idx,
    }


async def list_batches(
    manager: GenerationManager,
    *,
    limit: int = 50,
    before: int | None = None,
    start_of: str | None = None,
) -> list[dict[str, Any]]:
    """The newest batches; ``start_of``: only those that start from that image."""
    q = sa.select(_b).order_by(_b.c._id.desc()).limit(limit)
    # Test runs are the gate's business, not history.
    q = q.where(NOT_TEST)
    if before is not None:
        q = q.where(_b.c._id < before)
    if start_of is not None:
        q = q.where(_b.c.inputs[("start", "of")].as_string() == start_of)
    async with async_conn() as conn:
        batches = (await conn.execute(q)).fetchall()
        ids = [b._id for b in batches]
        reqs = (
            (
                await conn.execute(
                    sa.select(
                        _r.c._id,
                        _r.c.batch_id,
                        _r.c.state,
                        _r.c.images,
                        _r.c.finished_at,
                    ).where(_r.c.batch_id.in_(ids), _VISIBLE)
                )
            ).fetchall()
            if ids
            else []
        )
        outputs = await _outputs(conn, reqs)
    by_batch: dict[int, list[Any]] = {}
    for q in reqs:
        by_batch.setdefault(q.batch_id, []).append(q)
    names: dict[str, str | None] = {}
    out = []
    for b in batches:
        if b.generator_id not in names:
            g = await load_generator(b.generator_id)
            names[b.generator_id] = g["name"] if g else None
        rs = by_batch.get(b._id, [])
        outs = [o for q in rs for o in outputs.get(q._id, [])]
        out.append(
            {
                "_id": b._id,
                "name": b.name,
                "generator": names[b.generator_id],
                "created_at": b.created_at,
                "width": b.inputs.get("width"),
                "height": b.inputs.get("height"),
                # The image it started from, if it did.
                "start_of": (b.inputs.get("start") or {}).get("of"),
                "state": batch_state([q.state for q in rs], manager.connected),
                "requests": len(rs),
                "failed": sum(1 for q in rs if q.state in FAILED),
                "images": len(outs),
                "kept": sum(
                    1 for o in outs if o["in_library"] and not o["quarantined"]
                ),
                "arriving": sum(1 for o in outs if o["arriving"]),
                # Kept, but past the sensitivity filter: no picture to show,
                # which must not read as rejected.
                "hidden": sum(1 for o in outs if o["hidden"] and not o["quarantined"]),
                # Shown pictures only: an output the filter hides has none.
                "thumbs": [o["thumb_url"] for o in outs if o["thumb_url"]][:12],
            }
        )
    return out


async def rename(batch_id: int, name: str) -> bool:
    name = name.strip()
    if not name:
        return False
    async with async_tx() as conn:
        res = await conn.execute(
            sa.update(_b).where(_b.c._id == batch_id).values(name=name, auto_name=False)
        )
    return bool(res.rowcount)


# -- Generator test gate ----------------------------------------------------------


def checkpoint_default(gen: dict[str, Any]) -> str | None:
    """The checkpoint slot's own value in the Generator's graph."""
    value = slot_value(gen["graph"], gen["slots"].get("checkpoint"))
    return value if isinstance(value, str) else None


def arrived_outputs(batch_id: Any) -> sa.Select:
    """The test batch's outputs whose image is in the library, first request
    first. The one definition of "arrived": :func:`test_status` reports the
    first as ``image_id`` and ``generator_test`` settles on any existing."""
    return (
        sa.select(_o.c.image_id)
        .select_from(
            _o.join(_r, _r.c._id == _o.c.request_id).join(_i, _i.c._id == _o.c.image_id)
        )
        .where(_r.c.batch_id == batch_id, _VISIBLE)
        .order_by(_r.c.idx, _o.c.idx)
    )


async def test_status(
    batch_id: int, manager: GenerationManager
) -> dict[str, Any] | None:
    """A Generator test batch's state: its first request and its outputs,
    without the batch view's timings and queue estimate. None when the
    batch is gone."""
    if not await batch_exists(batch_id):
        return None
    async with async_conn() as conn:
        reqs = (
            await conn.execute(
                sa.select(_r.c._id, _r.c.state, _r.c.error, _r.c.prompt_id)
                .where(_r.c.batch_id == batch_id, _VISIBLE)
                .order_by(_r.c.idx)
            )
        ).fetchall()
        outputs = (
            await conn.execute(
                sa.select(sa.func.count()).where(
                    _o.c.request_id.in_([q._id for q in reqs])
                )
            )
        ).scalar()
        image_id = (await conn.execute(arrived_outputs(batch_id).limit(1))).scalar()
    req = reqs[0] if reqs else None
    return {
        "batch_id": batch_id,
        "state": req.state if req else "done",
        "error": req.error if req else None,
        "progress": manager.progress.get(req.prompt_id)
        if req and req.prompt_id
        else None,
        "outputs": outputs,
        "image_id": image_id,
    }


async def bases_of(gen: dict[str, Any]) -> list[str]:
    """The base models a Generator runs: the user's word, else what its
    checkpoint says; empty: any."""
    if gen.get("bases") is not None:
        return gen["bases"]
    # Moiré's own graph runs whatever loads as one checkpoint file.
    if gen["kind"] != "custom":
        return []
    return model_profiles.workflow_bases(
        checkpoint_default(gen)
        or fixed_values(gen["graph"], gen["slots"])["checkpoint"],
        (await model_profiles.bases())[0],
    )


async def generator_view(
    manager: GenerationManager, generator_id: str
) -> dict[str, Any] | None:
    """The Generator plus its test status. Read only: ``ready`` flips in
    :func:`generator_test.settle_tests`."""
    gen = await load_generator(generator_id)
    if gen is None:
        return None
    test = None
    if gen.get("test") and gen["test"].get("batch_id"):
        test = await test_status(int(gen["test"]["batch_id"]), manager)
    source = gen.get("source") or {}
    fixed = fixed_values(gen["graph"], gen["slots"])
    default = checkpoint_default(gen)
    return {
        "_id": gen["_id"],
        "name": gen["name"],
        "kind": gen["kind"],
        # A test image the manager hasn't settled yet already counts.
        "ready": bool(gen["ready"]) or bool(test and test["image_id"]),
        "slots": gen["slots"],
        # Whether it starts from an image: "needs" one, "can", or null.
        "starts": redraw.starts(gen["graph"], gen["slots"]),
        # Where a custom one came from, and its default Base / negative.
        "source": generator_setup.public_source(source) or None,
        "defaults": source.get("defaults"),
        # What each exposed sampling setting is when left alone.
        "sampling": sampling_defaults(
            gen["graph"], with_clip_skip(gen["graph"], gen["slots"])
        ),
        # What the workflow sets itself where there's no slot (shown read-only).
        "fixed": fixed,
        # What a remix into it, and its test run, start on.
        "checkpoint_default": default,
        # The base models it runs (the user's word, else what its checkpoint
        # says); empty: any.
        "bases": await bases_of(gen),
        "bases_set": gen.get("bases") is not None,
        "test": test,
    }


async def active_summary(manager: GenerationManager) -> list[dict[str, Any]]:
    """The queue card: every batch with work left, oldest first. ``frames``
    is one entry per image asked for, in request order: ``done`` (with its
    thumbnail once in the library), ``failed``, ``cancelled``, ``making`` or
    ``waiting``.
    A request whose batch_size is unknown counts as one image."""
    async with async_conn() as conn:
        batches = (
            await conn.execute(
                sa.select(_b.c._id, _b.c.name, _b.c.inputs)
                .where(_b.c.state == "active")
                .order_by(_b.c._id)
            )
        ).fetchall()
        ids = [b._id for b in batches]
        reqs = (
            (
                await conn.execute(
                    sa.select(
                        _r.c._id,
                        _r.c.batch_id,
                        _r.c.state,
                        _r.c.images,
                        _r.c.prompt_id,
                        _r.c.finished_at,
                    )
                    .where(_r.c.batch_id.in_(ids), _VISIBLE)
                    .order_by(_r.c._id)
                )
            ).fetchall()
            if ids
            else []
        )
        outputs = await _outputs(conn, [q for q in reqs if q.state not in UNFINISHED])
    by_batch: dict[int, list[Any]] = {}
    for q in reqs:
        by_batch.setdefault(q.batch_id, []).append(q)
    downloading = await manager.downloads.current()
    out = []
    for b in batches:
        rs = by_batch.get(b._id, [])
        current = next((q for q in rs if q.state == "running"), None)
        out.append(
            {
                "_id": b._id,
                "name": b.name,
                "test": bool(b.inputs.get("test")),
                "state": batch_state([q.state for q in rs], manager.connected),
                "requests": len(rs),
                "finished": sum(1 for q in rs if q.state not in UNFINISHED),
                "failed": sum(1 for q in rs if q.state in FAILED),
                # ComfyUI is making one of its images now.
                "running": current is not None,
                "progress": manager.progress.get(current.prompt_id)
                if current is not None and current.prompt_id
                else None,
                "width": b.inputs.get("width"),
                "height": b.inputs.get("height"),
                # The model ComfyUI downloads for it now.
                "download": downloading
                if downloading
                and downloading["_id"] in (b.inputs.get("downloads") or [])
                else None,
                "frames": [f for q in rs for f in _frames(q, outputs.get(q._id, []))],
            }
        )
    return out


def _frames(q: Any, outs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """A request's images for the queue: one per image asked (or made, if
    more), each with its state and, once in the library, its thumbnail."""
    n = max(q.images or 1, len(outs))
    if q.state in FAILED:
        return [{"state": "failed", "thumb": None}] * n
    if q.state == "cancelled":
        # What it made before the cancel stays done.
        made = [{"state": "done", "thumb": o["thumb_url"]} for o in outs]
        return made + [{"state": "cancelled", "thumb": None}] * (n - len(made))
    if q.state == "running":
        return [{"state": "making", "thumb": None}] * n
    if q.state in UNFINISHED:
        return [{"state": "waiting", "thumb": None}] * n
    thumbs = [o["thumb_url"] for o in outs]
    return [
        {"state": "done", "thumb": thumbs[i] if i < len(thumbs) else None}
        for i in range(n)
    ]
