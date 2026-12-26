"""The library's word on each checkpoint, LoRA, embedding and workflow, for
the Models page: how many images used it, and the best of them to show."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from ..images import covers as image_covers
from ..images import visibility as image_visibility
from ..library import thumb_version
from ..metadata.model_names import ckpt_key, model_stem
from .image_batch import made_by

_I = t.images.c
#: Images looked at for each: one picture stands for one model, so a model
#: whose best is taken shows its next best.
CHOICES = 24


def distinct(
    choices: dict[str, list[str]], looks: Mapping[str, str | None] = {}
) -> dict[str, str]:
    """A cover for each, no two the same while there is another to show:
    those with the fewest to choose from pick first. ``looks``: what an image
    looks like (its blurhash), as one file can sit in two folders. Pure."""
    taken: set[str] = set()
    out: dict[str, str] = {}
    for key in sorted(choices, key=lambda k: (len(choices[k]), k)):
        if ids := choices[key]:
            out[key] = next(
                (i for i in ids if (looks.get(i) or i) not in taken), ids[0]
            )
            taken.add(looks.get(out[key]) or out[key])
    return out


async def view() -> dict[str, dict[str, dict[str, Any]]]:
    """``checkpoints`` by :func:`ckpt_key`, ``loras`` and ``embeddings`` by
    stem, ``workflows`` (those of Generate) by id: ``name`` as most images
    spell it, ``images`` (those not in quarantine) and the cover's
    ``thumb_url``, None when the sensitivity filter leaves none."""
    made = made_by()
    kinds: list[tuple[str, sa.ColumnElement, sa.FromClause, Callable[[str], str]]] = [
        ("checkpoints", _I.gen_model, t.images, ckpt_key),
        ("loras", t.image_loras.c.name, _uses(t.image_loras), model_stem),
        (
            "embeddings",
            t.image_embeddings.c.name,
            _uses(t.image_embeddings),
            model_stem,
        ),
        (
            "workflows",
            made.c.generator_id,
            t.images.join(made, made.c.image_id == _I._id),
            str,
        ),
    ]
    out: dict[str, dict[str, dict[str, Any]]] = {}
    chosen: dict[str, dict[str, str]] = {}
    async with async_conn() as conn:
        for kind, name, source, key in kinds:
            rows: dict[str, dict[str, Any]] = {}
            for n, images in await conn.execute(
                sa.select(name, sa.func.count(sa.distinct(_I._id)))
                .select_from(source)
                .where(name.is_not(None), image_visibility.not_quarantined())
                .group_by(name)
                .order_by(sa.func.count(sa.distinct(_I._id)).desc(), name)
            ):
                row = rows.setdefault(key(n), {"name": n, "images": 0})
                row["images"] += images
            # One model under two spellings: the choices of both.
            choices: dict[str, list[str]] = {}
            for n, ids in (
                await image_covers.best(conn, name, source, CHOICES)
            ).items():
                choices.setdefault(key(n), []).extend(ids)
            ids = {i for c in choices.values() for i in c}
            looks: dict[str, str | None] = {}
            wide: set[str] = set()
            for i, blurhash, landscape in await conn.execute(
                sa.select(_I._id, _I.blurhash, image_covers.landscape()).where(
                    _I._id.in_(ids)
                )
            ):
                looks[i] = blurhash
                if landscape:
                    wide.add(i)
            for c in choices.values():
                c.sort(key=wide.__contains__)
            chosen[kind] = distinct(choices, looks)
            out[kind] = rows
    urls = await thumb_version.urls(i for c in chosen.values() for i in c.values())
    for kind, rows in out.items():
        for k, row in rows.items():
            row["thumb_url"] = urls.get(chosen[kind].get(k, ""))
    return out


def _uses(uses: sa.Table) -> sa.Join:
    return uses.join(t.images, _I._id == uses.c.image_id)
