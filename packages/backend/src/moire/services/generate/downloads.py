"""The models a batch needs that ComfyUI doesn't have: picked on CivitAI,
confirmed by the user when they queue it, and downloaded by ComfyUI itself
(:mod:`..civitai.workflow`) when the batch's turn comes, before its images.

One ``model_downloads`` row a file, shared by the batches that need it
(``inputs.downloads`` lists theirs). The manager's loop drives it: nothing
else of ours is in ComfyUI while a download is, and a batch waits for all of
its own. One that fails fails its batches' requests; retrying them asks again.
A model can also be asked for on its own (:meth:`Downloads.ask`): it goes next,
between two images.
"""

from __future__ import annotations

import json
import logging
import re
import time
from typing import TYPE_CHECKING, Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn, async_tx
from .. import activity
from ..civitai import client as civitai, links, settings as civitai_settings, shape
from ..civitai import workflow as wf
from ..metadata.model_names import key_of, model_stem, saved_version
from ..tags import sensitivity_filter
from . import model_renames
from .comfy_client import ComfyError, ComfyUnreachable
from .comfy_history import history_result
from .errors import Invalid, Rejected, Unavailable
from .states import IN_COMFY, UNFINISHED

if TYPE_CHECKING:
    from .jobs import GenerationManager

log = logging.getLogger("moire.generate")

_D, _b, _r = t.model_downloads, t.generation_batches, t.generation_requests
KIND = "civitai_download"
MAX_FILES = 40
#: How long one that is done stays listed, for its page to say so.
_DONE_S = 600
#: A progress count this large is of bytes, not of steps.
_BYTES = 10_000


def slug(label: str) -> str:
    """The user's name for a model as one its file can have. Pure."""
    return re.sub(r"[^\w.-]+", "_", label).strip("._-")[:100].rstrip("._-")


def file_name(expected: str, version_id: int, label: str) -> str:
    """The file a model lands as under the user's name for it: still told by
    its version id, as CivitAI's node pack finds what it has. Pure."""
    ext = re.search(r"\.[A-Za-z0-9]{2,12}$", expected)
    if not (stem := slug(label)):
        raise Invalid("Give the model a name")
    return f"civitai_{version_id}_{stem}{ext[0] if ext else '.safetensors'}"


def _own_name(v: dict[str, Any]) -> str:
    """CivitAI's name for a version, as the pages show it."""
    return f"{(v.get('model') or {}).get('name') or ''} {v.get('name') or ''}".strip()


async def _label(kind: str, name: str) -> str | None:
    """The user's own name for a model."""
    n = t.model_labels.c
    async with async_conn() as conn:
        found = sa.select(n.label).where(n.kind == kind, n.key == key_of(kind, name))
        return await conn.scalar(found)


async def title(kind: str, name: str) -> str | None:
    """A model's name as the pages show it; None for one the sensitivity
    filter hides."""
    key, k = key_of(kind, name), t.civitai_links.c
    label = await _label(kind, name)
    async with async_conn() as conn:
        link = (
            await conn.execute(
                sa.select(k.model_name, k.version_name).where(
                    k.kind == kind, k.key == key
                )
            )
        ).first()
    said = label or (f"{link[0] or ''} {link[1] or ''}".strip() if link else "")
    said = said or model_stem(name)
    return said if sensitivity_filter.text_allowed(said) else None


async def _installed() -> dict[tuple[str, str], str]:
    """(kind, key) -> the file, of what ComfyUI lists."""
    m = t.comfy_models.c
    async with async_conn() as conn:
        rows = await conn.execute(sa.select(m.kind, m.name))
        out: dict[tuple[str, str], str] = {}
        for kind, name in rows:
            kind = "checkpoint" if kind == "diffusion_model" else kind
            if kind in links.KINDS:
                out.setdefault((kind, key_of(kind, name)), name)
        return out


def _message(error: dict[str, Any] | None) -> str:
    text = str((error or {}).get("message") or "").strip()
    return text.splitlines()[0][:300] if text else "ComfyUI didn't say why"


