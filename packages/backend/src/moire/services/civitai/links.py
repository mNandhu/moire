"""Which CivitAI version each installed model is.

Told by the file's name where CivitAI's own node pack saved it
(``civitai_<version id>_<name>``), else by the hash in its header, else by the
user. The answer is kept per file (``civitai_links``), as is that CivitAI
doesn't know one, so each is asked about once. A file keeps its name on disk:
the node pack goes by it to know what it already has.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from ...database import schema as t
from ...database.db import async_conn, async_tx
from ..metadata.model_names import key_of, saved_version
from . import client, settings, shape

log = logging.getLogger(__name__)

KINDS = ("checkpoint", "lora", "embedding")
_KIND_OF_ROW = {k: k for k in KINDS} | {"diffusion_model": "checkpoint"}
#: One CivitAI didn't know is asked about again after this long.
AGAIN_S = 14 * 24 * 3600
#: ... and when it couldn't be reached, not on every look at a page.
RETRY_S = 120.0

_L, _M, _F = t.civitai_links, t.comfy_models, t.model_files
_task: asyncio.Task | None = None
_failed_at = 0.0


class LinkError(ValueError):
    pass


def file_hash(meta: dict[str, Any] | None) -> str | None:
    """CivitAI's AutoV3 of a file, from what its header says: the start of the
    hash of its weights, which trainers and savers write there."""
    for k in ("sshs_model_hash", "modelspec.hash_sha256"):
        v = (meta or {}).get(k)
        if isinstance(v, str):
            v = v.lower().removeprefix("0x")
            if re.fullmatch(r"[0-9a-f]{64}", v):
                return v[:12]
    return None


async def _installed() -> list[dict[str, Any]]:
    async with async_conn() as conn:
        rows = await conn.execute(
            sa.select(_M.c.kind, _M.c.name, _F.c.meta)
            .select_from(
                _M.outerjoin(
                    _F, sa.and_(_F.c.kind == _M.c.kind, _F.c.name == _M.c.name)
                )
            )
            .where(_M.c.kind.in_(_KIND_OF_ROW))
            .order_by(_M.c.name)
        )
        return [
            {"kind": _KIND_OF_ROW[r.kind], "name": r.name, "meta": r.meta} for r in rows
        ]


async def _rows() -> dict[tuple[str, str], dict[str, Any]]:
    async with async_conn() as conn:
        rows = (await conn.execute(sa.select(_L))).mappings().all()
    return {(r["kind"], r["key"]): dict(r) for r in rows}


async def have() -> dict[int, str]:
    """CivitAI version id -> the installed file it is. None of them while
    CivitAI is off: the pages that ask are off with it."""
    rows = await _rows()
    out: dict[int, str] = {}
    for m in await _installed():
        row = rows.get((m["kind"], key_of(m["kind"], m["name"])))
        if row and row["version_id"]:
            out.setdefault(row["version_id"], m["name"])
        elif not row and (vid := saved_version(m["name"])):
            out.setdefault(vid, m["name"])
    return out


async def bases() -> dict[tuple[str, str], str]:
    """The base model CivitAI says each linked file is, by (kind, key)."""
    async with async_conn() as conn:
        rows = await conn.execute(
            sa.select(_L.c.kind, _L.c.key, _L.c.base).where(_L.c.base.is_not(None))
        )
        return {(r.kind, r.key): r.base for r in rows}


def _values(v: dict[str, Any], by: str) -> dict[str, Any]:
    m = v.get("model") or {}
    return {
        "version_id": v["id"],
        "model_id": v.get("modelId"),
        "model_name": m.get("name") or "",
        "version_name": v.get("name") or "",
        "base": shape.base_of(v.get("baseModel")),
        "by": by,
        "checked_at": time.time(),
    }


async def _write(kind: str, key: str, values: dict[str, Any]) -> None:
    async with async_tx() as conn:
        # Never over what the user said meanwhile.
        keep = sa.or_(_L.c.by != "user", sa.literal(values["by"] == "user"))
        await conn.execute(
            sqlite_insert(_L)
            .values(kind=kind, key=key, **values)
            .on_conflict_do_update(
                index_elements=["kind", "key"], set_=values, where=keep
            )
        )


_UNKNOWN = {
    "version_id": None,
    "model_id": None,
    "model_name": None,
    "version_name": None,
    "base": None,
}


def due(
    installed: list[dict[str, Any]],
    rows: dict[tuple[str, str], dict[str, Any]],
    now: float,
) -> list[tuple[str, str, str, str]]:
    """(kind, key, what tells, the path to ask) of each file not asked about
    yet. Pure."""
    out: dict[tuple[str, str], tuple[str, str, str, str]] = {}
    for m in installed:
        kind, key = m["kind"], key_of(m["kind"], m["name"])
        row = rows.get((kind, key))
        if row and (
            row["by"] == "user"
            or row["version_id"]
            or now - row["checked_at"] < AGAIN_S
        ):
            continue
        if vid := saved_version(m["name"]):
            out.setdefault((kind, key), (kind, key, "name", f"/model-versions/{vid}"))
        elif digest := file_hash(m["meta"]):
            path = f"/model-versions/by-hash/{digest}"
            out.setdefault((kind, key), (kind, key, "hash", path))
    return list(out.values())


async def _match(todo: list[tuple[str, str, str, str]]) -> None:
    global _failed_at

    async def one(kind: str, key: str, by: str, path: str) -> None:
        try:
            v = await client.get(path)
        except client.CivitaiError as e:
            if e.status != 404:
                raise
            v = None
        # A header copied from another kind of file says nothing of this one.
        ours = v and shape.kind_of((v.get("model") or {}).get("type")) == kind
        await _write(
            kind,
            key,
            _values(v, by)
            if v and ours
            else {**_UNKNOWN, "by": by, "checked_at": time.time()},
        )

    for i in range(0, len(todo), client.AT_ONCE):
        if not await settings.enabled():
            return
        results = await asyncio.gather(
            *(one(*x) for x in todo[i : i + client.AT_ONCE]), return_exceptions=True
        )
        if failed := next((r for r in results if isinstance(r, Exception)), None):
            _failed_at = time.monotonic()
            log.info("Matching models with CivitAI stopped: %s", failed)
            return


def matching() -> bool:
    return _task is not None and not _task.done()


async def match_soon() -> None:
    """Asks CivitAI about the files not asked about yet, in the background."""
    global _task
    if matching() or not await settings.enabled():
        return
    if _failed_at and time.monotonic() - _failed_at < RETRY_S:
        return
    todo = due(await _installed(), await _rows(), time.time())
    # Looked again: another request may have started it meanwhile.
    if todo and not matching():
        _task = asyncio.create_task(_match(todo))


async def know(kind: str, name: str, v: dict[str, Any]) -> None:
    """The file ``name`` is, or will be, this version."""
    await _write(kind, key_of(kind, name), _values(v, "name"))


async def expect(version_ids: list[int]) -> None:
    """Versions picked for Generate before they are installed: kept under the
    name each will be saved as, so its base model and name are known from now
    on, and once it is there."""
    for vid in version_ids:
        v = await client.get(f"/model-versions/{vid}")
        kind = shape.kind_of((v.get("model") or {}).get("type"))
        if kind and (name := shape.save_name(v)):
            await know(kind, name, v)


async def expected() -> list[dict[str, Any]]:
    """The versions known by the name they will be saved as, installed or
    not: kind, key and name on CivitAI."""
    return [
        r for r in (await _rows()).values() if r["by"] == "name" and r["version_id"]
    ]


async def view() -> dict[str, Any]:
    """The files CivitAI knows, those picked before they are installed
    included, and whether it is still being asked."""
    if not await settings.enabled():
        return {"links": [], "matching": False}
    await match_soon()
    rows = await _rows()
    out: dict[tuple[str, str], dict[str, Any]] = {}
    here = {(m["kind"], key_of(m["kind"], m["name"])) for m in await _installed()}
    for k, row in rows.items():
        if row["version_id"] and (k in here or row["by"] == "name"):
            out[k] = {
                c: row[c]
                for c in (
                    "kind",
                    "key",
                    "version_id",
                    "model_id",
                    "model_name",
                    "version_name",
                    "by",
                )
            }
    return {"links": list(out.values()), "matching": matching()}


#: A model's or version's address, pasted: on any of CivitAI's sites.
_URL = re.compile(
    r"civitai\.(?:com|red|green)/(?:api/download/models/(?P<v1>\d+)"
    r"|models/(?P<m>\d+)[^?\s]*(?:\?(?:[^\s#]*&)?modelVersionId=(?P<v2>\d+))?)",
    re.IGNORECASE,
)


def parse_url(text: str) -> tuple[int | None, int | None]:
    """(model id, version id) a pasted address names. Pure."""
    m = _URL.search(text)
    if not m:
        return None, None
    version = m["v1"] or m["v2"]
    return int(m["m"]) if m["m"] else None, int(version) if version else None


async def put(kind: str, name: str, version_id: int | None) -> None:
    """The user's word on which version a file is; None: not one of
    CivitAI's."""
    key = key_of(kind, name)
    if kind not in KINDS or not key:
        raise LinkError("Which model?")
    if version_id is None:
        await _write(kind, key, {**_UNKNOWN, "by": "user", "checked_at": time.time()})
        return
    v = await client.get(f"/model-versions/{version_id}")
    if shape.kind_of((v.get("model") or {}).get("type")) != kind:
        raise LinkError("That is another kind of model on CivitAI")
    await _write(kind, key, _values(v, "user"))
