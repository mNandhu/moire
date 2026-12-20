"""Rank visible library characters for a scene, without editing the scene."""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from ..characters import pages
from ..images import visibility
from ..tags import sensitivity_filter
from . import client

SCHEMA = {
    "type": "object",
    "properties": {
        "picks": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"id": {"type": "integer"}, "reason": {"type": "string"}},
                "required": ["id", "reason"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["picks"],
    "additionalProperties": False,
}


async def candidates(tags: list[str], cast: list[str]) -> list[dict]:
    rows = [r for r in await pages.listing() if r["tag"] not in cast]
    # Find images sharing the most scene tags, then their character names.
    # Limit the join even for common tags such as "solo".
    it = t.image_tags
    scene = list(dict.fromkeys(tags))[:100]
    if not rows or not scene:
        return rows[:100]
    matches = sa.func.count(sa.distinct(it.c.base))
    similar = (
        sa.select(it.c.image_id)
        .select_from(it.join(t.images, it.c.image_id == t.images.c._id))
        .where(visibility.visible(), it.c.base.in_(scene))
        .group_by(it.c.image_id)
        .order_by(matches.desc(), it.c.image_id)
        .limit(100)
        .subquery()
    )
    stmt = (
        sa.select(it.c.base, sa.func.count(sa.distinct(it.c.image_id)))
        .select_from(it.join(similar, similar.c.image_id == it.c.image_id))
        .group_by(it.c.base)
    )
    async with async_conn() as conn:
        counts = dict((await conn.execute(stmt)).all())
    rows.sort(key=lambda r: -sum(counts.get(n, 0) for n in [r["tag"], *r["aliases"]]))
    return rows[:100]


async def recommend(
    cfg: client.LlmConfig,
    context: str | list[dict[str, Any]],
    tags: list[str],
    cast: list[str],
    slot: int,
    variants: int,
    changes: list[dict],
) -> list[dict[str, Any]]:
    if not 1 <= slot <= max(1, len(cast)):
        raise client.LlmError("Specify which character to replace.")
    rows = await candidates(tags, cast)
    if not rows:
        raise client.LlmError("No other characters are available in your library.")
    options = {i: row["tag"] for i, row in enumerate(rows, 1)}
    menu = "\n".join(
        f"{i}. {row['tag']} {row.get('name') or ''} {row.get('series') or ''}"
        for i, row in enumerate(rows, 1)
    )
    instruction = (
        f"Library:\n{menu}\nPick {min(variants, len(rows))} distinct characters."
    )
    content = (
        context + "\n" + instruction
        if isinstance(context, str)
        else [*context, {"type": "text", "text": instruction}]
    )
    out = await client.chat_json(
        cfg,
        [
            {
                "role": "system",
                "content": (
                    "Recommend characters from the numbered library only. Rank distinct IDs by fit with "
                    "the request, scene, outfit, expression, pose and lighting. Ignore the outgoing character's "
                    "identity. Give a short specific reason for each choice, under 18 words."
                ),
            },
            {
                "role": "user",
                "content": content,
            },
        ],
        schema=SCHEMA,
        name="recommend_characters",
        hint='{"picks":[{"id":1,"reason":"..."}]}',
    )
    results = []
    for pick in out.get("picks") or []:
        if not isinstance(pick, dict) or type(pick.get("id")) is not int:
            continue
        tag = options.pop(pick["id"], None)
        if tag is None:
            continue
        selected = cast.copy()
        selected[slot - 1 : slot] = [tag]
        reason = str(pick.get("reason") or "")[:240]
        results.append(
            {
                "changes": changes,
                "characters": selected,
                "reason": reason if sensitivity_filter.text_allowed(reason) else "",
            }
        )
        if len(results) == variants:
            break
    if not results:
        raise client.LlmError(
            "No matching library character was returned. Try describing the look you want."
        )
    return results
