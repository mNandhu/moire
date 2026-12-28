"""Which CivitAI version each installed model is.

Told by the file's name where CivitAI's own node pack saved it
(``civitai_<version id>_<name>``), else by the hash in its header, else by the
user. A version that goes by just its name is a guess: made when the user asks,
or for every file nothing else tells of once they turned that on
(``settings.guesses``), and said to be one until they confirm it. The answer is kept per file (``civitai_links``), as is that CivitAI
doesn't know one, so each is asked about once. A file keeps its name on disk:
the node pack goes by it to know what it already has.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from functools import partial
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from ...database import schema as t
from ...database.db import async_conn, async_tx
from ..generate import lora_presets
from ..metadata.model_names import key_of, model_stem, saved_version
from ..tags import sensitivity_filter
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
        "words": shape.words(v),
        "by": by,
        "checked_at": time.time(),
    }


async def _write(
    kind: str, key: str, values: dict[str, Any], *, over_user: bool = False
) -> None:
    """``over_user``: they asked for this one, whatever they said before."""
    this = sa.and_(_L.c.kind == kind, _L.c.key == key)
    over_user = over_user or values["by"] == "user"
    async with async_tx() as conn:
        was = (await conn.execute(sa.select(_L).where(this))).first()
        if was and not over_user:
            # Nor does an answer to an older question undo a link made since.
            if was.by == "user" or (was.version_id and not values["version_id"]):
                return
        # Once a version: presets the user deleted stay so.
        if kind == "lora" and not (
            was and was.words is not None and was.version_id == values["version_id"]
        ):
            if was and was.words:
                await lora_presets.drop_made(conn, key, was.words)
            if values["words"]:
                await lora_presets.start_with(conn, key, values["words"])
        await conn.execute(
            sqlite_insert(_L)
            .values(kind=kind, key=key, **values)
            .on_conflict_do_update(index_elements=["kind", "key"], set_=values)
        )


_UNKNOWN = {
    "version_id": None,
    "model_id": None,
    "model_name": None,
    "version_name": None,
    "base": None,
    "words": None,
}


async def _fill_words(key: str, version_id: int) -> None:
    """The trigger words of a LoRA linked before they were kept."""
    try:
        words = shape.words(await client.get(f"/model-versions/{version_id}"))
    except client.CivitaiError as e:
        if e.status != 404:
            raise
        words = []
    async with async_tx() as conn:
        done = await conn.execute(
            sa.update(_L)
            .where(
                _L.c.kind == "lora",
                _L.c.key == key,
                _L.c.version_id == version_id,
                _L.c.words.is_(None),
            )
            .values(words=words)
        )
        if done.rowcount:
            await lora_presets.start_with(conn, key, words)


def due(
    installed: list[dict[str, Any]],
    rows: dict[tuple[str, str], dict[str, Any]],
    now: float,
    guess: bool = False,
) -> list[tuple[str, str, str, str]]:
    """(kind, file name, what tells, the path to ask) of each file not asked
    about yet; with ``guess``, those only their name tells of too, without a
    path. Pure."""
    out: dict[tuple[str, str], tuple[str, str, str, str]] = {}
    for m in installed:
        kind, key = m["kind"], key_of(m["kind"], m["name"])
        row = rows.get((kind, key))
        if row and (
            row["by"] == "user"
            or row["version_id"]
            or now - row["checked_at"] < AGAIN_S
            # Never guessed at so far.
            and not (guess and row["by"] == "hash")
        ):
            continue
        if vid := saved_version(m["name"]):
            out.setdefault(
                (kind, key), (kind, m["name"], "name", f"/model-versions/{vid}")
            )
        elif digest := file_hash(m["meta"]):
            path = f"/model-versions/by-hash/{digest}"
            out.setdefault((kind, key), (kind, m["name"], "hash", path))
        elif guess:
            out.setdefault((kind, key), (kind, m["name"], "guess", ""))
    return list(out.values())


async def _match(
    todo: list[tuple[str, str, str, str]], wordless: list[tuple[str, int]]
) -> None:
    global _failed_at

    async def one(kind: str, name: str, by: str, path: str) -> None:
        v = None
        if by != "guess":
            try:
                v = await client.get(path)
            except client.CivitaiError as e:
                if e.status != 404:
                    raise
        # A header copied from another kind of file says nothing of this one.
        ours = v and shape.kind_of((v.get("model") or {}).get("type")) == kind
        if not ours and by != "name" and await settings.guesses():
            by, v = "guess", await _guess(kind, name)
            ours = v is not None
        await _write(
            kind,
            key_of(kind, name),
            _values(v, by)
            if v and ours
            else {**_UNKNOWN, "by": by, "checked_at": time.time()},
        )

    jobs = [partial(one, *x) for x in todo] + [
        partial(_fill_words, *x) for x in wordless
    ]
    for i in range(0, len(jobs), client.AT_ONCE):
        if not await settings.enabled():
            return
        results = await asyncio.gather(
            *(job() for job in jobs[i : i + client.AT_ONCE]), return_exceptions=True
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
    installed, rows = await _installed(), await _rows()
    todo = due(installed, rows, time.time(), await settings.guesses())
    here = {key_of(m["kind"], m["name"]) for m in installed if m["kind"] == "lora"}
    wordless = [
        (key, r["version_id"])
        for (kind, key), r in rows.items()
        if kind == "lora" and r["version_id"] and r["words"] is None and key in here
    ]
    # Looked again: another request may have started it meanwhile.
    if (todo or wordless) and not matching():
        _task = asyncio.create_task(_match(todo, wordless))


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
    included; those looked for by name without one to be sure of; and whether
    it is still being asked."""
    if not await settings.enabled():
        return {"links": [], "unmatched": [], "matching": False}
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
    unmatched = [
        {"kind": k[0], "key": k[1]}
        for k, row in rows.items()
        if k in here and row["by"] == "guess" and not row["version_id"]
    ]
    return {
        "links": list(out.values()),
        "unmatched": unmatched,
        "matching": matching(),
    }