class Downloads:
    def __init__(self, manager: GenerationManager) -> None:
        self.manager = manager

    # -- before queueing -------------------------------------------------------

    async def missing_nodes(self, graph: dict[str, Any]) -> list[str]:
        """The workflow's nodes ComfyUI doesn't have. None when it won't say."""
        classes = wf.classes(graph)
        info = await self.manager.node_info()
        if info and not classes <= set(info):
            # Installed since, perhaps.
            info = await self.manager.node_info(fresh=True)
        return sorted(classes - set(info)) if info else []

    async def plan(self, files: list[dict[str, str]]) -> dict[str, Any]:
        """What queueing a batch with these files (``{kind, name}``) would
        download, for the user to agree to."""
        if not await civitai_settings.enabled():
            raise Invalid("CivitAI is turned off")
        graph, own = await civitai_settings.workflow()
        items = []
        have, coming = await _installed(), await self._unfinished()
        for f in files[:MAX_FILES]:
            vid = saved_version(f["name"])
            if vid is None or (f["kind"], key_of(f["kind"], f["name"])) in have:
                continue
            v = await self._version(vid)
            said = shape.version(v, 0, {})
            name = await _label(f["kind"], f["name"]) or _own_name(v)
            pictures = shape.pictures(
                v.get("images"), shape.mask_for(sensitivity_filter.max_level())
            )
            items.append(
                {
                    "kind": f["kind"],
                    "name": f["name"],
                    "size": said["size"],
                    "thumb": pictures[0]["thumb"] if pictures else None,
                    # The user has to name one whose own name can't show.
                    "save_as": name if sensitivity_filter.text_allowed(name) else "",
                    # Another batch asked for it already.
                    "coming": vid in coming,
                }
            )
        missing = await self.missing_nodes(graph) if items else []
        return {
            "items": items,
            "missing_nodes": missing,
            "pack": wf.PACK_URL if missing and not own else None,
        }

    async def _version(self, vid: int) -> dict[str, Any]:
        try:
            v = await civitai.get(f"/model-versions/{vid}")
        except civitai.CivitaiError as e:
            if e.status == 404:
                raise Invalid("CivitAI no longer has one of its models") from e
            raise Unavailable(str(e)) from e
        if not shape.kind_of((v.get("model") or {}).get("type")):
            raise Invalid("CivitAI has that as another kind of file")
        return v

    async def prepare(
        self, body: dict[str, Any], asked: list[dict[str, Any]]
    ) -> tuple[dict[str, Any], list[int]]:
        """The body by the names its files will have, and the downloads it
        waits for. ``asked``: what the user agreed to, ``{kind, name,
        save_as}``. Raises Invalid / Unavailable."""
        if not asked:
            return body, []
        if not await civitai_settings.enabled():
            raise Invalid("CivitAI is turned off")
        graph, own = await civitai_settings.workflow()
        if missing := await self.missing_nodes(graph):
            raise Invalid(
                f"ComfyUI doesn't have {', '.join(missing)}, which the download workflow uses"
                if own
                else "ComfyUI doesn't have CivitAI's node pack"
            )
        have, coming = await _installed(), await self._unfinished()
        todo = []
        # All of them checked before anything is kept.
        for a in asked[:MAX_FILES]:
            kind, name = a["kind"], a["name"]
            vid = saved_version(name)
            if vid is None or (kind, key_of(kind, name)) in have:
                continue
            if row := coming.get(vid):
                todo.append((kind, name, row.name, None, None, row._id))
                continue
            v = await self._version(vid)
            # Not named this time: it keeps the name it has.
            given = " ".join((a.get("save_as") or "").split())
            if given and not sensitivity_filter.text_allowed(given):
                raise Invalid("The sensitivity filter hides that name: choose another")
            if len(given) > model_renames.MAX_LABEL:
                raise Invalid(
                    f"A name can have {model_renames.MAX_LABEL} characters at most"
                )
            expected = shape.save_name(v)
            if not expected:
                raise Invalid("CivitAI has no file for one of its models")
            file = expected
            if wf.names_files(graph):
                file = file_name(expected, vid, given) if given else name
            # The user's own; "" for CivitAI's, None to leave it.
            label = None if not given else "" if given == _own_name(v) else given
            todo.append((kind, name, file, v, label, None))
        ids: list[int] = []
        for kind, name, file, v, label, row_id in todo:
            if name != file:
                if key_of(kind, name) != key_of(kind, file):
                    await model_renames.moved(kind, name, file)
                body = model_renames.renamer(kind, name, file)(body)
            if v is not None:
                await links.know(kind, file, v)
                if label is not None:
                    await model_renames.set_label(kind, file, label)
                row_id = await self._insert(kind, file, v)
            if row_id not in ids:
                ids.append(row_id)
        return body, ids

    async def _insert(self, kind: str, file: str, v: dict[str, Any]) -> int:
        async with async_tx() as conn:
            res = await conn.execute(
                sa.insert(_D).values(
                    kind=kind,
                    version_id=v["id"],
                    name=file,
                    fills=wf.values(v, kind, file),
                    size=shape.version(v, 0, {})["size"],
                    state="pending",
                    created_at=time.time(),
                )
            )
            return int(res.inserted_primary_key[0])  # type: ignore[index]

    async def wanted_again(self, inputs: dict[str, Any]) -> list[dict[str, Any]]:
        """What queueing a batch again has to download again: the user agreed
        to it then, and it still isn't there."""
        have = await _installed()
        return [
            {"kind": r.kind, "name": r.name}
            for r in await self._rows(inputs.get("downloads") or [])
            if (r.kind, key_of(r.kind, r.name)) not in have
        ]

    # -- the loop --------------------------------------------------------------

    async def _rows(self, ids: list[int]) -> list[Any]:
        if not ids:
            return []
        async with async_conn() as conn:
            rows = await conn.execute(
                sa.select(_D).where(_D.c._id.in_(ids)).order_by(_D.c._id)
            )
            return list(rows.fetchall())

    async def _unfinished(self) -> dict[int, Any]:
        """Version id -> its download that hasn't ended."""
        async with async_conn() as conn:
            rows = await conn.execute(sa.select(_D).where(_D.c.state.in_(UNFINISHED)))
            return {r.version_id: r for r in rows}

    async def _of_batch(self, batch_id: int) -> list[Any]:
        async with async_conn() as conn:
            inputs = (
                await conn.execute(sa.select(_b.c.inputs).where(_b.c._id == batch_id))
            ).scalar()
        return await self._rows((inputs or {}).get("downloads") or [])

    async def _waiting(self) -> dict[int, list[int]]:
        """Batch -> its downloads, of the batches with requests to finish."""
        listed = sa.func.json_extract(_b.c.inputs, "$.downloads")
        async with async_conn() as conn:
            rows = await conn.execute(
                sa.select(_b.c._id, listed).where(
                    _b.c.state == "active",
                    listed.is_not(None),
                    sa.exists().where(
                        _r.c.batch_id == _b.c._id, _r.c.state.in_(UNFINISHED)
                    ),
                )
            )
            return {i: json.loads(ids) for i, ids in rows}

    async def _set(self, row_id: int, **values: Any) -> None:
        async with async_tx() as conn:
            await conn.execute(sa.update(_D).where(_D.c._id == row_id).values(**values))

    async def unfinished(self) -> bool:
        """Whether one is in ComfyUI, or asked for on its own and to be sent."""
        async with async_conn() as conn:
            row = await conn.execute(
                sa.select(_D.c._id)
                .where(
                    sa.or_(
                        _D.c.state.in_(IN_COMFY),
                        sa.and_(_D.c.alone, _D.c.state == "pending"),
                    )
                )
                .limit(1)
            )
            return row.first() is not None

    async def busy(self) -> bool:
        async with async_conn() as conn:
            row = await conn.execute(
                sa.select(_D.c._id).where(_D.c.state.in_(IN_COMFY)).limit(1)
            )
            return row.first() is not None

    async def send_for(self, batch_id: int) -> bool:
        """Sends the next model the batch waits for; False when it waits for
        none. Raises ComfyUnreachable / ComfyError."""
        return await self._send_first(await self._of_batch(batch_id))

    async def send_next(self) -> bool:
        """Sends the next one asked for on its own. Raises as
        :meth:`send_for`."""
        async with async_conn() as conn:
            rows = await conn.execute(
                sa.select(_D)
                .where(_D.c.alone, _D.c.state == "pending")
                .order_by(_D.c._id)
            )
            return await self._send_first(list(rows.fetchall()))

    async def _send_first(self, rows: list[Any]) -> bool:
        if not any(r.state != "done" for r in rows):
            return False
        have = await _installed()
        for r in rows:
            if r.state == "done":
                continue
            if r.state in IN_COMFY:
                return True
            if (r.kind, key_of(r.kind, r.name)) in have:
                await self._set(r._id, state="done", finished_at=time.time())
                continue
            if r.state != "pending":
                await self._fail(r, r.error)
                return True
            await self._send(r)
            return True
        return False

    async def _send(self, row: Any) -> None:
        m = self.manager
        assert m.client is not None
        if not await civitai_settings.enabled():
            # Since it was agreed to.
            await self._fail(row, {"message": "CivitAI is turned off"})
            return
        graph, _ = await civitai_settings.workflow()
        fills = row.fills
        if wf.asks(graph, "link"):
            try:
                link = await civitai.file_link(
                    row.version_id, await civitai_settings.api_key()
                )
            except civitai.CivitaiError as e:
                await self._fail(row, {"message": str(e)})
                return
            fills = {**fills, "link": link}
        try:
            pid = await m.client.queue_prompt(wf.filled(graph, fills))
        except Rejected as e:
            await self._fail(row, {"message": e.said()})
            return
        await self._set(row._id, state="queued", prompt_id=pid)

    async def sync(self, running: set[str], pending: set[str]) -> set[str]:
        """Follows the one in ComfyUI. Returns its prompt."""
        m = self.manager
        assert m.client is not None
        async with async_conn() as conn:
            rows = (
                await conn.execute(sa.select(_D).where(_D.c.state.in_(IN_COMFY)))
            ).fetchall()
        for r in rows:
            if r.prompt_id in running:
                m.started.setdefault(r.prompt_id, time.time())
                if r.state != "running":
                    await self._set(r._id, state="running")
                continue
            if r.prompt_id in pending:
                continue
            entry = await m.client.history(r.prompt_id)
            state, error = history_result(entry) if entry else ("failed", None)
            if state == "done":
                if not await self._arrived(r):
                    continue
            else:
                lost = {"message": "ComfyUI lost it"}
                stopped = {"message": "It was cancelled"}
                await self._fail(
                    r,
                    (error or lost) if state == "failed" else stopped,
                    state=state,
                )
            m.progress.pop(r.prompt_id, None)
            m.started.pop(r.prompt_id, None)
        return {r.prompt_id for r in rows}

    async def _arrived(self, row: Any) -> bool:
        """The file is there: found by its name, else by its version. False
        when ComfyUI can't be asked now: what it listed before says nothing."""
        m = self.manager
        if not await m.check(refresh_models=True) or not m.models_fresh:
            return False
        have = await _installed()
        found = have.get((row.kind, key_of(row.kind, row.name))) or next(
            (
                name
                for (kind, _), name in have.items()
                if kind == row.kind and saved_version(name) == row.version_id
            ),
            None,
        )
        if found is None:
            await self._fail(row, {"message": "ComfyUI doesn't list the file"})
            return True
        # Embeddings are listed without their extension: the same name.
        if found != row.name and (
            row.kind != "embedding" or model_stem(found) != model_stem(row.name)
        ):
            await model_renames.moved(row.kind, row.name, found)
            await self._set(row._id, name=found)
        await self._set(row._id, state="done", error=None, finished_at=time.time())
        activity.note_ended(KIND)
        return True

    async def _fail(
        self, row: Any, error: dict[str, Any] | None, state: str = "failed"
    ) -> None:
        """It and the requests waiting for it."""
        error = {
            "node": "",
            "class_type": None,
            "type": "download",
            "message": _message(error),
        }
        batches = [b for b, ids in (await self._waiting()).items() if row._id in ids]
        now = time.time()
        async with async_tx() as conn:
            await conn.execute(
                sa.update(_D)
                .where(_D.c._id == row._id)
                .values(state=state, error=error, finished_at=now)
            )
            if batches:
                await conn.execute(
                    sa.update(_r)
                    .where(_r.c.batch_id.in_(batches), _r.c.state == "pending")
                    .values(state="failed", error=error, finished_at=now)
                )
        if state == "failed":
            log.info("A model's download failed: %s", error["message"])
        activity.note_ended(KIND)
        await self.manager.close_finished_batches()

    # -- the user's changes ----------------------------------------------------

    async def ask(self, asked: dict[str, Any]) -> None:
        """Downloads a model on its own: ``{kind, name, save_as}``. Raises
        Invalid / Unavailable."""
        m = self.manager
        if not await m.check():
            raise Unavailable("Can't reach ComfyUI")
        async with m.tick_lock:
            _, ids = await self.prepare({}, [asked])
            needed = await self._needed()
            if any(
                r.state in IN_COMFY and not r.alone and r._id not in needed
                for r in await self._rows(ids)
            ):
                raise Invalid("It is still being cancelled")
            for row_id in ids:
                await self._set(row_id, alone=True)
        m.wake()

    async def cancel(self, row_id: int) -> None:
        """Stops one asked for on its own. Raises Invalid when a batch waits
        for it: that one is cancelled instead."""
        m = self.manager
        async with m.tick_lock:
            if row_id in await self._needed():
                raise Invalid("A batch waits for it")
            await self._set(row_id, alone=False)
            await self._stop(
                [r for r in await self._rows([row_id]) if r.state in UNFINISHED]
            )
        m.wake()

    async def _needed(self) -> set[int]:
        """Those a batch waits for."""
        return {i for ids in (await self._waiting()).values() for i in ids}

    async def release(self, batch_id: int) -> None:
        """Stops what only this batch, cancelled, was waiting for."""
        needed = await self._needed()
        await self._stop(
            [
                r
                for r in await self._of_batch(batch_id)
                if r.state in UNFINISHED and r._id not in needed and not r.alone
            ]
        )

    async def _stop(self, rows: list[Any]) -> None:
        m = self.manager
        sent = [r for r in rows if r.state in IN_COMFY]
        for r in rows:
            if r.state == "pending":
                await self._set(r._id, state="cancelled", finished_at=time.time())
        if not sent or m.client is None:
            return
        # How it ended comes from ComfyUI's history, but for one that never ran.
        try:
            await m.client.delete_queued([r.prompt_id for r in sent])
            running, _ = await m.client.queue()
            for r in sent:
                if r.prompt_id in running:
                    await m.client.interrupt(r.prompt_id)
                elif await m.client.history(r.prompt_id) is None:
                    await self._set(r._id, state="cancelled", finished_at=time.time())
        except (ComfyUnreachable, ComfyError) as e:
            m.down(str(e))

    async def again(self, batch_id: int) -> None:
        """A retried batch asks again for what failed."""
        ids = [
            r._id
            for r in await self._of_batch(batch_id)
            if r.state not in (*UNFINISHED, "done")
        ]
        if not ids:
            return
        async with async_tx() as conn:
            await conn.execute(
                sa.update(_D)
                .where(_D.c._id.in_(ids))
                .values(state="pending", prompt_id=None, error=None, finished_at=None)
            )

    # -- what the pages show ---------------------------------------------------

    def _view(self, r: Any) -> dict[str, Any]:
        p = self.manager.progress.get(r.prompt_id) if r.prompt_id else None
        known = p and (p.get("max") or 0) >= _BYTES
        return {
            "_id": r._id,
            "kind": r.kind,
            "name": r.name,
            "state": r.state,
            "size": r.size,
            # Bytes so far; None while ComfyUI doesn't say.
            "done": p["value"] if known else None,
            "total": p["max"] if known else None,
            "error": r.error,
        }

    async def listed(self) -> list[dict[str, Any]]:
        """Each version's last download: under way, just done, or failed when
        it was asked for on its own."""
        last = sa.select(sa.func.max(_D.c._id)).group_by(_D.c.version_id)
        async with async_conn() as conn:
            rows = await conn.execute(
                sa.select(_D)
                .where(
                    _D.c._id.in_(last),
                    sa.or_(
                        _D.c.state.in_(UNFINISHED),
                        sa.and_(
                            _D.c.state == "done",
                            _D.c.finished_at > time.time() - _DONE_S,
                        ),
                        sa.and_(_D.c.state == "failed", _D.c.alone),
                    ),
                )
                .order_by(_D.c._id.desc())
                .limit(MAX_FILES)
            )
            found = list(rows.fetchall())
        needed, have = await self._needed(), await _installed()
        return [
            {
                **self._view(r),
                "version_id": r.version_id,
                # It ends with the batch, not by itself.
                "for_batch": r._id in needed,
                # Nothing wants it any more, and ComfyUI hasn't stopped yet.
                "stopping": r.state in IN_COMFY and not r.alone and r._id not in needed,
            }
            for r in found
            # One removed since is there to download again.
            if r.state != "done" or (r.kind, key_of(r.kind, r.name)) in have
        ]

    async def views(self, inputs: dict[str, Any]) -> list[dict[str, Any]]:
        """A batch's downloads."""
        return [self._view(r) for r in await self._rows(inputs.get("downloads") or [])]

    async def current(self) -> dict[str, Any] | None:
        """The one in ComfyUI now."""
        async with async_conn() as conn:
            row = (
                await conn.execute(
                    sa.select(_D).where(_D.c.state.in_(IN_COMFY)).limit(1)
                )
            ).first()
        return self._view(row) if row else None
