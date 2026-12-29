from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field
import asyncio

from ..services.library import thumb_version
from ..services.tags import detail as tag_panel
from ._utils import validate_tags
from ..services.tags.names import unescape_parens
from ..models.responses import TagCount, documents
from ..services.characters import pages as characters
from ..services.characters import merge as character_merge
from ..services.characters import picture as character_picture
from ..services.library import storage_fs
from ..services.ai import face_detect
from ..services.images import feed as image_feed
from ..services.tags import (
    image_tags,
    sensitivity_filter,
    kinds as tag_kinds,
    browse as tag_browse,
    covers as tag_covers,
    rename as tag_rename,
    settings as tag_settings,
    views as tag_views,
)

router = APIRouter()


class TagThumbnailSet(BaseModel):
    image_id: str
    # A character's avatar framing on this image ([x, y] or [x, y, size],
    # as the character page's ``focus``); a pin without one clears it.
    focus: list[float] | None = None


@router.get("", **documents(list[TagCount]))
async def list_tags(
    include_manual: bool = False,
    include_prompt: bool = False,
    merge_sources: bool = False,
):
    # Plain JSON rows: JSONResponse skips jsonable_encoder's walk.
    return JSONResponse(
        await tag_browse.list_tags(
            include_manual=include_manual,
            include_prompt=include_prompt,
            merge_sources=merge_sources,
        )
    )


class TagSettingsPatch(BaseModel):
    boilerplate: list[str]


@router.get("/attire")
async def get_attire_groups():
    """``tag -> attire group`` (headwear, accessories, ...) for every attire
    tag the app knows of: outfit chips are labelled by it, and the attire
    autocomplete ranks by it. Changes with the library's tags."""
    return JSONResponse(await tag_views.shown_attire())


@router.get("/facets")
async def get_tag_facets():
    """``tag -> facet`` (look, outfit, pose, scene, framing) for every listed
    tag that has one, plus the library's own tags that :func:`attire.facet_of`
    places: the image view tints tags by it."""
    return JSONResponse(await tag_views.shown_facets())


@router.get("/groups")
async def get_tag_groups():
    """``tags``: ``tag -> group`` (attire, headwear, posture, ...) for the
    library's tags; ``categories``: each of those groups' top-level category.
    The group pages list a group's tags from it. Built with the attire and
    facet maps, kept until a tag write."""
    return JSONResponse(await tag_views.shown_groups())


class PlaceBody(BaseModel):
    names: list[str] = Field(max_length=1000)


@router.post("/place")
async def place_tags(body: PlaceBody):
    """Where each prompt tag goes on Generate's prompt board, with what the
    tag lists know of it (group, Danbooru posts, the tag an alias stands
    for). ``list``: whether Danbooru's list is in; until it is, no name is
    called unknown. ``fetching``: it is being downloaded."""
    return JSONResponse(await tag_views.place(body.names))


@router.get("/board")
async def board_offers():
    """``section -> [[tag, posts], ...]``: what each prompt-board section can
    suggest, the library's tags among them. Changes with the library's tags
    and when Danbooru's list arrives."""
    return JSONResponse(await tag_views.shown_board_offers())


@router.get("/settings")
async def get_tag_settings():
    """The boilerplate list (and the built-in defaults, for a reset)."""
    return await tag_settings.get_tag_settings()


@router.post("/settings")
async def set_tag_settings(patch: TagSettingsPatch):
    try:
        return await tag_settings.set_boilerplate(patch.boilerplate)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@router.get("/descriptions")
async def descriptions():
    """``tag -> one-sentence description`` for the tagger's general tags (a
    shipped file), and their Danbooru aliases when that list is already in
    (this never starts its download: the prompt board does)."""
    return JSONResponse(await tag_views.shown_descriptions())


@router.get("/danbooru-aliases")
async def danbooru_aliases():
    """``tag -> [alias, ...]``: Danbooru's aliases of the library's tags, for
    tag suggestions (an alias typed offers its tag). Empty until Danbooru's
    list is in; this never starts its download."""
    return JSONResponse(await tag_views.shown_aliases())


@router.get("/samples")
async def tag_samples(
    tags: list[str] = Query(default=[]),
    per: int = Query(default=4, ge=1, le=6),
):
    """Up to `per` distinct images per tag (a stable per-tag pick) for the mosaic
    cards. Bounded (caller passes only the visible tags) and cached."""
    if not tags:
        return {}
    if len(tags) > 200:
        raise HTTPException(status_code=422, detail="too many tags (max 200)")
    # Keyed by what the caller asked for; looked up by the canonical spelling.
    # A tag the sensitivity filter hides has no samples.
    tags = tag_views.shown_names(validate_tags(tags, max_count=200))
    results = await asyncio.gather(
        *[tag_covers.samples_for_tag(tag_kinds.canonical_tag(tag), per) for tag in tags]
    )
    thumbs = await thumb_version.urls(row["_id"] for got in results for row in got)
    return {
        tag: [{**row, "thumb_url": thumbs[row["_id"]]} for row in samples]
        for tag, samples in zip(tags, results)
    }


