"""The user's library as the conversation's model sees it: a search over the
gallery feed (:func:`find_images`) by a query in the gallery's own search
language, a minimum score and an order, with a few lines on each image found.

The feed applies visibility itself: quarantined images and those above the
sensitivity filter never come back, and a prompt's words over the filter are
left out of what the model reads. What a private turn made is never told of,
and scores only go where the user's taste may (:func:`.auto.tells_scores`).
"""

from __future__ import annotations

from dataclasses import replace
from typing import Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from ..images import feed
from ..metadata.prompt_parse import prompt_pieces
from ..tags import sensitivity_filter

#: The orders the model may ask for, onto the feed's.
SORTS = {"best": "top", "newest": "newest", "oldest": "oldest", "random": "shuffle"}
LIMIT = 6
#: How many of the search's top-rated images, and of its lower-rated ones,
#: :func:`patterns` reads (each group on its own).
POOL = 300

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
            "with their score (0-5 stars), size and prompt, and what sets the "
            "search's 4-5 star images apart from the rest (patterns). Show the "
            "ones you mean by listing their ids in show. A query that doesn't "
            "parse comes back as an error to fix."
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

#: The same search as one field of a JSON answer (the edit path has no
#: tools), left out when there is nothing to search.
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
    found = f"{len(images)} image{'s' if len(images) > 1 else ''}"
    if "score" not in images[0]:
        return found
    scores = ", ".join(str(int(im["score"] or 0)) for im in images)
    return f"{found} · {scores} stars"


def _filter(args: dict[str, Any]) -> feed.FeedFilter:
    score = args.get("min_score")
    return feed.FeedFilter(
        q=str(args.get("query") or "").strip()[:500] or None,
        sort=SORTS.get(str(args.get("sort") or ""), "top"),
        min_score=score if type(score) is int and 0 < score <= 5 else None,
        no_private=True,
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
    from . import auto  # after feedback, which reads the writer's grounding

    scored = await auto.tells_scores()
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
    out: dict[str, Any] = {
        "images": [
            {
                "id": r["_id"],
                **({"score": r.get("score")} if scored else {}),
                "size": f"{r.get('width')}x{r.get('height')}",
                "prompt": _prompt(prompts.get(r["_id"])),
            }
            for r in rows
        ]
    }
    if scored and (found := await patterns(f)):
        out["patterns"] = found
    return out


async def patterns(f: feed.FeedFilter, top: int = 10) -> dict[str, Any] | None:
    """What the search's top-rated images (4-5 stars) show more and less often
    than its other rated ones, by what the tagger saw in them: "outdoors 9/12
    vs 3/20". Each group sampled on its own, up to :data:`POOL` each (a big
    collection's best would otherwise fill the whole sample); None with too
    few on either side to compare (3 each)."""
    low = f.min_score or 1

    async def ids(lo: int, hi: int | None) -> set[str]:
        if hi is not None and hi < lo:
            return set()
        band = replace(f, sort="shuffle", min_score=lo, max_score=hi)
        rows, _ = await feed.list_feed(band, cursor=None, limit=POOL, offset=0)
        return {r["_id"] for r in rows}

    best = await ids(max(low, 4), None)
    rest = await ids(low, 3)
    if len(best) < 3 or len(rest) < 3:
        return None
    seen: dict[str, list[int]] = {}
    async with async_conn() as conn:
        result = await conn.execute(
            sa.select(t.image_tags.c.image_id, t.image_tags.c.tag).where(
                t.image_tags.c.image_id.in_([*best, *rest]),
                ~t.image_tags.c.tag.contains(":"),
            )
        )
        for image_id, tag in result:
            counts = seen.setdefault(tag, [0, 0])
            counts[0 if image_id in best else 1] += 1
    lift = sorted(
        (
            (b / len(best) - r / len(rest), tag, b, r)
            for tag, (b, r) in seen.items()
            if b + r >= 3 and sensitivity_filter.allowed(tag)
        ),
        key=lambda x: (-abs(x[0]), x[1]),
    )

    def line(x: tuple[float, str, int, int]) -> str:
        return f"{x[1]} {x[2]}/{len(best)} vs {x[3]}/{len(rest)}"

    return {
        "top_rated": len(best),
        "rated_lower": len(rest),
        "more_in_top_rated": [line(x) for x in lift if x[0] >= 0.15][:top],
        "less_in_top_rated": [line(x) for x in lift if x[0] <= -0.15][: top // 2],
    }
