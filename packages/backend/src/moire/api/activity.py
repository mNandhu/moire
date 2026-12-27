"""What Moiré is doing in the background, in one list for the UI's activity
indicator: scans, model downloads and loads, AI tagging, face finding,
re-reading prompts, deleting libraries and generating.

Each item is ``{key, kind, library_id?, done?, total?, unit?, phase?}``; the
frontend words them (``features/activity/lib/backgroundTasks.ts``). ``ended`` counts, per kind,
the work that has ended since the server started, so the UI can refresh after
work that came and went between two polls. ``run`` is the experiment or
calibration that hasn't ended, also while it waits for the user.
"""

from __future__ import annotations

import logging
from typing import Any

import sqlalchemy as sa
from fastapi import APIRouter

from ..database import schema as t
from ..database.db import async_conn
from ..services import activity
from ..services.ai import face_worker, likeness_model, outline_model
from ..services.generate import downloads, file_renames, estimate as generation_estimate
from ..services.ai.jobs import get_ai_job_manager
from ..services.ai.settings import get_ai_settings
from ..services.ai.tagger import model_status_view, resolved_model_target
from ..services.ai.tagger_download import activity_item
from ..services.generate.jobs import get_generation_manager
from ..services.generate.runs import store as run_store

router = APIRouter()
logger = logging.getLogger("moire.activity")


@router.get("")
async def background_activity():
    items: list[dict[str, Any]] = []

    async with async_conn() as conn:
        scans = (
            await conn.execute(
                sa.select(
                    t.libraries.c._id, t.libraries.c.scan_done, t.libraries.c.scan_total
                ).where(t.libraries.c.scanning.is_(True))
            )
        ).fetchall()
    for r in scans:
        items.append(
            {
                "key": f"scan:{r._id}",
                "kind": "scan",
                "library_id": r._id,
                "done": r.scan_done or 0,
                # 0 until the walk has counted the files (or while queued).
                "total": r.scan_total or None,
            }
        )

    items.extend(activity.snapshot())

    settings = await get_ai_settings()
    model = model_status_view(settings)
    download = activity_item(
        "model-download", "model_download", model["model_download"]
    )
    if download:
        items.append(download)
    elif (model.get("model_load") or {}).get("status") == "loading":
        items.append({"key": "model-load", "kind": "model_load"})

    items.extend(job.activity_item() for job in get_ai_job_manager().active_jobs())
    cache_dir = resolved_model_target(settings)[1]
    items.extend(face_worker.activity_items(cache_dir))
    items.extend(outline_model.model.activity_items(cache_dir))
    items.extend(likeness_model.model.activity_items(cache_dir))

    manager = get_generation_manager()
    gen = manager.status()
    queued = gen["queue_remaining"]
    if download := await manager.downloads.current():
        queued -= 1
        items.append(
            {
                "key": f"civitai:{download['_id']}",
                "kind": downloads.KIND,
                "name": await downloads.title(download["kind"], download["name"]),
                "done": download["done"] or 0,
                "total": download["total"],
                "unit": "bytes",
            }
        )
    if await manager.renames.busy():
        queued -= 1
        items.append({"key": "model-rename", "kind": file_renames.KIND})
    if queued > 0:
        try:
            eta = (
                await generation_estimate.queue_plan(manager.started, manager.current)
            )["total"]
        except Exception:
            # The estimate is extra; the activity list still answers.
            logger.exception("Couldn't estimate the generation queue")
            eta = None
        items.append(
            {
                "key": "generate",
                "kind": "generate",
                "total": queued,
                # Seconds left on our queue, from past runs; absent when
                # some of it can't be told.
                **({"eta_s": eta} if eta else {}),
            }
        )

    run = await run_store.active()
    return {
        "items": items,
        "ended": activity.ended(),
        "events": activity.events(),
        "run": {
            "id": run.id,
            "kind": run.kind,
            "state": run.state,
            "thread": run.thread,
        }
        if run
        else None,
    }