def _name(tag: str) -> str:
    """The tag a route names (query or path), as its covers and pages key
    it: validated, any source prefix dropped. For routes that change it."""
    return tag_covers.pin_key(validate_tags([tag])[0])


def _base(tag: str) -> str:
    """:func:`_name`, for routes that show a tag: one the sensitivity filter
    hides reads as unknown."""
    base = _name(tag)
    if not sensitivity_filter.allowed(base):
        raise HTTPException(status_code=404, detail="No image has this tag")
    return base


def _source(source: str) -> str:
    if source not in tag_browse.SOURCES:
        raise HTTPException(status_code=422, detail=f"unknown source {source!r}")
    return source


@router.get("/browse")
async def browse_tags(source: str = "all"):
    """The Tags page list: one entry per tag name, its sources merged."""
    rows = await tag_browse.browse(_source(source))
    focus = await tag_covers.all_focus()
    thumbs = await thumb_version.urls(row["thumb_image_id"] for row in rows)
    return JSONResponse(
        [
            {
                **row,
                "thumb_url": thumbs.get(row["thumb_image_id"]),
                "focus": tag_covers.for_cover(
                    focus.get(row["tag"]), row["thumb_image_id"]
                ),
            }
            for row in rows
        ]
    )


@router.get("/characters")
async def list_characters():
    """The characters in the library, most images first, each with its other
    names and cover: what the image view shows as the people in a picture.
    ``thumb_image_id`` lets it tell whether the open image is the avatar."""
    rows = await characters.listing()
    thumbs = await thumb_version.urls(r["thumb_image_id"] for r in rows)
    # One with no image shows the picture they were made from.
    return [
        {**r, "thumb_url": thumbs.get(r["thumb_image_id"] or "", r.get("thumb_url"))}
        for r in rows
    ]


@router.get("/characters/made")
async def characters_made(
    since: float = Query(...),
    until: float | None = Query(default=None),
    limit: int = Query(default=12, ge=1, le=100),
    ids: int = Query(default=0),
):
    """Who the images made from ``since`` to before ``until`` (epoch seconds,
    by file mtime) show, most images first: ``[{tag, count}]``, each tag a
    character page's key, with ``ids=1`` its ``image_ids`` too. Overview's
    session titles and its month of characters."""
    if until is not None and until <= since:
        raise HTTPException(status_code=422, detail="until must be after since")
    return await characters.made_between(since, until, limit, with_ids=ids == 1)


@router.get("/character")
async def character_page(base: str = Depends(_base)):
    """A character page, by any of the character's names. Any other tag gets
    the same page (the tag page), its focus being the cover's framing."""
    got = await characters.page(base)
    if got is None:
        raise HTTPException(status_code=404, detail="No image has this tag")
    cover = got["cover"]
    if got["category"] != "character" and not got.get("made"):
        # A plain tag's page: its cover's framing lives in tag_covers, set
        # for the image that is the cover.
        got["focus"] = await tag_covers.get_focus(got["tag"], cover)
    thumbs = await thumb_version.urls([cover, *(b["image_id"] for b in got["best"])])
    return {
        **got,
        "thumb_url": thumbs.get(cover or "", got.get("thumb_url")),
        "best": [{**b, "thumb_url": thumbs[b["image_id"]]} for b in got["best"]],
    }


@router.patch("/character")
async def update_character(tag: str, patch: dict):
    """Set what the user decides for a character: shown name and series, the
    avatar's focus point, a colour, or whether the tag is a character at all.
    An empty value clears a field."""
    try:
        return await characters.update(validate_tags([tag])[0], patch)
    except characters.CharacterError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e


@router.post("/characters")
async def create_character(body: dict):
    """Make a character by hand: a tag (the tagger's name for them, or any),
    with an optional name, series and colour. It has a page and a recipe
    before any image has the tag. ``also``: other character tags that are
    theirs too (an outfit's), merged into it, images of them or not."""
    # A name copied out of a prompt (``yuzuriha_\\(jigokuraku\\)``) keeps
    # its paren escapes, which no image's tag has.
    raw = unescape_parens(str(body.get("tag") or "")).strip()
    if not raw:
        raise HTTPException(status_code=422, detail="tag is required")
    # Lower case, as the tagger writes characters, so images match it.
    tag = _name(raw).lower()
    patch = {k: body[k] for k in ("name", "series", "color") if k in body}
    also = body.get("also") or []
    if not isinstance(also, list) or not all(isinstance(x, str) for x in also):
        raise HTTPException(status_code=422, detail="also must be a list of tags")
    try:
        adopted = await character_merge.names_to_adopt(
            tag, [_name(unescape_parens(x)).lower() for x in also]
        )
        made = await characters.create(tag, patch)
        await character_merge.adopt(made["tag"], adopted)
        return made
    except character_merge.MergeError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except characters.Taken as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except characters.CharacterError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e


