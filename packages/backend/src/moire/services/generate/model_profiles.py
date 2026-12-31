"""What Moiré knows of each installed model: its base model, and for a
checkpoint the defaults Generate starts it on.

A base model is the user's word, else CivitAI's for a file linked to it, else
read from the file's metadata and name
(:func:`base_models.guess`), else, for a LoRA, from the checkpoints the
library used it with. One nothing says is unknown, and never held against it.
Defaults are a checkpoint's own, falling back one by one on its base model's
(the browser puts them together: it knows what the user changed by hand).
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections import defaultdict
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncConnection

from ...database import schema as t
from ...database.db import async_conn, async_tx
from ..civitai import links as civitai_links
from ..metadata import base_models
from ..metadata.model_names import ckpt_key, model_stem
from ..tags import index as tag_index
from . import new_models
from .comfy_client import ComfyClient, ComfyError, ComfyUnreachable
from .generator_graph import SAMPLING
from .limits import CFG_RANGE, CLIP_SKIP_RANGE, STEPS_RANGE
from .preset_store import PresetError, clean_text

log = logging.getLogger(__name__)

KINDS = ("base", "checkpoint", "lora")
#: The defaults a checkpoint or a base model can have.
DEFAULTS = ("prefix", "negative", *SAMPLING)
#: A checkpoint's own prefix and negative, as text: the preset kind and the
#: default each stands for.
OWN_TEXT = {
    "prefix_text": ("positive", "prefix"),
    "negative_text": ("negative", "negative"),
}
#: File headers read from ComfyUI at once.
_READERS = 4
_FOLDER = {"checkpoint": "checkpoints", "lora": "loras"}
#: The library speaks for a LoRA from this many images, this much of them on
#: one base model.
MIN_IMAGES = 3
MIN_SHARE = 0.8
#: Files read before this lack keys kept since (the hashes): read again.
_KEYS_SINCE = 1_798_377_000.0

_P, _F, _M = t.model_profiles, t.model_files, t.comfy_models
#: A row nothing is set on any more: not kept.
_EMPTY = sa.and_(_P.c.bases.is_(None), *(_P.c[k].is_(None) for k in DEFAULTS))


class ProfileError(ValueError):
    pass


def key_of(kind: str, name: str) -> str:
    """The key a model's profile is kept under. Pure."""
    if kind == "checkpoint":
        return ckpt_key(name)
    return model_stem(name) if kind == "lora" else (base_models.clean_name(name) or "")


def clean_bases(value: Any) -> list[str] | None:
    """A list of base models from the API, each once; null stays null."""
    if value is None:
        return None
    if not isinstance(value, list) or len(value) > 40:
        raise ProfileError("bases must be a list of names")
    names = [base_models.clean_name(v) for v in value]
    if None in names:
        raise ProfileError("A base model needs a name")
    return list(dict.fromkeys(names))


def clean(kind: str, patch: dict[str, Any]) -> dict[str, Any]:
    """A profile's change from the API. Pure."""
    out: dict[str, Any] = {}
    if "bases" in patch:
        if kind == "base":
            raise ProfileError("A base model has no base model")
        bases = clean_bases(patch["bases"])
        if kind == "checkpoint" and bases is not None and len(bases) > 1:
            raise ProfileError("A checkpoint has one base model")
        # None picked: back to what the file says.
        out["bases"] = bases or None
    if kind == "lora":
        return out
    if kind == "checkpoint":
        for k in OWN_TEXT:
            if patch.get(k) is not None:
                try:
                    out[k] = clean_text({"text": patch[k]})
                except PresetError as e:
                    raise ProfileError(str(e)) from e
    for k in ("prefix", "negative", "sampler", "scheduler"):
        if k in patch:
            v = patch[k]
            if v is not None and not isinstance(v, str):
                raise ProfileError(f"{k} must be text or null")
            out[k] = (v or "").strip()[:200] or None
    for k, (low, high), whole in (
        ("steps", STEPS_RANGE, True),
        ("cfg", CFG_RANGE, False),
        ("clip_skip", CLIP_SKIP_RANGE, True),
    ):
        if k in patch:
            v = patch[k]
            if v is not None and (
                isinstance(v, bool)
                or not isinstance(v, int if whole else (int, float))
                or not low <= v <= high
            ):
                raise ProfileError(f"{k} must be from {low} to {high}, or null")
            out[k] = v
    return out


async def update(kind: str, name: str, patch: dict[str, Any]) -> None:
    key = key_of(kind, name)
    if kind not in KINDS or not key:
        raise ProfileError("Which model?")
    values = clean(kind, patch)
    if not values:
        return
    # JSON null and SQL NULL both read as None; keep the latter.
    if values.get("bases", 0) is None:
        values["bases"] = sa.null()
    values["updated_at"] = time.time()
    texts = {k: values.pop(k) for k in OWN_TEXT if k in values}
    async with async_tx() as conn:
        for k, text in texts.items():
            preset_kind, default = OWN_TEXT[k]
            values[default] = await _own_preset(
                conn, key, model_stem(name), preset_kind, text
            )
        await conn.execute(
            sqlite_insert(_P)
            .values(kind=kind, key=key, **values)
            .on_conflict_do_update(index_elements=["kind", "key"], set_=values)
        )
        await conn.execute(sa.delete(_P).where(_EMPTY))


