"""Renaming a model's file, with a ComfyUI workflow of the user's (its API
format; ``app_settings`` row "model_rename"): their name for a model is then
its file's too. Without one, that name is only shown.

One ``model_file_renames`` row a rename. The manager's loop sends it between
two images, so nothing of ours is in ComfyUI while a file changes its name,
and everything Moiré keeps under the old one follows before the next is sent
(:func:`model_renames.moved`).
"""

from __future__ import annotations

import logging
import re
import time
from typing import TYPE_CHECKING, Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn, async_tx
from .. import activity, app_settings
from ..civitai import workflow as wf
from ..metadata.model_names import key_of, model_stem, saved_version, with_stem
from ..tags import sensitivity_filter
from . import downloads, model_renames
from .comfy_history import history_result
from .errors import Rejected
from .model_renames import RenameError
from .states import IN_COMFY, UNFINISHED

if TYPE_CHECKING:
    from .jobs import GenerationManager

log = logging.getLogger("moire.generate")

ROW = KIND = "model_rename"
#: What a workflow has to say: which file, and its new name.
TELLS = ("old_name", "new_name")
_R, _M = t.model_file_renames, t.comfy_models


async def workflow() -> dict[str, Any] | None:
    """The user's, ``{name, graph}``."""
    return (await app_settings.read(ROW) or {}).get("workflow")


async def set_workflow(graph: dict[str, Any] | None, name: str | None) -> None:
    """None: names are only shown again. Raises WorkflowError."""
    own = None
    if graph is not None:
        wf.check_shape(graph)
        if missing := [k for k in TELLS if not wf.asks(graph, k)]:
            raise wf.WorkflowError(f"Nothing in it says {{{missing[0]}}}")
        own = {"graph": graph, "name": (name or "").strip() or "Yours"}
    await app_settings.write(ROW, {"workflow": own})


def new_name(name: str, label: str) -> str:
    """The file ``name`` under the user's name for it: in its folder, with its
    extension, and still told by its CivitAI version. Pure."""
    slug = downloads.slug(label)
    if not slug:
        raise RenameError("That leaves no name for its file")
    version = saved_version(name)
    return with_stem(name, f"civitai_{version}_{slug}" if version else slug)


async def _files(kind: str) -> list[Any]:
    """What ComfyUI lists of a kind, and the folder each is in."""
    kinds = ("checkpoint", "diffusion_model") if kind == "checkpoint" else (kind,)
    async with async_conn() as conn:
        rows = await conn.execute(
            sa.select(_M.c.kind, _M.c.name).where(_M.c.kind.in_(kinds))
        )
        return list(rows.fetchall())


async def _rows(*where: Any) -> list[Any]:
    async with async_conn() as conn:
        rows = await conn.execute(sa.select(_R).where(*where).order_by(_R.c._id))
        return list(rows.fetchall())


async def _set(row_id: int, **values: Any) -> None:
    async with async_tx() as conn:
        await conn.execute(sa.update(_R).where(_R.c._id == row_id).values(**values))


async def view() -> list[dict[str, Any]]:
    """The renames under way, and those that failed."""
    return [
        {
            "kind": r.kind,
            "key": key_of(r.kind, r.name),
            "state": r.state,
            "error": r.error,
        }
        for r in await _rows(_R.c.state != "done")
    ]


