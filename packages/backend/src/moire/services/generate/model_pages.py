"""What the library knows of one checkpoint, LoRA, embedding or workflow, for its
page: the images it made, what they were for, and what it was used with.

Everything counts visible images only. What it is *used for* counts prompts,
not images (a batch of one prompt says a thing once), and goes by how much
more often a tag comes up than in the rest of the library."""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Mapping
from typing import Any, Literal

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from ..characters import pages as character_pages
from ..characters.pages import SCORED_ENOUGH
from ..images import visibility
from ..metadata import workflow_family
from ..metadata.model_names import ckpt_key, model_stem
from ..tags import (
    categories as tag_categories,
    detail as tag_detail,
    index as tag_index,
    sensitivity_filter,
)
from .image_batch import made_by, not_run_image

#: A ``workflow`` is one of Generate's, a ``family`` one found in the images.
Kind = Literal["checkpoint", "lora", "embedding", "workflow", "family"]
#: Prompts before anything is said of what a model is used for, and those a
#: tag must be in.
MIN_PROMPTS = 8
MIN_TAG_PROMPTS = 3
#: How many times the rest of the library's rate a tag must come up.
MIN_LIFT = 1.5
#: Images before the settings used most are worth showing.
MIN_SETTINGS = 5
#: ... and the most of them listed, each on at least this share of the images.
SETTINGS, MIN_SETTINGS_SHARE = 4, 0.05
#: Tags leave room for the boilerplate the browser drops.
TAGS, USES, CHARACTERS = 30, 8, 8

_I = t.images.c
#: Images of one prompt are one group; one without a group is its own.
_PROMPT = sa.func.coalesce(_I.gen_group_id, _I._id)


def key_of(kind: Kind, name: str) -> str:
    if kind in ("workflow", "family"):
        return name
    return ckpt_key(name) if kind == "checkpoint" else model_stem(name)


def distinctive(
    here: Mapping[str, int], prompts: int, everywhere: Mapping[str, int], total: int
) -> list[dict[str, Any]]:
    """The tags that set a model's ``prompts`` apart: each with its share of
    them and of the rest of the library's (``total`` in all). ``here`` and
    ``everywhere`` count prompts by tag. The common and telling first: a rare
    tag with a huge ratio says less than one on half of them. Pure."""
    rest = total - prompts
    if prompts < MIN_PROMPTS or rest < MIN_PROMPTS:
        return []
    found = []
    for tag, n in here.items():
        share = n / prompts
        # Half a prompt, so one seen nowhere else isn't infinitely telling.
        other = max(everywhere.get(tag, n) - n, 0.5) / rest
        if n >= MIN_TAG_PROMPTS and share >= MIN_LIFT * other:
            found.append((share * math.log(share / other), tag, n, share, other))
    found.sort(key=lambda x: (-x[0], x[1]))
    return [
        {"tag": tag, "prompts": n, "share": round(share, 3), "rest": round(other, 3)}
        for _, tag, n, share, other in found
    ]


def _scored(count: int, total: float | None) -> dict[str, Any]:
    return {
        "count": count,
        "average": round((total or 0) / count, 2) if count >= SCORED_ENOUGH else None,
    }


async def _by_tag(conn, ids=None) -> dict[str, int]:
    """Prompts by tag, of these images or of the library."""
    it = t.image_tags.c
    where = [visibility.visible(), it.base != ""]
    if ids is not None:
        where.append(it.image_id.in_(ids))
    rows = await conn.execute(
        sa.select(it.base, sa.func.count(sa.distinct(_PROMPT)))
        .select_from(t.image_tags.join(t.images, _I._id == it.image_id))
        .where(*where)
        .group_by(it.base)
    )
    return dict(rows.all())


async def _library() -> tuple[dict[str, int], int]:
    async def build() -> tuple[dict[str, int], int]:
        async with async_conn() as conn:
            total = await conn.scalar(
                sa.select(sa.func.count(sa.distinct(_PROMPT))).where(
                    visibility.visible()
                )
            )
            return await _by_tag(conn), total

    key = f"tag-prompts:{sensitivity_filter.max_level()}"
    return await tag_index.cached("derived", key, build)


async def _names(conn, kind: Kind, key: str) -> list[str]:
    """How the library's images spell this model, the most used first."""
    col = {
        "checkpoint": _I.gen_model,
        "lora": t.image_loras.c.name,
        "embedding": t.image_embeddings.c.name,
    }[kind]
    rows = await conn.execute(
        sa.select(col, sa.func.count())
        .where(col.is_not(None))
        .group_by(col)
        .order_by(sa.func.count().desc(), col)
    )
    return [n for n, _ in rows if key_of(kind, n) == key]


