"""The user's library as the conversation's model sees it: a search over the
gallery feed (:func:`find_images`) by a query in the gallery's own search
language, a minimum score and an order, with a few lines on each image found.

The feed applies visibility itself: quarantined images and those above the
sensitivity filter never come back, and a prompt's words over the filter are
left out of what the model reads.
"""

from __future__ import annotations

from typing import Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from ..images import feed
from .vocab import prompt_pieces
from ..tags import sensitivity_filter

#: The orders the model may ask for, onto the feed's.
SORTS = {"best": "top", "newest": "newest", "oldest": "oldest", "random": "shuffle"}
LIMIT = 6

#: The gallery's search language (services/images/query.py), as the model
#: is told it. Scope kinds (library, model, workflow) are left out: the
#: feed takes them as filter fields, not query terms.
QUERY_HELP = (
    "A search in the gallery's query language. Terms side by side must all "
    "match (AND); OR between alternatives; -term or NOT term excludes; "
    '(brackets) group; "quotes" keep a value literal. A bare term is a '
    "Danbooru tag (blue_eyes); a * in it is a pattern (hair_*). Prefixed terms: "
    "character:furina_(genshin_impact), lora:name, embedding:name, "
    'outfit:name, file:name, in-prompt:"words in the prompt", ai:tag '
    "(the tagger saw it), drawn:tag (it is in the picture), prompt:tag (the "
    "prompt asked for it), manual:tag, level:general|sensitive|questionable|"
    "explicit|unknown (the image's content level). Example: "
    "hat (level:questionable OR level:explicit) -smile"
)

SPEC: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "find_images",
        "description": (
            "Search the user's own image library: for 'one of my best images', "
            "'my latest Furina picture', something to remake. Returns image ids "
            "with their score (0-5 stars), size and prompt. Show the ones you "
            "mean by listing their ids in show. A query that doesn't parse "
            "comes back as an error to fix."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "maxLength": 500,
                    "description": QUERY_HELP,
                },
                "sort": {"type": "string", "enum": list(SORTS)},
                "min_score": {"type": "integer", "minimum": 0, "maximum": 5},
            },
            "required": ["sort"],
        },
    },
}

#: The same search as one field of a JSON answer (the edit path has no tools).
FIELD: dict[str, Any] = {
    "type": "object",
    "properties": SPEC["function"]["parameters"]["properties"],
}


def described(args: dict[str, Any]) -> str:
    """The search as the chat shows it: "Searched your library · hat -smile ·
    best · 4+ stars"."""
    parts = [
        str(args.get("query") or "").strip()[:120],
        str(args.get("sort") or "best"),
        f"{args['min_score']}+ stars" if type(args.get("min_score")) is int else "",
    ]
    shown = [p for p in parts if p and sensitivity_filter.text_allowed(p)]
    return " · ".join(["Searched your library", *shown])


def outcome(result: dict[str, Any]) -> str:
    """The search's result for the chat: "3 images · 5, 5, 4 stars"."""
    images = result.get("images") or []
    if not images:
        return str(result.get("error") or "Nothing matched")
    scores = ", ".join(str(int(im["score"] or 0)) for im in images)
    return f"{len(images)} image{'s' if len(images) > 1 else ''} · {scores} stars"


def _quoted(v: str) -> str:
    return '"' + v.replace('"', "") + '"'


def _filter(args: dict[str, Any]) -> feed.FeedFilter:
    score = args.get("min_score")
    return feed.FeedFilter(
        q=str(args.get("query") or "").strip()[:500] or None,
        sort=SORTS.get(str(args.get("sort") or ""), "top"),
        min_score=score if type(score) is int and 0 < score <= 5 else None,
    )


def _prompt(text: str | None) -> str:
    """The prompt's words the filter allows, shortened for the model."""
    words = [
        name
        for name, _kind, _w in prompt_pieces(text or "")
        if sensitivity_filter.text_allowed(name)
    ]
    out = ", ".join(words)
    return out[:400] + ("…" if len(out) > 400 else "")


async def find_images(args: dict[str, Any]) -> dict[str, Any]:
    """Up to :data:`LIMIT` images matching ``args`` (the tool's arguments),
    or an error the model can read and correct."""
    try:
        f = _filter(args)
        rows, _ = await feed.list_feed(f, cursor=None, limit=LIMIT, offset=0)
    except feed.FeedFilterError as e:
        return {"error": str(e)}
    if not rows:
        return {"images": [], "note": "Nothing matches; try fewer tags."}
    ids = [r["_id"] for r in rows]
    async with async_conn() as conn:
        prompts = dict(
            (
                await conn.execute(
                    sa.select(t.images.c._id, t.images.c.gen_prompt).where(
                        t.images.c._id.in_(ids)
                    )
                )
            ).all()
        )
    return {
        "images": [
            {
                "id": r["_id"],
                "score": r.get("score"),
                "size": f"{r.get('width')}x{r.get('height')}",
                "prompt": _prompt(prompts.get(r["_id"])),
            }
            for r in rows
        ]
    }
