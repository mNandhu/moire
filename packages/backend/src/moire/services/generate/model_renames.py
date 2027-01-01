"""What the user calls a model, and what happens when its file is renamed.

The user's own name (``model_labels``) is only shown: the file, what is sent
to ComfyUI and every key keep the real one. A file renamed for good
(:func:`moved`) takes everything Moiré keeps under its name along: settings,
presets, batches, and the images made with it, whose files still say the old
name. That one is kept in ``model_aliases``, which deriving an image's
``gen`` reads (:func:`model_names.name_now`), so a later scan says the new
name too.
"""

from __future__ import annotations

import json
import re
import time
from collections.abc import Callable
from typing import Any

import anyio
import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncConnection

from ...database import schema as t
from ...database.db import async_conn, async_tx, sync_conn
from ..metadata import model_aliases, model_names, reproject
from ..metadata.model_names import key_of, model_stem
from .recipe_diff import graph_hash

KINDS = ("checkpoint", "lora", "embedding")
MAX_LABEL = 120

_N, _A, _I = t.model_labels, t.model_aliases, t.images


class RenameError(ValueError):
    pass


async def view() -> dict[str, Any]:
    """The user's names by (kind, key), and the files renamed since, but for
    those whose old name is another file's now."""
    async with async_conn() as conn:
        labels = await conn.execute(sa.select(_N.c.kind, _N.c.key, _N.c.label))
        aliases = await conn.execute(
            sa.select(_A.c.kind, _A.c.key, _A.c.stem).where(_A.c.until.is_(None))
        )
        return {
            "names": [dict(r) for r in labels.mappings()],
            "renamed": [dict(r) for r in aliases.mappings()],
        }


async def set_label(kind: str, name: str, label: str | None) -> None:
    """The user's name for a model; none: gone. Its file's own name counts as
    one, over CivitAI's on its page."""
    key = key_of(kind, name)
    if kind not in KINDS or not key:
        raise RenameError("Which model?")
    label = " ".join((label or "").split())
    if len(label) > MAX_LABEL:
        raise RenameError(f"A name can have {MAX_LABEL} characters at most")
    async with async_tx() as conn:
        if not label:
            await conn.execute(sa.delete(_N).where(_N.c.kind == kind, _N.c.key == key))
            return
        values = {"label": label, "updated_at": time.time()}
        await conn.execute(
            sqlite_insert(_N)
            .values(kind=kind, key=key, **values)
            .on_conflict_do_update(index_elements=["kind", "key"], set_=values)
        )


# -- A file renamed ---------------------------------------------------------------

#: JSON that names model files, by table. What a batch or a run was made with
#: is made again from these, so they say the file there is now.
_DOCS = (
    (t.generators, ("source", "graph", "slots", "test")),
    (t.generation_batches, ("inputs",)),
    (t.runs, ("plan", "allowed", "baseline", "progress")),
    (t.run_steps, ("inputs", "recipe", "changes", "change", "data")),
    (t.calibration_findings, ("conditions", "tried", "pick")),
    (t.recipe_edits, ("loras",)),
    (t.styles, ("loras",)),
)


#: Prompt text, where only the ways a prompt names a file count.
_TEXTS = (
    t.prompt_presets.c.text,
    t.lora_presets.c.text,
    t.styles.c.words,
    t.styles.c.negative,
)

#: Where a workflow is known by its graph (`recipe_diff.graph_hash`).
_GRAPHS = (
    t.calibration_findings.c.graph,
    t.generation_requests.c.graph,
)

_EXT = r"(?:safetensors|pt|pth|bin|ckpt)\b"


def renamer(kind: str, old: str, new: str) -> Callable[[Any], Any]:
    """Rewrites a JSON value from one file name to another: a string that is
    the file (by any folder or model extension), a name under a key that
    holds one, and the ways a prompt names it. A bare word elsewhere is never
    taken for a model. Pure."""
    key = key_of(kind, old)
    stem = model_stem(new)
    was = re.escape(model_stem(old))
    token = {
        "lora": re.compile(rf"(<lora:(?:[^:<>]*[\\/])?){was}(?=[:.>])", re.I),
        "embedding": re.compile(
            rf"(embedding:(?:[^\s,:()<>]*[\\/])?){was}(?![\w-])(?!\.(?!{_EXT}))", re.I
        ),
    }.get(kind)
    fields = {
        "checkpoint": {"checkpoint", "checkpoint_name", "model"},
        "lora": {"lora", "stem", "lora_name"},
        "embedding": set[str](),
    }[kind]

    def text(value: str, bare: bool) -> str:
        if key_of(kind, value) == key:
            if value == old:
                return new
            if bare or model_names.has_ext(value):
                return model_names.with_stem(value, stem)
        return token.sub(lambda m: m[1] + stem, value) if token else value

    def walk(value: Any, bare: bool = False) -> Any:
        if isinstance(value, str):
            return text(value, bare)
        if isinstance(value, list):
            return [walk(v, bare) for v in value]
        if isinstance(value, dict):
            named = value.get("kind") == kind or (
                kind == "lora" and "strength" in value
            )
            return {
                k: walk(v, k in fields or (k == "name" and named))
                for k, v in value.items()
            }
        return value

    return walk