async def _checkpoints(conn, ids, lora: list[str]) -> list[dict[str, Any]]:
    """The checkpoints these images were made with, and the strengths of the
    LoRA of these names with each."""
    il = t.image_loras.c
    source: sa.FromClause = t.images
    strength: sa.ColumnElement = sa.literal(0)
    strengths: sa.ColumnElement = sa.literal(0)
    where = [_I._id.in_(ids), _I.gen_model.is_not(None)]
    if lora:
        source = t.images.join(t.image_loras, il.image_id == _I._id)
        strength, strengths = sa.func.sum(il.strength), sa.func.count(il.strength)
        where.append(il.name.in_(lora))
    out: dict[str, dict[str, Any]] = {}
    rows = await conn.execute(
        sa.select(
            _I.gen_model,
            sa.func.count(sa.distinct(_I._id)).label("n"),
            sa.func.sum(sa.case((_I.score > 0, 1), else_=0)).label("scored"),
            sa.func.sum(sa.case((_I.score > 0, _I.score), else_=0)).label("score"),
            strength.label("strength"),
            strengths.label("strengths"),
        )
        .select_from(source)
        .where(*where)
        .group_by(_I.gen_model)
        .order_by(sa.text("n DESC"), _I.gen_model)
    )
    for r in rows:
        row = out.setdefault(
            ckpt_key(r.gen_model),
            {
                "key": ckpt_key(r.gen_model),
                "name": model_stem(r.gen_model),
                "count": 0,
                "scored": 0,
                "total": 0,
                "strength": 0.0,
                "strengths": 0,
            },
        )
        row["count"] += r.n
        row["scored"] += r.scored
        row["total"] += r.score
        row["strength"] += r.strength or 0
        row["strengths"] += r.strengths
    ranked = sorted(out.values(), key=lambda r: (-r["count"], r["key"]))[:USES]
    return [
        {
            **{k: r[k] for k in ("key", "name", "count")},
            "strength": round(r["strength"] / r["strengths"], 2)
            if r["strengths"]
            else None,
            "scored": _scored(r["scored"], r["total"]),
        }
        for r in ranked
    ]


def _score_sums() -> tuple[sa.ColumnElement, sa.ColumnElement]:
    return (
        sa.func.count(sa.case((_I.score > 0, 1))).label("scored"),
        sa.func.sum(sa.case((_I.score > 0, _I.score))).label("score"),
    )


async def _sides(conn, ids, names: list[str]) -> dict[str, int]:
    """The images an embedding is in the positive and the negative prompt
    of."""
    em = t.image_embeddings.c
    rows = await conn.execute(
        sa.select(em.negative, sa.func.count(sa.distinct(em.image_id)))
        .where(em.image_id.in_(ids), em.name.in_(names))
        .group_by(em.negative)
    )
    by = {bool(negative): n for negative, n in rows}
    return {"positive": by.get(False, 0), "negative": by.get(True, 0)}


async def _strength(conn, ids, names: list[str]) -> dict[str, Any] | None:
    """The strength a LoRA is used at most, and the images at each."""
    il = t.image_loras.c
    s = sa.func.round(il.strength, 2).label("value")
    rows = (
        await conn.execute(
            sa.select(s, sa.func.count().label("n"), *_score_sums())
            .select_from(t.image_loras.join(t.images, _I._id == il.image_id))
            .where(il.image_id.in_(ids), il.name.in_(names), il.strength.is_not(None))
            .group_by(s)
            .order_by(s)
        )
    ).all()
    if not rows:
        return None
    return {
        "usual": max(rows, key=lambda r: r.n).value,
        "values": [
            {"value": r.value, "count": r.n, "scored": _scored(r.scored, r.score)}
            for r in rows
        ],
    }


async def _settings(conn, ids) -> dict[str, Any] | None:
    """The samplings used most, each together, by the user's own hand (a run
    picks its own): ``count`` of ``of`` images."""
    cols = [
        sa.func.json_extract(_I.gen, f"$.{k}").label(k)
        for k in ("sampler", "steps", "cfg")
    ]
    rows = (
        await conn.execute(
            sa.select(*cols, sa.func.count().label("n"), *_score_sums())
            .where(_I._id.in_(ids), not_run_image(_I._id), cols[1].is_not(None))
            .group_by(*cols)
            .order_by(sa.text("n DESC"), *cols)
        )
    ).all()
    of = sum(r.n for r in rows)
    if of < MIN_SETTINGS:
        return None
    return {
        "of": of,
        "rows": [
            {
                "sampler": r.sampler,
                "steps": r.steps,
                "cfg": r.cfg,
                "count": r.n,
                "scored": _scored(r.scored, r.score),
            }
            for i, r in enumerate(rows[:SETTINGS])
            if i == 0 or r.n >= MIN_SETTINGS_SHARE * of
        ],
    }