class CharacterPicture(BaseModel):
    # What `/ai/tag-image` called the picture it read.
    picture: str


@router.put("/character/picture")
async def set_character_picture(body: CharacterPicture, base: str = Depends(_name)):
    """Make a picture the tagger read a character's avatar while they have no
    image of their own."""
    tag, *_ = await characters.names_of(base.lower())
    if not await character_picture.save(tag, body.picture):
        raise HTTPException(status_code=404, detail="The picture is no longer held")
    return {"ok": True}


@router.api_route("/character-pictures/{picture}", methods=["GET", "HEAD"])
async def get_character_picture(picture: str):
    """A character's own picture (HEAD: the same headers, no body)."""
    path = storage_fs.character_picture_path(picture) if picture.isalnum() else None
    if path is None:
        raise HTTPException(status_code=404, detail="Picture not found")
    # A new picture gets a new id, so one never changes under its URL.
    return FileResponse(
        path,
        media_type="image/webp",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


class CharacterMerge(BaseModel):
    tag: str
    into: str


class CharacterUnmerge(BaseModel):
    tag: str


@router.post("/characters/merge")
async def merge_character(body: CharacterMerge, dry_run: bool = False):
    """Merge a character's page into another's: its names become the other's
    aliases, every image along. With ``dry_run``, only the counts."""
    tag, into = _name(body.tag), _name(body.into)
    try:
        if dry_run:
            return await character_merge.preview(tag, into)
        return await character_merge.merge(tag, into)
    except character_merge.MergeError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e


@router.post("/characters/unmerge")
async def unmerge_character(body: CharacterUnmerge):
    """Undo a merge: the page is its own again."""
    try:
        return await character_merge.unmerge(_name(body.tag))
    except character_merge.MergeError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e


@router.post("/characters/make-main")
async def make_main_character(body: CharacterUnmerge):
    """Turn a merge round: the merged page becomes the main one."""
    try:
        return await character_merge.make_main(_name(body.tag))
    except character_merge.MergeError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e


@router.delete("/character")
async def delete_character(base: str = Depends(_name)):
    """Forget a character made by hand, while no image has its tag."""
    if not await characters.remove_made(base.lower()):
        raise HTTPException(
            status_code=409, detail="Only a character with no images can be deleted"
        )
    return {"ok": True}


@router.get("/detail")
async def tag_detail(source: str = "all", base: str = Depends(_base)):
    """The Tags page panel for one tag, by name (any spelling or prefix)."""
    got = await tag_panel.detail(base, _source(source))
    if got is None:
        raise HTTPException(status_code=404, detail="No image has this tag")
    cover = await tag_covers.cover_of(base)
    thumbs = await thumb_version.urls([got["thumb_image_id"], cover])
    return {
        **got,
        "thumb_url": thumbs.get(got["thumb_image_id"] or ""),
        "cover_image_id": cover,
        "cover_url": thumbs.get(cover or ""),
        "aspect": await tag_covers.aspect_of(cover),
        "focus": await tag_covers.get_focus(base, cover),
    }


@router.put("/focus")
async def set_tag_focus(body: dict, base: str = Depends(_name)):
    """Centre a tag's cover on a point (``focus_x``, ``focus_y``, 0..1);
    empty values clear it. The point belongs to the cover it was set on."""
    try:
        point = tag_covers.clean(body.get("focus_x"), body.get("focus_y"))
    except tag_covers.FocusError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    cover = await tag_covers.cover_of(base)
    if cover is None:
        raise HTTPException(status_code=404, detail="No image has this tag")
    return {"tag": base, "focus": await tag_covers.put_focus(base, point, cover)}


@router.post("/thumbnail/{tag:path}")
async def set_tag_thumbnail(body: TagThumbnailSet, base: str = Depends(_name)):
    """Pin a tag's cover. Keyed by the tag's name, so it shows whichever
    sources found the tag; the image must carry it from one of them."""
    # A character's avatar may come from an image under any of its names,
    # and is kept under the name its page uses.
    key, names, is_character = await characters.names_of(base)
    tag = key
    focus = body.focus or []
    if focus and len(focus) not in (2, 3):
        raise HTTPException(status_code=422, detail="focus is [x, y] or [x, y, size]")
    framing = dict(zip(("focus_x", "focus_y", "focus_size"), focus))
    framing = {k: framing.get(k) for k in ("focus_x", "focus_y", "focus_size")}
    if is_character:
        try:
            characters.clean(framing)  # checked before the pin moves
        except characters.CharacterError as e:
            raise HTTPException(status_code=422, detail=str(e)) from e
    image_id = await tag_covers.set_pin(tag, names, body.image_id)
    if image_id is None:
        raise HTTPException(status_code=404, detail="Image not found for tag thumbnail")
    if is_character:
        # The framing belonged to the old avatar image.
        await characters.update(tag, framing)
        await face_detect.detect_now(image_id)  # the new avatar crops at once
    return {"tag": tag, "thumb_image_id": image_id}


@router.delete("/thumbnail/{tag:path}")
async def clear_tag_thumbnail(base: str = Depends(_name)):
    tag, _, is_character = await characters.names_of(base)
    await tag_covers.clear_pin(tag)
    if is_character:
        # The framing belonged to the pinned image, not the next pick.
        await characters.update(
            tag, {"focus_x": None, "focus_y": None, "focus_size": None}
        )
    return {"tag": tag, "cleared": True}


@router.post("/apply/{image_id:path}")
async def apply_tags(image_id: str, tags: list[str]):
    cleaned = validate_tags(tags)
    await image_tags.apply_manual(image_id, cleaned)
    return {
        "image_id": image_id,
        "added": [tag_kinds.canonical_tag(tag_kinds.to_manual(tag)) for tag in cleaned],
    }


@router.post("/remove/{image_id:path}")
async def remove_tags(image_id: str, tags: list[str]):
    tags = validate_tags(tags)
    await image_tags.remove_tags(image_id, tags)
    return {
        "image_id": image_id,
        "removed": [tag_kinds.canonical_tag(tag) for tag in tags],
    }


class BulkManualTags(BaseModel):
    image_ids: list[str]
    add: list[str] = []
    remove: list[str] = []


@router.post("/bulk")
async def bulk_manual_tags(body: BulkManualTags):
    """Add/remove manual tags (bare names) on a selection, in chunks: a
    failure part-way keeps the chunks before it and says how far it got."""
    if not body.image_ids:
        raise HTTPException(status_code=422, detail="image_ids must not be empty")
    if len(body.image_ids) > image_feed.SELECT_ALL_CAP:
        raise HTTPException(
            status_code=422,
            detail=f"too many images (max {image_feed.SELECT_ALL_CAP})",
        )
    add = validate_tags(body.add) if body.add else []
    remove = validate_tags(body.remove) if body.remove else []
    if not add and not remove:
        raise HTTPException(status_code=422, detail="nothing to add or remove")
    try:
        matched, modified = await image_tags.bulk_manual(
            body.image_ids, add=add, remove=remove
        )
    except image_tags.BulkEditStopped as e:
        raise HTTPException(
            status_code=500,
            detail=f"Stopped after {e.done:,} of {e.total:,} images; "
            "run it again to finish",
        ) from e
    return {"matched": matched, "modified": modified}


class TagRename(BaseModel):
    tag: str
    to: str


@router.post("/rename")
async def rename_tag(body: TagRename):
    """Rename a manual tag, or merge a prompt tag via a stored rule. Merging is
    renaming onto an existing name. AI tags are refused (see tag_rename)."""
    tag, to = validate_tags([body.tag, body.to], max_count=2)
    try:
        return await tag_rename.rename_tag(tag, to)
    except tag_rename.RenameError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


# Merge and split rules. `/aliases` is their old name, kept for old clients.
@router.get("/rules")
@router.get("/aliases", include_in_schema=False)
async def list_rules():
    """The prompt-tag merge and split rules, newest first."""
    return await tag_rename.list_rules()


class TagRule(BaseModel):
    from_: str = Field(alias="from")
    to: list[str] = Field(min_length=1, max_length=8)


class TagRules(BaseModel):
    # Every suggestion at once must fit: a library rarely has this many.
    rules: list[TagRule] = Field(max_length=50_000)


@router.post("/rules")
@router.post("/aliases", include_in_schema=False)
async def add_rules(body: TagRules):
    """Store several merge / split rules at once (accepted suggestions)."""
    return await tag_rename.add_rules([(r.from_, r.to) for r in body.rules])


@router.get("/merge-suggestions")
async def merge_suggestions():
    """Prompt tags Danbooru names otherwise, as rules to accept (tag_canon)."""
    return JSONResponse(await tag_views.shown_merge_suggestions())


@router.delete("/rules/{from_name:path}")
@router.delete("/aliases/{from_name:path}", include_in_schema=False)
async def delete_rule(from_name: str):
    res = await tag_rename.delete_rule(from_name)
    if res is None:
        raise HTTPException(status_code=404, detail="No such merge rule")
    return res