def _plain(text: str) -> str:
    return re.sub(r"[\W_]+", "", text).lower()


def same_file(
    models: list[dict[str, Any]], kind: str, name: str
) -> dict[str, Any] | None:
    """The one version among CivitAI's ``models`` a file of this name is: by
    its maker's name for the file, or the one CivitAI's site saves it under
    (``harbourLight_v31``: the model's name and the version's). None when there
    are none or several. Pure."""
    stem = model_stem(name).lower()
    found = {
        v["id"]: v
        for m in models
        if shape.kind_of(m.get("type")) == kind
        for v in m.get("modelVersions") or []
        if _plain(f"{m.get('name') or ''}{v.get('name') or ''}") == _plain(stem)
        or any(
            model_stem(f.get("name") or "").lower() == stem
            for f in v.get("files") or []
        )
    }
    return next(iter(found.values())) if len(found) == 1 else None


_NOISE = re.compile(r"(v?\d+\w?|fp\d+|bf16|pruned|safetensors|vae|baked)", re.I)
_BASE_WORDS = {
    *("sd", "xl", "sdxl", "il", "ill", "illu", "illus", "illustrious", "noob"),
    *("noobai", "nai", "pony", "ponyxl", "pdxl", "anima", "flux", "lora"),
}


def searches(stem: str) -> list[str]:
    """What to look for on CivitAI from a file's name: its words without the
    version and format at the end, then also without the base models, which a
    model's name there often leaves out. Pure."""
    spaced = re.sub(r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", stem)
    words = [w for w in re.split(r"[\s_.-]+", spaced) if w]
    kept = [w for w in words if not _NOISE.fullmatch(w)] or words
    own = [w for w in kept if w.lower() not in _BASE_WORDS]
    out = (" ".join(ws[:4]) for ws in (kept, own))
    return [q for q in dict.fromkeys(out) if q]


async def _guess(kind: str, name: str) -> dict[str, Any] | None:
    """The version that goes by the file's name, if CivitAI's search has it."""
    for query in searches(model_stem(name)):
        page = await client.get(
            "/models",
            limit=50,
            types=list(shape.TYPES[kind]),
            query=query,
            nsfw="true" if sensitivity_filter.max_level() is None else "false",
        )
        if v := same_file(page.get("items") or [], kind, name):
            return await client.get(f"/model-versions/{v['id']}")
    return None


async def find(kind: str, name: str) -> bool:
    """Links the file to the version that goes by its name, for the user."""
    key = key_of(kind, name)
    if kind not in KINDS or not key:
        raise LinkError("Which model?")
    v = await _guess(kind, name)
    if v is None:
        return False
    await _write(kind, key, _values(v, "guess"), over_user=True)
    return True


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