async def forget_presets(conn: AsyncConnection, ids: list[str]) -> None:
    """No model starts on these presets any more, on the transaction that
    deletes them: what its base model starts on shows again."""
    for k in ("prefix", "negative"):
        await conn.execute(sa.update(_P).where(_P.c[k].in_(ids)).values({k: None}))
    await conn.execute(sa.delete(_P).where(_EMPTY))


async def _own_preset(
    conn: AsyncConnection, key: str, name: str, kind: str, text: str
) -> str | None:
    """Writes a checkpoint's own preset, named for it until it is renamed;
    its id. No text: gone."""
    p = t.prompt_presets
    mine = sa.and_(p.c.model == key, p.c.kind == kind)
    if not text:
        gone = await conn.execute(sa.delete(p).where(mine).returning(p.c._id))
        await forget_presets(conn, [i for (i,) in gone])
        return None
    now = time.time()
    found = (await conn.execute(sa.select(p.c._id).where(mine))).scalar()
    if found:
        await conn.execute(
            sa.update(p).where(p.c._id == found).values(text=text, updated_at=now)
        )
        return found
    row = {"_id": uuid.uuid4().hex, "name": name[:80], "kind": kind, "text": text}
    await conn.execute(sa.insert(p).values(**row, model=key, updated_at=now))
    return row["_id"]


async def read_files(client: ComfyClient) -> None:
    """What the installed files not read yet say of themselves, through
    ComfyUI. Stops when it goes away, or can't read any (stand-ins for
    files on another machine); the rest are read on the next connect."""
    async with async_conn() as conn:
        have = {
            (r.kind, r.name)
            for r in await conn.execute(
                sa.select(_F.c.kind, _F.c.name).where(_F.c.read_at >= _KEYS_SINCE)
            )
        }
        want = [
            (r.kind, r.name)
            for r in await conn.execute(
                sa.select(_M.c.kind, _M.c.name).where(_M.c.kind.in_(_FOLDER))
            )
            if (r.kind, r.name) not in have and r.name.lower().endswith(".safetensors")
        ]
    gate = asyncio.Semaphore(_READERS)

    async def one(kind: str, name: str) -> dict[str, Any] | None:
        async with gate:
            try:
                meta = await client.model_metadata(_FOLDER[kind], name) or {}
            except ComfyError as e:
                # One file it can't read; another time.
                log.info("No metadata from %s: %s", name, e)
                return None
        kept = {
            k: v[:300]
            for k in base_models.META_KEYS
            if isinstance(v := meta.get(k), str)
        }
        return {"kind": kind, "name": name, "meta": kept, "read_at": time.time()}

    try:
        for i in range(0, len(want), 50):
            rows = [
                r
                for r in await asyncio.gather(*(one(*w) for w in want[i : i + 50]))
                if r
            ]
            if not rows:
                return
            async with async_tx() as conn:
                await conn.execute(sa.insert(_F).prefix_with("OR REPLACE"), rows)
    except ComfyUnreachable:
        return


def by_use(counts: dict[str, int]) -> str | None:
    """The base model a LoRA was used on, from images per base. Pure."""
    total = sum(counts.values())
    if total < MIN_IMAGES:
        return None
    base, n = max(counts.items(), key=lambda x: (x[1], x[0]))
    return base if n >= MIN_SHARE * total else None


async def _used_with() -> list[tuple[str, str, int]]:
    """(LoRA stem, checkpoint key, images) over the library."""

    async def build() -> list[tuple[str, str, int]]:
        il, im = t.image_loras, t.images
        async with async_conn() as conn:
            rows = await conn.execute(
                sa.select(il.c.name, im.c.gen_model, sa.func.count())
                .select_from(il.join(im, im.c._id == il.c.image_id))
                .where(im.c.gen_model.is_not(None))
                .group_by(il.c.name, im.c.gen_model)
            )
            return [(model_stem(n), ckpt_key(m), c) for n, m, c in rows]

    return await tag_index.cached("derived", "lora-checkpoints", build)