async def _graphs(conn: AsyncConnection) -> dict[str, str | None]:
    """Each workflow's graph as runs and findings know it."""
    g = t.generators.c
    rows = await conn.execute(sa.select(g._id, g.graph, g.slots))
    return {r._id: graph_hash({"graph": r.graph, "slots": r.slots}) for r in rows}


async def _same_graphs(conn: AsyncConnection, was: dict[str, str | None]) -> None:
    """A workflow that only names the file anew is the one its runs were
    started on."""
    baseline = t.runs.c.baseline
    known = sa.func.json_extract(baseline, "$.graph")
    for _id, now in (await _graphs(conn)).items():
        if (before := was.get(_id)) == now:
            continue
        for column in _GRAPHS:
            await conn.execute(
                sa.update(column.table).where(column == before).values(graph=now)
            )
        await conn.execute(
            sa.update(t.runs)
            .where(known == before)
            .values(baseline=sa.func.json_set(baseline, "$.graph", now))
        )


async def _rewrite(conn: AsyncConnection, kind: str, old: str, new: str) -> None:
    walk = renamer(kind, old, new)
    for column in _TEXTS if kind != "checkpoint" else ():
        pk = column.table.c._id
        for _id, was in (await conn.execute(sa.select(pk, column))).fetchall():
            # In a value of its own, so a bare word is never taken for a file.
            if (text := walk({"text": was})["text"]) != was:
                await conn.execute(
                    sa.update(column.table).where(pk == _id).values({column.name: text})
                )
    graphs = await _graphs(conn)
    # As it reads inside the stored JSON.
    needle = json.dumps(model_stem(old))[1:-1].lower()
    for table, columns in _DOCS:
        pk = list(table.primary_key.columns)
        for name in columns:
            column = table.c[name]
            stored = sa.func.lower(sa.type_coerce(column, sa.Text))
            rows = await conn.execute(
                sa.select(*pk, column.label("doc")).where(
                    sa.func.instr(stored, needle) > 0
                )
            )
            for r in rows.fetchall():
                doc = r.doc
                changed = walk(doc)
                if changed != doc:
                    await conn.execute(
                        sa.update(table)
                        .where(*(c == getattr(r, c.name) for c in pk))
                        .values({name: changed})
                    )
    await _same_graphs(conn, graphs)


async def _rekey(
    conn: AsyncConnection, table: sa.Table, column: str, old: str, new: str, *where: Any
) -> None:
    """Rows kept under ``old`` go under ``new``, over what was there."""
    c = table.c[column]
    if old == new:
        return
    if c.primary_key:
        found = await conn.execute(sa.select(c).where(c == old, *where).limit(1))
        if found.first() is None:
            return
        others = [x for x in table.primary_key.columns if x is not c]
        clash = sa.true()
        if others and not where:
            mine = table.alias()
            clash = sa.exists(
                sa.select(1)
                .select_from(mine)
                .where(mine.c[column] == old, *(mine.c[x.name] == x for x in others))
            )
        await conn.execute(sa.delete(table).where(c == new, clash, *where))
    await conn.execute(sa.update(table).where(c == old, *where).values({column: new}))


