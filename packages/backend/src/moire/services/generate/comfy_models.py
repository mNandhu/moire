"""Index of the models installed in ComfyUI, and LoRA stem matching.

Refreshed from ``/object_info`` (checkpoint and LoRA combos) and
``/embeddings`` on connect and on Refresh. A library LoRA name
(``image_loras.name``, already a stem) matches an installed file by stem; a
stem two files share uses the user's pick from ``lora_choices``.
"""

from __future__ import annotations

import time
from collections import Counter, defaultdict
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncConnection

from ...database.db import async_conn, async_tx
from ...database import schema as t
from .comfy_client import ComfyClient, ComfyError
from ..metadata.model_names import key_of, model_stem


def _combo(info: dict[str, Any], class_type: str, input_name: str) -> list[str]:
    try:
        values = info[class_type]["input"]["required"][input_name][0]
    except (KeyError, IndexError, TypeError):
        return []
    return [str(v) for v in values] if isinstance(values, list) else []


async def _diffusion_models(client: ComfyClient) -> list[str]:
    """Models that load without their text encoder and VAE: what images were
    made with, though no checkpoint."""
    names: list[str] = []
    for loader in ("UNETLoader", "UnetLoaderGGUF"):
        try:
            info = await client.object_info(loader)
        except ComfyError:
            continue
        names += _combo(info, loader, "unet_name")
    return list(dict.fromkeys(names))


async def refresh(client: ComfyClient) -> dict[str, int]:
    checkpoints = _combo(
        await client.object_info("CheckpointLoaderSimple"),
        "CheckpointLoaderSimple",
        "ckpt_name",
    )
    loras = _combo(await client.object_info("LoraLoader"), "LoraLoader", "lora_name")
    try:
        sampler_info = await client.object_info("KSampler")
    except ComfyError:
        # Only the sampling pickers need it; keep the models.
        sampler_info = {}
    samplers = _combo(sampler_info, "KSampler", "sampler_name")
    schedulers = _combo(sampler_info, "KSampler", "scheduler")
    embeddings = await client.embeddings()
    diffusion = await _diffusion_models(client)
    rows = (
        [{"kind": "checkpoint", "name": n, "stem": model_stem(n)} for n in checkpoints]
        + [{"kind": "lora", "name": n, "stem": model_stem(n)} for n in loras]
        + [{"kind": "embedding", "name": n, "stem": model_stem(n)} for n in embeddings]
        + [
            {"kind": "diffusion_model", "name": n, "stem": model_stem(n)}
            for n in diffusion
        ]
        # Kept in ComfyUI's order (the common ones first), not sorted.
        + [{"kind": "sampler", "name": n, "stem": n} for n in samplers]
        + [{"kind": "scheduler", "name": n, "stem": n} for n in schedulers]
    )
    async with async_tx() as conn:
        await conn.execute(sa.delete(t.comfy_models))
        if rows:
            await conn.execute(sa.insert(t.comfy_models), rows)
        await _names_taken(conn, rows)
    return {
        "checkpoints": len(checkpoints),
        "loras": len(loras),
        "embeddings": len(embeddings),
        "samplers": len(samplers),
        "schedulers": len(schedulers),
    }


async def _names_taken(conn: AsyncConnection, rows: list[dict[str, str]]) -> None:
    """A file listed under the old name of a renamed one is another file: the
    images made from now on are its own."""
    a = t.model_aliases
    old = await conn.execute(sa.select(a.c.kind, a.c.key).where(a.c.until.is_(None)))
    if not (keys := {(r.kind, r.key) for r in old}):
        return
    kinds = {"diffusion_model": "checkpoint"}
    listed = {
        (kind, key_of(kind, r["name"]))
        for r in rows
        for kind in [kinds.get(r["kind"], r["kind"])]
    }
    for kind, key in keys & listed:
        await conn.execute(
            sa.update(a)
            .where(a.c.kind == kind, a.c.key == key)
            .values(until=time.time())
        )


async def installed() -> dict[str, list[str]]:
    async with async_conn() as conn:
        rows = (
            await conn.execute(
                sa.select(t.comfy_models.c.kind, t.comfy_models.c.name).order_by(
                    sa.func.lower(t.comfy_models.c.name)
                )
            )
        ).fetchall()
    out: dict[str, list[str]] = {"checkpoint": [], "lora": [], "embedding": []}
    for r in rows:
        out.setdefault(r.kind, []).append(r.name)
    return out


async def sampling() -> dict[str, list[str]]:
    """Installed samplers and schedulers, in the order ComfyUI lists them."""
    async with async_conn() as conn:
        rows = (
            await conn.execute(
                sa.select(t.comfy_models.c.kind, t.comfy_models.c.name)
                .where(t.comfy_models.c.kind.in_(("sampler", "scheduler")))
                .order_by(sa.text("rowid"))
            )
        ).fetchall()
    out: dict[str, list[str]] = {"sampler": [], "scheduler": []}
    for r in rows:
        out[r.kind].append(r.name)
    return out


def match_table(
    used: list[tuple[str, int]],
    loras: list[str],
    choices: dict[str, str],
) -> list[dict[str, Any]]:
    """One row per LoRA the library uses: its stem, how many images, the
    installed files with that stem, and the file Moiré will send (None when
    not installed, or when two files share it and no pick was made). Pure."""
    by_stem: dict[str, list[str]] = defaultdict(list)
    for name in loras:
        by_stem[model_stem(name)].append(name)
    out = []
    for stem, count in used:
        files = sorted(by_stem.get(stem, []))
        choice = choices.get(stem)
        resolved = (
            files[0] if len(files) == 1 else (choice if choice in files else None)
        )
        out.append({"stem": stem, "images": count, "files": files, "name": resolved})
    return out


async def matching() -> list[dict[str, Any]]:
    async with async_conn() as conn:
        used = (
            await conn.execute(
                sa.select(t.image_loras.c.name, sa.func.count())
                .group_by(t.image_loras.c.name)
                .order_by(sa.func.count().desc(), t.image_loras.c.name)
            )
        ).fetchall()
        rows = (
            await conn.execute(sa.select(t.lora_choices.c.stem, t.lora_choices.c.name))
        ).fetchall()
    choices = {r.stem: r.name for r in rows}
    loras = (await installed())["lora"]
    counts = [(model_stem(n), c) for n, c in used]
    # Two files of one name need a pick whether or not an image used them.
    seen = {s for s, _ in counts}
    shared = Counter(model_stem(n) for n in loras)
    counts += [(s, 0) for s, n in sorted(shared.items()) if n > 1 and s not in seen]
    return match_table(counts, loras, choices)


async def set_choice(stem: str, name: str | None) -> None:
    async with async_tx() as conn:
        await conn.execute(
            sa.delete(t.lora_choices).where(t.lora_choices.c.stem == stem)
        )
        if name:
            await conn.execute(sa.insert(t.lora_choices).values(stem=stem, name=name))