async def _findings(conn, key: str) -> list[dict[str, Any]]:
    """What the user picked in calibrations, the latest for each setting and
    workflow."""
    f = t.calibration_findings.c
    rows = await conn.execute(
        sa.select(f.workflow, f.setting, f.pick, f.created_at)
        .where(f.checkpoint == key)
        .order_by(f.created_at.desc())
    )
    out: dict[tuple[str, str], dict[str, Any]] = {}
    for r in rows:
        out.setdefault(
            (r.workflow, r.setting),
            {
                "workflow": r.workflow,
                "setting": r.setting,
                "value": (r.pick or {}).get("value"),
                "at": r.created_at,
            },
        )
    return list(out.values())


async def page(kind: Kind, name: str) -> dict[str, Any]:
    """Everything one's page shows. One the library has no
    image of answers with none: it may be installed all the same."""
    key = key_of(kind, name)
    cache = f"model-page:{kind}:{key}:{sensitivity_filter.max_level()}"
    built = await tag_index.cached("views", cache, lambda: _page(kind, key))
    if kind == "checkpoint":
        async with async_conn() as conn:
            # Written by no tag write, so never cached with the rest.
            return {**built, "findings": await _findings(conn, key)}
    return {**built, "findings": []}


async def _page(kind: Kind, key: str) -> dict[str, Any]:
    vocab = await tag_categories.load()
    _, page_of, _ = await character_pages.grouped()
    everywhere, total = await _library()
    async with async_conn() as conn:
        names: list[str] = []
        if kind == "workflow":
            made = made_by()
            mine = _I._id.in_(
                sa.select(made.c.image_id).where(made.c.generator_id == key)
            )
        elif kind == "family":
            sigs = await workflow_family.family_sigs(conn, key)
            mine = _I.gen_workflow_sig.in_(sigs)
        else:
            names = await _names(conn, kind, key)
            if kind == "checkpoint":
                mine = _I.gen_model.in_(names)
            else:
                uses = t.image_loras if kind == "lora" else t.image_embeddings
                mine = _I._id.in_(
                    sa.select(uses.c.image_id).where(uses.c.name.in_(names))
                )
        ids = sa.select(_I._id).where(visibility.visible(), mine)
        images, prompts, first, last, scored, score = (
            await conn.execute(
                sa.select(
                    sa.func.count(),
                    sa.func.count(sa.distinct(_PROMPT)),
                    sa.func.min(_I.mtime),
                    sa.func.max(_I.mtime),
                    sa.func.count(sa.case((_I.score > 0, 1))),
                    sa.func.sum(sa.case((_I.score > 0, _I.score))),
                ).where(visibility.visible(), mine)
            )
        ).one()
        here = await _by_tag(conn, ids)
        used = await tag_detail.made_with(conn, ids, _I._id.in_(ids))
        checkpoints = (
            []
            if kind == "checkpoint"
            else await _checkpoints(conn, ids, names if kind == "lora" else [])
        )
        sides = await _sides(conn, ids, names) if kind == "embedding" else None
        strength = await _strength(conn, ids, names) if kind == "lora" else None
        settings = await _settings(conn, ids)

    people: dict[str, int] = defaultdict(int)
    for tag, n in here.items():
        if tag in page_of:
            # A bare and a full name can share a prompt: the larger, not both.
            people[page_of[tag]] = max(people[page_of[tag]], n)
    seen = {
        tag: n
        for tag, n in here.items()
        if tag not in page_of
        and (not vocab.general or tag in vocab.general)
        and sensitivity_filter.allowed(tag)
    }
    return {
        "kind": kind,
        "key": key,
        # As most images spell it: what the gallery filters by.
        "name": names[0] if names else None,
        "images": images,
        "prompts": prompts,
        "first": first,
        "last": last,
        "scored": _scored(scored, score),
        "tags": distinctive(seen, prompts, everywhere, total)[:TAGS],
        "characters": [
            {"tag": tag, "prompts": n}
            for tag, n in sorted(people.items(), key=lambda x: (-x[1], x[0]))
        ][:CHARACTERS],
        "checkpoints": checkpoints,
        "strength": strength,
        "sides": sides,
        "settings": settings,
        "months": used["months"],
        "loras": [
            x for x in used["loras"] if kind != "lora" or model_stem(x["name"]) != key
        ],
        "embeddings": [
            x
            for x in used["embeddings"]
            if kind != "embedding" or model_stem(x["name"]) != key
        ],
        "workflows": used["workflows"],
    }