async def moved(kind: str, old: str, new: str) -> None:
    """``old`` is now the file ``new`` in ComfyUI's folder. The images made
    with it follow in the background."""
    was, now, stem = key_of(kind, old), key_of(kind, new), model_stem(new)
    if kind not in KINDS or not was or not now:
        raise RenameError("Which model?")
    async with async_tx() as conn:
        for m in (t.comfy_models, t.model_files):
            same = m.c.kind.in_(
                (kind, "diffusion_model") if kind == "checkpoint" else (kind,)
            )
            if m is t.comfy_models:
                await conn.execute(
                    sa.update(m).where(same, m.c.name == old).values(stem=stem)
                )
            await _rekey(conn, m, "name", old, new, same)
        await conn.execute(
            sa.update(t.lora_choices)
            .where(t.lora_choices.c.name == old, sa.literal(kind == "lora"))
            .values(name=new)
        )
        # A batch queued again looks for what it downloaded.
        d = t.model_downloads.c
        got = await conn.execute(sa.select(d._id, d.name).where(d.kind == kind))
        for row in got.fetchall():
            if key_of(kind, row.name) == was:
                await conn.execute(
                    sa.update(t.model_downloads)
                    .where(d._id == row._id)
                    .values(name=model_names.with_stem(row.name, stem))
                )
        await _rewrite(conn, kind, old, new)
        if kind == "checkpoint":
            st = t.styles.c
            kept = await conn.execute(sa.select(st._id, st.checkpoint))
            for row in kept.fetchall():
                if key_of(kind, row.checkpoint) == was:
                    name = model_names.with_stem(row.checkpoint, stem)
                    await conn.execute(
                        sa.update(t.styles)
                        .where(st._id == row._id)
                        .values(checkpoint=name)
                    )
        if was != now:
            for table in (t.model_profiles, t.civitai_links, t.model_labels):
                await _rekey(conn, table, "key", was, now, table.c.kind == kind)
            if kind == "lora":
                await _rekey(conn, t.lora_choices, "stem", was, now)
                await _rekey(conn, t.lora_presets, "stem", was, now)
            if kind == "checkpoint":
                await _checkpoint_rows(conn, old, new)
            # Its old names lead to this one, and this one nowhere else.
            await conn.execute(sa.delete(_A).where(_A.c.kind == kind, _A.c.key == now))
            await conn.execute(
                sa.update(_A)
                .where(_A.c.kind == kind, _A.c.stem == model_stem(old))
                .values(stem=stem)
            )
            await conn.execute(
                sqlite_insert(_A)
                .values(kind=kind, key=was, stem=stem)
                .on_conflict_do_update(
                    index_elements=["kind", "key"], set_={"stem": stem, "until": None}
                )
            )
    await anyio.to_thread.run_sync(settle)  # type: ignore[attr-defined]


async def _checkpoint_rows(conn: AsyncConnection, old: str, new: str) -> None:
    was, now = key_of("checkpoint", old), key_of("checkpoint", new)
    p, f, m = t.prompt_presets, t.calibration_findings, t.llm_memories
    # Named for it, until the user names it.
    await conn.execute(
        sa.update(p)
        .where(p.c.model == was, p.c.name == model_stem(old)[:80])
        .values(name=model_stem(new)[:80])
    )
    await _rekey(conn, p, "model", was, now)
    await conn.execute(
        sa.update(f)
        .where(f.c.checkpoint == was)
        .values(checkpoint=now, checkpoint_name=new)
    )
    await _rekey(conn, t.calibration_dismissals, "checkpoint", was, now)
    await _rekey(conn, m, "scope_key", was, now, m.c.scope == "checkpoint")


# -- The images made with it ------------------------------------------------------


def behind() -> list[str]:
    """Images still under the old name of a renamed file."""
    with sync_conn() as conn:
        renamed = model_aliases.load_sync(conn)
        out: set[str] = set()
        lo, em = t.image_loras.c, t.image_embeddings.c
        for kind, name, image_id in (
            ("checkpoint", _I.c.gen_model, _I.c._id),
            ("lora", lo.name, lo.image_id),
            ("embedding", em.name, em.image_id),
        ):
            if not (old := renamed.get(kind)):
                continue
            names = conn.execute(
                sa.select(name).where(name.is_not(None)).distinct()
            ).scalars()
            for n in names:
                if (key := key_of(kind, n)) not in old:
                    continue
                found = sa.select(image_id).where(name == n)
                if (until := old[key][1]) is not None:
                    made = sa.select(_I.c._id).where(_I.c.mtime >= until)
                    found = found.where(image_id.not_in(made))
                out.update(conn.execute(found).scalars())
        return sorted(out)


def settle() -> None:
    """Derives those again, in the background: after a rename, and at startup
    what a stop cut off."""
    if ids := behind():
        reproject.reproject_ids_async(ids, recheck=behind)
