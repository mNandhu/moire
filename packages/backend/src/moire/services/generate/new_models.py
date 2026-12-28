"""The models Moiré downloaded lately that nothing was made with yet."""

from __future__ import annotations

import time

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncConnection

from ...database import schema as t
from ..metadata.model_names import key_of

#: How long one stays new unused.
NEW_S = 14 * 24 * 3600

_USED_BY = {
    "checkpoint": t.images.c.gen_model,
    "lora": t.image_loras.c.name,
    "embedding": t.image_embeddings.c.name,
}


async def new(conn: AsyncConnection) -> set[tuple[str, str]]:
    """(kind, key) of each."""
    d = t.model_downloads.c
    found = {
        (kind, key_of(kind, name))
        for kind, name in await conn.execute(
            sa.select(d.kind, d.name).where(
                d.state == "done", d.finished_at > time.time() - NEW_S
            )
        )
    }
    for kind in {k for k, _ in found}:
        used = _USED_BY[kind]
        names = await conn.scalars(sa.select(used).where(used.is_not(None)).distinct())
        found -= {(kind, key_of(kind, n)) for n in names}
    return found