async def ask(kind: str, name: str, label: str | None) -> bool:
    """The user's name for a model, and its file's from its turn on when there
    is a workflow for that. Whether the file is to be renamed. Raises
    RenameError, with nothing changed."""
    label = " ".join((label or "").split())
    key = key_of(kind, name)
    mine = [
        r
        for r in await _rows(_R.c.kind == kind, _R.c.state != "done")
        if key_of(kind, r.name) == key
    ]
    if any(r.state in IN_COMFY for r in mine):
        raise RenameError("Its file is being renamed now")
    files = await _files(kind) if label and await workflow() else []
    file = next((f for f in files if f.name == name), None) or next(
        (f for f in files if key_of(kind, f.name) == key), None
    )
    to = new_name(file.name, label) if file else None
    if file and to and to != file.name:
        if not sensitivity_filter.text_allowed(f"{label} {model_stem(to)}"):
            raise RenameError("The sensitivity filter hides that name: choose another")
        taken = {key_of(kind, f.name) for f in files if f is not file}
        taken |= {
            key_of(kind, r.new_name)
            for r in await _rows(_R.c.kind == kind, _R.c.state.in_(UNFINISHED))
            if key_of(kind, r.name) != key
        }
        # Two of one name can't be told apart.
        if key_of(kind, to).lower() in {k.lower() for k in taken}:
            raise RenameError("Another model's file has that name")
    else:
        to = None
    await model_renames.set_label(kind, name, label)
    async with async_tx() as conn:
        await conn.execute(sa.delete(_R).where(_R.c._id.in_([r._id for r in mine])))
        if file and to:
            await conn.execute(
                sa.insert(_R).values(
                    kind=kind,
                    folder=wf.FOLDERS[file.kind],
                    name=file.name,
                    new_name=to,
                    state="pending",
                    created_at=time.time(),
                )
            )
    return bool(to)


class FileRenames:
    """The manager's side: one at a time, like a batch's downloads."""

    def __init__(self, manager: GenerationManager) -> None:
        self.manager = manager

    async def ask(self, kind: str, name: str, label: str | None) -> None:
        """:func:`ask`, while the loop sends nothing: one asked for again
        would otherwise be sent and forgotten in the same moment."""
        async with self.manager.tick_lock:
            wanted = await ask(kind, name, label)
        if wanted:
            self.manager.wake()

    async def unfinished(self) -> bool:
        return bool(await _rows(_R.c.state.in_(UNFINISHED)))

    async def busy(self) -> bool:
        return bool(await _rows(_R.c.state.in_(IN_COMFY)))

    async def send_next(self) -> bool:
        """Sends the next one. Raises ComfyUnreachable / ComfyError."""
        client = self.manager.client
        assert client is not None
        for r in await _rows(_R.c.state == "pending"):
            own = await workflow()
            if own is None:
                await self._end(r, "failed", "There is no rename workflow any more")
                continue
            fills = {
                "folder": r.folder,
                "old_name": r.name,
                # A plain name: the file stays in the folder it is in.
                "new_name": re.split(r"[\\/]", r.new_name)[-1],
            }
            try:
                pid = await client.queue_prompt(wf.filled(own["graph"], fills))
            except Rejected as e:
                await self._end(r, "failed", e.said())
                continue
            await _set(r._id, state="queued", prompt_id=pid)
            return True
        return False

    async def sync(self, running: set[str], pending: set[str]) -> set[str]:
        """Follows the one in ComfyUI. Returns its prompt."""
        m = self.manager
        assert m.client is not None
        rows = await _rows(_R.c.state.in_(IN_COMFY))
        moved = False
        for r in rows:
            if r.prompt_id in running or r.prompt_id in pending:
                continue
            entry = await m.client.history(r.prompt_id)
            state, error = history_result(entry) if entry else ("failed", None)
            if state != "done":
                lost = "It was cancelled" if state == "cancelled" else "ComfyUI lost it"
                await self._end(r, "failed", (error or {}).get("message") or lost)
                continue
            # Again after a crash here: the same.
            await model_renames.moved(r.kind, r.name, r.new_name)
            await self._end(r, "done", None)
            moved = True
        if moved:
            await m.check(refresh_models=True)
        return {r.prompt_id for r in rows}

    async def _end(self, row: Any, state: str, why: str | None) -> None:
        why = why.strip().splitlines()[0][:300] if why and why.strip() else None
        if state == "failed":
            log.info("A model's file wasn't renamed: %s", why)
        await _set(row._id, state=state, error=why, finished_at=time.time())
        activity.note_ended(KIND)
