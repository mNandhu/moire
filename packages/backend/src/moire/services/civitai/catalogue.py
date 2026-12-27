"""Browsing CivitAI: its models, one model's page and the images made with it.
What may show always follows the app's sensitivity filter."""

from __future__ import annotations

import asyncio
from typing import Any, Literal

from ..tags import sensitivity_filter
from . import client, links, shape

Sort = Literal["downloads", "rating", "newest"]
_SORT = {
    "downloads": "Most Downloaded",
    "rating": "Highest Rated",
    "newest": "Newest",
}
ImageSort = Literal["reactions", "newest"]
_IMAGE_SORT = {"reactions": "Most Reactions", "newest": "Newest"}
PAGE = 30
#: A page the filter leaves short is topped up from this many more.
MORE_PAGES = 3
MAX_VERSIONS = 40


def _mask() -> int:
    return shape.mask_for(sensitivity_filter.max_level())


async def models(
    kind: str,
    base: str | None = None,
    query: str | None = None,
    sort: Sort = "downloads",
    cursor: str | None = None,
) -> dict[str, Any]:
    """A page of models: ``items``, and the ``cursor`` of the next one."""
    mask, have = _mask(), await links.have()
    bases = shape.BASES.get(base, (base,)) if base else ()
    query = (query or "").strip() or None
    items: list[dict[str, Any]] = []
    for _ in range(MORE_PAGES):
        page = await client.get(
            "/models",
            limit=PAGE,
            types=list(shape.TYPES[kind]),
            baseModels=list(bases) or None,
            query=query,
            sort=_SORT[sort],
            nsfw="true" if sensitivity_filter.max_level() is None else "false",
            cursor=cursor,
        )
        for m in page.get("items") or []:
            if not sensitivity_filter.text_allowed(m.get("name")):
                continue
            tile = shape.tile(m, mask, bases, have)
            # One with nothing to show is only worth it when looked for.
            if tile and (tile["cover"] or query):
                items.append(tile)
        cursor = (page.get("metadata") or {}).get("nextCursor")
        cursor = str(cursor) if cursor else None
        if not cursor or len(items) >= PAGE // 2:
            break
    return {"items": items, "cursor": cursor}


async def model(model_id: int) -> dict[str, Any]:
    m = await client.get(f"/models/{model_id}")
    return shape.model(m, _mask(), await links.have())


async def images(
    version_id: int, sort: ImageSort = "reactions", cursor: str | None = None
) -> dict[str, Any]:
    """The images people made with a version."""
    mask = _mask()
    page = await client.get(
        "/images",
        modelVersionId=version_id,
        limit=60,
        sort=_IMAGE_SORT[sort],
        browsingLevel=mask,
        withMeta="true",
        cursor=cursor,
    )

    def hidden(text: str | None) -> list[list[int]]:
        return sensitivity_filter.hidden_prompt_spans(text, "a1111")

    following = (page.get("metadata") or {}).get("nextCursor")
    return {
        "items": [
            x for i in page.get("items") or [] if (x := shape.image(i, mask, hidden))
        ],
        "cursor": str(following) if following else None,
    }


async def versions(ids: list[int]) -> dict[str, dict[str, Any]]:
    """What these versions are, for an image that names them by id; those
    CivitAI no longer has are left out."""
    have = await links.have()

    async def one(vid: int) -> tuple[int, dict[str, Any] | None]:
        try:
            return vid, await client.get(f"/model-versions/{vid}")
        except client.CivitaiError as e:
            if e.status != 404:
                raise
            return vid, None

    found = await asyncio.gather(*(one(v) for v in dict.fromkeys(ids)))
    out: dict[str, dict[str, Any]] = {}
    for vid, v in found:
        if v is None:
            continue
        m = v.get("model") or {}
        said = shape.version(v, 0, have)
        cover = next(iter(shape.pictures(v.get("images"), _mask())), None)
        out[str(vid)] = {
            "model_id": v.get("modelId"),
            "kind": shape.kind_of(m.get("type")),
            "name": m.get("name") or "",
            "version": v.get("name") or "",
            "thumb": cover and cover["thumb"],
            "original": (shape.main_file(v) or {}).get("name"),
            **{k: said[k] for k in ("base", "size", "words", "file", "save_as")},
        }
    return out