async def bases() -> tuple[
    dict[str, str | None], dict[str, list[str]], set[tuple[str, str]]
]:
    """Each checkpoint's base model by key, each LoRA's by stem (those
    installed, or that the user set), and the (kind, key) the user set."""
    async with async_conn() as conn:
        profiles = (
            await conn.execute(
                sa.select(_P.c.kind, _P.c.key, _P.c.bases).where(
                    _P.c.bases.is_not(None)
                )
            )
        ).fetchall()
        files = (
            await conn.execute(
                sa.select(_M.c.kind, _M.c.name, _F.c.meta)
                .select_from(
                    _M.outerjoin(
                        _F, sa.and_(_F.c.kind == _M.c.kind, _F.c.name == _M.c.name)
                    )
                )
                .where(_M.c.kind.in_(_FOLDER))
                .order_by(_M.c.name)
            )
        ).fetchall()
    said = {(r.kind, r.key): r.bases for r in profiles if r.bases}
    ckpts: dict[str, str | None] = {}
    loras: dict[str, list[str]] = {}
    linked = await civitai_links.bases()
    for r in files:
        key = key_of(r.kind, r.name)
        base = linked.get((r.kind, key)) or base_models.guess(r.name, r.meta)
        if r.kind == "checkpoint":
            ckpts[key] = ckpts.get(key) or base
        else:
            loras[key] = loras.get(key) or ([base] if base else [])
    # Picked on CivitAI, not downloaded yet.
    for r in await civitai_links.expected():
        if r["kind"] == "checkpoint":
            ckpts.setdefault(r["key"], r["base"])
        elif r["kind"] == "lora":
            loras.setdefault(r["key"], [r["base"]] if r["base"] else [])
    ckpts.update({k: b[0] for (kind, k), b in said.items() if kind == "checkpoint"})
    loras.update({k: b for (kind, k), b in said.items() if kind == "lora"})
    unknown = {k for k, b in loras.items() if not b}
    if unknown:
        used: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
        for stem, ckpt, n in await _used_with():
            if stem in unknown and (base := ckpts.get(ckpt) or base_models.guess(ckpt)):
                # Where it was used says what it works with, not what it
                # wouldn't: its architecture, never one of its kind.
                used[stem][base_models.root(base)] += n
        for stem, counts in used.items():
            if base := by_use(counts):
                loras[stem] = [base]
    return ckpts, loras, set(said)


async def lora_bases(stems: list[str]) -> dict[str, list[str]]:
    """The base models of these LoRAs, installed or not."""
    _, known, _ = await bases()
    return {
        s: known.get(s) or ([b] if (b := base_models.guess(s)) else [])
        for s in dict.fromkeys(stems)
    }


def workflow_bases(checkpoint: str | None, known: dict[str, str | None]) -> list[str]:
    """What a workflow is for when the user hasn't said: all of the kind of
    the checkpoint it came with. Pure."""
    base = known.get(ckpt_key(checkpoint)) or base_models.guess(checkpoint or "")
    return [base_models.root(base)] if base else []


def _new(is_new: bool) -> dict[str, bool]:
    return {"new": True} if is_new else {}


async def view() -> dict[str, Any]:
    """Every checkpoint and LoRA installed or picked to be, with its base model, what the user
    set, and the base models there are."""
    ckpts, loras, said = await bases()
    async with async_conn() as conn:
        rows = (await conn.execute(sa.select(_P))).mappings().all()
        fresh = await new_models.new(conn)
        names = (
            await conn.execute(
                sa.select(_M.c.kind, _M.c.name)
                .where(_M.c.kind.in_(_FOLDER))
                .order_by(sa.func.lower(_M.c.name))
            )
        ).fetchall()
        have = {(k, key_of(k, n)) for k, n in names}
        # Those picked on CivitAI too, by the name they will have.
        names = [(k, n) for k, n in names] + [
            (r["kind"], r["key"])
            for r in await civitai_links.expected()
            if r["kind"] in _FOLDER and (r["kind"], r["key"]) not in have
        ]
        own = [
            b
            for (value,) in await conn.execute(sa.select(t.generators.c.bases))
            for b in value or []
        ]
    set_: dict[str, dict[str, dict[str, Any]]] = {k: {} for k in KINDS}
    for r in rows:
        d = {k: r[k] for k in DEFAULTS if r[k] is not None}
        if d:
            set_[r["kind"]][r["key"]] = d
    # The known ones, then the user's own names.
    mine = sorted(
        {
            b
            for b in [
                *ckpts.values(),
                *(b for x in loras.values() for b in x),
                *own,
                *set_["base"],
            ]
            if b
        }
        - set(base_models.KNOWN)
    )
    return {
        "bases": [
            {
                "name": b,
                "parent": base_models.KNOWN.get(b),
                "defaults": set_["base"].get(b, {}),
            }
            for b in [*base_models.KNOWN, *mine]
        ],
        "checkpoints": [
            {
                "name": n,
                "base": ckpts.get(key := ckpt_key(n)),
                "set": ("checkpoint", key) in said,
                "defaults": set_["checkpoint"].get(key, {}),
                **_new(("checkpoint", key) in fresh),
            }
            for k, n in names
            if k == "checkpoint"
        ],
        "loras": [
            {
                "stem": s,
                "bases": loras.get(s, []),
                "set": ("lora", s) in said,
                **_new(("lora", s) in fresh),
            }
            for s in dict.fromkeys(model_stem(n) for k, n in names if k == "lora")
        ],
    }
