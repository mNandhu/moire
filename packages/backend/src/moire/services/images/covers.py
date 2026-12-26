"""The best images of each of some group (a model, a workflow), to stand for
it as a picture: never a quarantined one, nor one the sensitivity filter
hides."""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncConnection

from ...database import schema as t
from . import visibility

_I = t.images.c


def landscape() -> sa.ColumnElement:
    """Whether an image is wider than tall; one of unknown size isn't."""
    return sa.func.coalesce(_I.width > _I.height, sa.false())


async def best(
    conn: AsyncConnection, name: sa.ColumnElement, source: sa.FromClause, limit: int = 1
) -> dict[Any, list[str]]:
    """Up to ``limit`` image ids for each value of ``name``, best first: the
    highest Score, the newest among equals. Every landscape one comes after
    the rest, as a cover is shown upright.
    ``source`` is, or joins, ``images``."""
    rows = (
        sa.select(
            name.label("name"),
            _I._id.label("id"),
            sa.func.coalesce(_I.score, 0).label("score"),
            _I.mtime.label("mtime"),
            landscape().label("landscape"),
        )
        .select_from(source)
        .where(name.is_not(None), visibility.visible())
        # One image can carry a name twice (an embedding on both prompt sides).
        .distinct()
        .subquery()
    )
    ranked = sa.select(
        rows.c.name,
        rows.c.id,
        sa.func.row_number()
        .over(
            partition_by=rows.c.name,
            order_by=(
                rows.c.landscape,
                rows.c.score.desc(),
                rows.c.mtime.desc(),
                rows.c.id.desc(),
            ),
        )
        .label("rank"),
    ).subquery()
    out: dict[Any, list[str]] = {}
    for n, i in await conn.execute(
        sa.select(ranked.c.name, ranked.c.id)
        .where(ranked.c.rank <= limit)
        .order_by(ranked.c.name, ranked.c.rank)
    ):
        out.setdefault(n, []).append(i)
    return out
