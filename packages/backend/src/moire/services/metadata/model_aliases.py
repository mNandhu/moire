"""The old names of model files renamed since (``model_aliases``), as
deriving an image reads them (:data:`model_names.Renamed`).
Written by services/generate/model_renames.py."""

from __future__ import annotations

import sqlalchemy as sa

from ...database import schema as t
from .model_names import Renamed

_A = t.model_aliases
_ALL = sa.select(_A.c.kind, _A.c.key, _A.c.stem, _A.c.until)


def _by_kind(rows) -> Renamed:
    out: Renamed = {}
    for r in rows:
        out.setdefault(r.kind, {})[r.key] = (r.stem, r.until)
    return out


def load_sync(conn) -> Renamed:
    return _by_kind(conn.execute(_ALL))


async def load(conn) -> Renamed:
    return _by_kind(await conn.execute(_ALL))
