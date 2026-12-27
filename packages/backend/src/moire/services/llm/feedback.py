"""Feedback on one image: the image (the model looks at it) against its
prompt and what the tagger saw.

The tag diff (prompted vs seen) is computed here, not asked for: the model
only judges what the diff can't. Measured on a library sample (2026-12):

- "Prompted, not seen" tags the model calls present were right on every
  image checked by eye; most are tags the tagger knows but scored under its
  threshold, the rest are names outside its word list (it can never see
  those: ``taggable`` says which).
- Defects (hands, anatomy) are noisy: given a slot, it fills it, and the
  same image reads clean when asked alone. So none are asked for.
- Its 1-5 score didn't follow the user's ratings, so there is none. Nor
  can it pick the better of two images: asked side by side, it agreed with
  the ratings about as often as a coin and mostly said "first"
  (``bench/llm/look_eval.py``). So the summary describes the picture and
  never grades it.
- Adherence isn't quality either: it barely follows the user's ratings. A
  good picture that misses a couple of tags can be the keeper, so fixes
  are only asked for misses that matter to the subject or for what hurts
  the image, and harmless extras aren't flagged.
- Text-only models guess verdicts, so feedback needs vision.
"""

from __future__ import annotations

import ast
import asyncio
import hashlib
import json
import logging
import math
import re
import sys
import time
from typing import Any, NamedTuple

import sqlalchemy as sa
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.exc import IntegrityError

from ...database import schema as t
from ...database.db import async_conn, async_tx, sync_tx
from ..characters import attire, look as character_look
from ..generate import recipes
from ..generate.batches import private_image
from ..generate.image_batch import image_batch
from ..generate.inputs import characters_of, outfit_tags
from ..library import storage_fs, thumb_version
from ..tags import sensitivity_filter
from ..tags.image_tags import find_image
from ..tags.kinds import is_prompt
from ..tags.names import canonical_name
from . import client, memory, outlines
from .strengths import UNJUDGED
from ..metadata.prompt_parse import prompt_pieces
from .vocab import grounding

log = logging.getLogger(__name__)

SYSTEM = """You review anime images made with Stable Diffusion style models (Danbooru tag prompts) for the person who generated them. Adult content is expected; judge it like any other image.
A good picture matters more than following the prompt to the letter: an image that misses a couple of prompted tags or adds harmless extras can still be the one to keep.
You get the image, its prompt, and the prompted tags an automatic tagger did NOT see ("missed").
- missed: for each missed tag, look at the image: is it there after all (tagger_missed), only partly (partial), or not drawn (absent)? Give a verdict for every missed tag. Short note on what you see.
- unwanted: things in the image the prompt didn't ask for that hurt it: mistakes, clutter, the wrong character. Extras that look fine are not unwanted. Look at the corners and edges too: any text, letters or numbers the prompt didn't ask for (a signature, an artist's name, a watermark, a logo, a web address) is always unwanted, however small, and its fix puts signature, artist_name, watermark or text in the negative. Empty is fine.
- fixes: prompt edits for the next image, as real Danbooru tags (underscored). Never invent tags. Only missed tags that matter to the subject (who, what they wear, what they do, where), or what hurts the image. Don't chase minor tags at the cost of what the image already does. Empty is fine.
- summary: one or two plain sentences: what the picture shows and its style, then how far it follows the prompt. Describe it; leave out praise and quality words (high quality, beautiful).
Notes under 15 words.
For visible missed and unwanted details include boxes: tight [ymin,xmin,ymax,xmax] integer coordinates from 0 to 1000, origin top left. Separate distinct instances. Use empty arrays for absent, uncertain or whole-image traits like style, lighting, framing and counts."""

_STR = {"type": "string", "maxLength": 140}
_BOXES = {
    "type": "array",
    "items": {
        "type": "array",
        "items": {"type": "integer", "minimum": 0, "maximum": 1000},
        "minItems": 4,
        "maxItems": 4,
    },
    "maxItems": 4,
}
SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["missed", "unwanted", "fixes", "summary"],
    "properties": {
        "missed": {
            "type": "array",
            "maxItems": 30,
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["tag", "verdict", "note", "boxes"],
                "properties": {
                    "tag": _STR,
                    "verdict": {"enum": ["tagger_missed", "partial", "absent"]},
                    "boxes": _BOXES,
                    "note": _STR,
                },
            },
        },
        "unwanted": {
            "type": "array",
            "maxItems": 6,
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["what", "note", "boxes"],
                "properties": {"what": _STR, "boxes": _BOXES, "note": _STR},
            },
        },
        "fixes": {
            "type": "array",
            "maxItems": 8,
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["op", "tag", "where", "why"],
                "properties": {
                    "op": {"enum": ["add", "remove", "weight_up", "weight_down"]},
                    "tag": _STR,
                    "where": {"enum": ["positive", "negative"]},
                    "why": _STR,
                },
            },
        },
        "summary": {"type": "string", "maxLength": 300},
    },
}
HINT = (
    '{"missed": [{"tag": "...", "verdict": "tagger_missed|partial|absent", "note": "...", "boxes": []}], '
    '"unwanted": [{"what": "...", "note": "...", "boxes": []}], '
    '"fixes": [{"op": "add|remove|weight_up|weight_down", "tag": "...", "where": "positive|negative", "why": "..."}], '
    '"summary": "..."}'
)


def _pairs(raw: Any) -> list[tuple[str, float]]:
    if isinstance(raw, str):
        try:
            raw = ast.literal_eval(raw)
        except (ValueError, SyntaxError):
            return []
    return [
        (str(p[0]), float(p[1]))
        for p in raw or []
        if isinstance(p, (list, tuple)) and len(p) == 2
    ]


def _skip(tag: str, boiler) -> bool:
    """Quality and source words, artists, embeddings and literal-paren
    leftovers: nothing to look for in the picture."""
    return boiler(tag) or tag.startswith(("(", "<", "year_")) or ":" in tag


def _split(
    doc: dict[str, Any], g
) -> tuple[list[tuple[str, float]], list[str], list[str]]:
    """The tagger's tags, then the prompted tags it saw and the ones it
    didn't (quality words, artists and the like left out)."""
    ai = doc.get("ai") or {}
    if isinstance(ai, str):
        ai = json.loads(ai)
    seen = _pairs(ai.get("character_tags")) + _pairs(ai.get("general_tags"))
    names = {t for t, _ in seen}
    prompted = [t.split(":", 1)[1] for t in doc.get("tags") or [] if is_prompt(t)]
    asked = [t for t in dict.fromkeys(prompted) if not _skip(t, g.boilerplate)]
    return seen, [t for t in asked if t in names], [t for t in asked if t not in names]


_FIELDS = ["tags", "ai", "gen", "thumb_key"]


async def thumbnail_snapshot(key: str | None) -> tuple[str, bytes] | None:
    """The thumbnail's version and its bytes, read together; None without one."""
    if not key:
        return None
    thumbnail = await asyncio.to_thread(storage_fs.read_thumb, key, sys.maxsize)
    if thumbnail and thumbnail[1] is not None:
        stamp, data = thumbnail
        return thumb_version.from_stat(stamp), data
    return None


def fingerprint(doc: dict[str, Any], version: str | None = None) -> str:
    """What a check read: the thumbnail's version, the prompt and the AI
    tags. A re-tag, a new prompt or a redrawn file makes the check stale."""
    ai = doc.get("ai") or {}
    if isinstance(ai, str):
        ai = json.loads(ai)
    seen = sorted(
        t for t, _ in _pairs(ai.get("character_tags")) + _pairs(ai.get("general_tags"))
    )
    if version is None:
        # Off the disk, not thumb_version's cached stamp: a file replaced
        # behind the app's back counts too.
        try:
            key = doc.get("thumb_key")
            version = (
                thumb_version.from_stat(storage_fs.thumb_path(key).stat())
                if key
                else "0"
            )
        except (OSError, ValueError):
            version = "0"
    raw = json.dumps(
        [
            version,
            (doc.get("gen") or {}).get("prompt") or "",
            seen,
        ]
    )
    return hashlib.blake2s(raw.encode(), digest_size=8).hexdigest()


async def _beside(gen: dict[str, Any], tags: list[str]) -> str:
    """What a check read beside the image: its negative prompt, and the user's
    edits to the recipes of the characters it judged by them (``tags``)."""
    said = [gen.get("negative") or "", await recipes.edits_of(tags) if tags else []]
    raw = json.dumps(said, sort_keys=True, default=str)
    return hashlib.blake2s(raw.encode(), digest_size=8).hexdigest()


async def _current(doc: dict[str, Any], result: dict[str, Any]) -> bool:
    if result.get("input") != fingerprint(doc):
        return False
    beside = result.get("beside")
    # One from before this was kept says nothing of it.
    return not beside or beside["was"] == await _beside(
        doc.get("gen") or {}, beside["tags"]
    )


def shown(result: dict[str, Any]) -> dict[str, Any]:
    """A check as the sensitivity filter lets it be shown: a fix naming a
    hidden tag left out, and free text naming one emptied. Applied when
    served, not when saved, so the full check is back once the filter is.
    Pure."""
    if sensitivity_filter.max_level() is None:
        return result
    ok = sensitivity_filter.text_allowed
    return {
        **{k: v for k, v in result.items() if k != "beside"},
        "summary": result.get("summary") if ok(result.get("summary")) else "",
        "missed": [
            m
            if ok(m.get("note"))
            else {**{k: v for k, v in m.items() if k != "regions"}, "note": ""}
            for m in result.get("missed") or []
            if sensitivity_filter.allowed(m.get("tag", ""))
        ],
        "unwanted": [
            u
            for u in result.get("unwanted") or []
            if ok(f"{u.get('what')} {u.get('note')}")
        ],
        "fixes": [
            f if ok(f.get("why")) else {**f, "why": ""}
            for f in result.get("fixes") or []
            if all(sensitivity_filter.allowed(x) for x in str(f.get("tag")).split(", "))
        ],
    }


async def cached(image_id: str, *, outdated: bool = False) -> dict[str, Any] | None:
    """The image's last check, kept across restarts, while it still matches
    the image; with ``outdated``, one that no longer does too, marked
    ``outdated`` (a re-tag, a new prompt or a redrawn file since)."""
    doc = await find_image(image_id, _FIELDS)
    if doc is None:
        return None
    async with async_conn() as conn:
        row = (
            await conn.execute(
                sa.select(t.llm_feedback.c.result).where(
                    t.llm_feedback.c.image_id == doc["_id"]
                )
            )
        ).first()
    if row is None:
        return None
    if not await _current(doc, row[0]):
        return {**shown(row[0]), "outdated": True} if outdated else None
    return shown(row[0])


def drawn(result: dict[str, Any]) -> list[str]:
    """The tags a check found in the picture though the tagger didn't see
    them, as the search's `drawn:` term counts them: "there after all" only
    (not "partly"), and no framing tags, whose verdicts are judgment calls
    (``strengths.UNJUDGED``). Pure."""
    return sorted(
        {
            m["tag"]
            for m in result.get("missed") or []
            if isinstance(m, dict)
            and m.get("verdict") == "tagger_missed"
            and isinstance(m.get("tag"), str)
            and attire.facet_of(m["tag"]) not in UNJUDGED
        }
    )


async def _save(result: dict[str, Any]) -> None:
    row = {
        "image_id": result["image_id"],
        "model": result["model"],
        "at": result["at"],
        "result": result,
    }
    stmt = insert(t.llm_feedback).values(row)
    try:
        async with async_tx() as conn:
            await conn.execute(
                stmt.on_conflict_do_update(
                    index_elements=[t.llm_feedback.c.image_id],
                    set_={k: stmt.excluded[k] for k in ("model", "at", "result")},
                )
            )
            await conn.execute(
                sa.delete(t.llm_seen).where(t.llm_seen.c.image_id == result["image_id"])
            )
            seen = drawn(result)
            if seen:
                await conn.execute(
                    insert(t.llm_seen)
                    .values([{"image_id": result["image_id"], "tag": x} for x in seen])
                    .on_conflict_do_nothing()
                )
    except IntegrityError:
        # The image went while the model was looking: nothing to keep.
        log.info("Not keeping the check of %s: the image is gone", result["image_id"])


def fill_seen() -> None:
    """``llm_seen`` from the checks kept before it existed (the data
    migration). Idempotent. Sync: call off the event loop."""
    with sync_tx() as conn:
        rows = conn.execute(
            sa.select(t.llm_feedback.c.image_id, t.llm_feedback.c.result)
        ).all()
        values = [
            {"image_id": i, "tag": x} for i, result in rows for x in drawn(result or {})
        ]
        if values:
            conn.execute(insert(t.llm_seen).values(values).on_conflict_do_nothing())


def prompt_text(
    prompt: str, negative: str, seen: list[tuple[str, float]], missed: list[str]
) -> str:
    return (
        f"PROMPT:\n{prompt}\n\nNEGATIVE:\n{negative}\n\n"
        f"TAGGER SAW: {', '.join(f'{t} {c:.2f}' for t, c in seen)}\n\n"
        f"MISSED (prompted, tagger didn't see): {', '.join(missed) or 'none'}"
    )


#: What hair on the head looks like: none of it on a bald character.
_HAIR = re.compile(
    r"(?!(?:facial|chest|body|arm|leg|armpit)_).*_hair"
    r"|ahoge|.*(?:bangs|braids?|ponytail|twintails|sidelocks|hair_buns?|hair_.*eyes?)"
)


def expected(look: list[str], prompt: str, negative: str) -> list[str]:
    """Of a character's usual ``look``, what this image should show: without
    what its own prompt changes (red hair for once) or keeps out. Pure."""
    asked = {canonical_name(n) for n, _k, _w in prompt_pieces(prompt)}
    banned = {canonical_name(n) for n, _k, _w in prompt_pieces(negative)}
    changed = {character_look.slot_of(n) for n in asked if n not in look} - {None}
    bald = "bald" in asked
    return [
        x
        for x in look
        if x not in banned
        and (
            x in asked
            or (
                character_look.slot_of(x) not in changed
                and not (bald and _HAIR.fullmatch(x))
            )
        )
    ]


def characters_text(looks: dict[str, list[str]]) -> str:
    """What the request says of the prompted characters the tagger didn't
    see, by their usual look; "" for none. Kept out of :data:`SYSTEM`: an
    image without one is asked about exactly as before. Pure."""
    if not looks:
        return ""
    lines = "\n".join(f"- {tag}: {', '.join(look)}" for tag, look in looks.items())
    return (
        "\n\nCHARACTERS (these prompted tags name characters, not artists or styles), "
        f"each with their usual look:\n{lines}\n"
        "Judge a character tag by the person in the image, never by the prompt: "
        "tagger_missed when they have that look, partial when only some of it, absent "
        "when they look like someone else. In the note say which features fit or don't. "
        "Whatever the prompt asks for differently is on purpose: it doesn't count "
        "against the character."
    )


class Wearer(NamedTuple):
    """A character the user picked for an image: the look and the clothes its
    batch sent for them (what they struck for it already out)."""

    tag: str
    look: list[str]
    outfit: str
    wears: list[str]


def _names(words: list[str]) -> list[str]:
    return list(
        dict.fromkeys(
            canonical_name(n) for n, _k, _w in prompt_pieces(", ".join(words))
        )
    )


async def picked_for(image_id: str) -> list[Wearer]:
    """The characters and outfits picked for the image Moiré queued; none for
    any other."""
    async with async_conn() as conn:
        inputs = (
            await conn.execute(image_batch(image_id, t.generation_batches.c.inputs))
        ).scalar()
    return [
        Wearer(
            c["tag"],
            [n for n in _names(c.get("tags") or []) if n != c["tag"]],
            (c.get("outfit") or {}).get("name") or "",
            _names(outfit_tags(c)),
        )
        for c in characters_of(inputs or {})
        if c.get("tag")
    ]


def picked_text(cast: list[Wearer]) -> str:
    """What the request says of who the user picked and what they wear; ""
    for nobody. Pure."""
    lines = []
    for c in cast:
        if c.look:
            lines.append(f"- {c.tag}, their look: {', '.join(c.look)}")
        if c.wears:
            called = " ".join(c.outfit.split())
            if not sensitivity_filter.text_allowed(called):
                called = ""
            name = f" ({called})" if called else ""
            lines.append(f"- {c.tag}, the outfit picked{name}: {', '.join(c.wears)}")
    if not lines:
        return ""
    return (
        "\n\nPICKED BY THE USER (all of it is in the prompt already):\n"
        + "\n".join(lines)
        + "\nThese belong together: this person in these clothes. Clothes that replace or "
        "clash with the outfit are unwanted, unless the rest of the prompt asks for "
        "them or for less. When a piece is missing or came out wrong, a fix keeps "
        "out what took its place; it never adds or reweighs a tag listed here."
    )


async def judge(
    cfg: client.LlmConfig, image: bytes, mime: str, text: str
) -> dict[str, Any]:
    """The model's raw reply for one image and its :func:`prompt_text`. The
    bench (``bench/llm/feedback_eval.py``) calls this too, so what it measures
    is what the app asks."""
    return await client.chat_json(
        cfg,
        [
            {"role": "system", "content": SYSTEM},
            {
                "role": "user",
                "content": [
                    client.image_part(image, mime),
                    {"type": "text", "text": text},
                ],
            },
        ],
        schema=SCHEMA,
        hint=HINT,
        name="feedback",
    )


def _regions(raw: Any) -> list[list[float]]:
    """Gemma yxyx thousandths to oriented image [left, top, right, bottom] fractions."""
    result = []
    for box in raw if isinstance(raw, list) else []:
        if (
            not isinstance(box, list)
            or len(box) != 4
            or not all(
                type(x) in (int, float) and (type(x) is int or math.isfinite(x))
                for x in box
            )
        ):
            continue
        top, left, bottom, right = (min(1000, max(0, x)) / 1000 for x in box)
        w, h = right - left, bottom - top
        if w >= 0.01 and h >= 0.01 and w * h < 0.85:
            result.append([left, top, right, bottom])
            if len(result) == 4:
                break
    return result


def _rows(v: Any, fields: dict[str, Any]) -> list[dict[str, Any]]:
    """The dicts in ``v`` with each field a string (or one of its allowed
    values); anything else dropped."""
    out = []
    for item in v if isinstance(v, list) else []:
        if not isinstance(item, dict):
            continue
        row = {k: item.get(k) for k in fields}
        if all(
            isinstance(x, str) and (allowed is None or x in allowed)
            for x, allowed in zip(row.values(), fields.values())
        ):
            if "note" in fields and row.get("verdict") != "absent":
                if regions := _regions(item.get("boxes")):
                    row["regions"] = regions
            out.append(row)
    return out


#: Tagger tags for text drawn into an image: unwanted unless prompted.
TEXT_TAGS = ("signature", "artist_name", "watermark", "web_address", "logo", "text")


def text_marks(
    out: dict[str, Any], seen: list[str], prompt: str, negative: str
) -> dict[str, Any]:
    """``out`` (a :func:`shaped` reply) with the text the tagger saw in the
    image and the prompt didn't ask for (a signature, an artist's name) as
    unwanted, each with its negative fix, where the model left it out: it
    often misses small text in a corner. Pure."""
    asked = {canonical_name(n) for n, _k, _w in prompt_pieces(prompt)}
    banned = {canonical_name(n) for n, _k, _w in prompt_pieces(negative)}
    said = " ".join(
        u["what"].lower() + " " + u["note"].lower() for u in out["unwanted"]
    )
    fixed = {f["tag"] for f in out["fixes"]}
    unwanted, fixes = [*out["unwanted"]], [*out["fixes"]]
    for tag in TEXT_TAGS:
        if tag not in seen or tag in asked:
            continue
        name = tag.replace("_", " ")
        if name not in said and tag not in said:
            unwanted.append(
                {"what": name, "note": "Text drawn into the image, not asked for"}
            )
        if tag not in banned and tag not in fixed:
            fixes.append(
                {
                    "op": "add",
                    "tag": tag,
                    "where": "negative",
                    "why": f"Keeps the {name} out",
                }
            )
    return {**out, "unwanted": unwanted[:8], "fixes": fixes}


def shaped(out: dict[str, Any], missed: list[str]) -> dict[str, Any]:
    """The reply held to :data:`SCHEMA`: not every fallback enforces it
    (JSON mode, a plain reply), so a ``null`` list or an off-list verdict
    is dropped here rather than saved. Verdicts only for tags asked about.
    Pure."""
    want = set(missed)
    verdict = SCHEMA["properties"]["missed"]["items"]["properties"]["verdict"]["enum"]
    fix = SCHEMA["properties"]["fixes"]["items"]["properties"]
    summary = out.get("summary")
    verdicts: dict[str, dict[str, Any]] = {}
    for m in _rows(out.get("missed"), {"tag": None, "verdict": verdict, "note": None}):
        # The model may write a tag spaced (``blue eyes``): read it as stored.
        tag = canonical_name(m["tag"])
        if tag in want and tag not in verdicts:
            verdicts[tag] = {**m, "tag": tag}
    return {
        "missed": list(verdicts.values()),
        "unwanted": _rows(out.get("unwanted"), {"what": None, "note": None}),
        "fixes": [
            f
            for f in _rows(
                out.get("fixes"),
                {
                    "op": fix["op"]["enum"],
                    "tag": None,
                    "where": fix["where"]["enum"],
                    "why": None,
                },
            )
            if f["tag"]
        ],
        "summary": summary if isinstance(summary, str) else "",
    }


_running: dict[str, asyncio.Task] = {}


def running(image_id: str) -> bool:
    """Whether a check of the image is under way."""
    return image_id in _running


async def run(image_id: str) -> dict[str, Any] | None:
    """Check the image, and keep the result. One check per image at a time:
    a second caller (the background worker, a second click) waits for the
    one under way rather than asking the model again. ``None``: no such
    image (or the sensitivity filter hides it)."""
    if client.config() is None:
        raise client.NotSetUp()
    doc = await find_image(image_id, [])
    if doc is None:
        return None
    key = doc["_id"]
    task = _running.get(key)
    if task is None:
        task = asyncio.create_task(_run(key))
        _running[key] = task
        task.add_done_callback(lambda _t: _running.pop(key, None))
    # Shielded: a caller that goes away (a closed request) doesn't cancel
    # the check for the others.
    return await asyncio.shield(task)


async def _run(image_id: str) -> dict[str, Any] | None:
    cfg = client.config()
    if cfg is None:
        raise client.NotSetUp()
    cap = await client.probe(cfg)
    if not cap["vision"]:
        raise client.LlmError("The model can't see images")
    doc = await find_image(image_id, _FIELDS)
    if doc is None:
        return None
    if client.hosted(cfg.provider):
        async with async_conn() as conn:
            if await private_image(conn, doc["_id"]):
                raise client.LlmError(memory.PRIVATE_IMAGE)
    g = await grounding()
    seen, matched, missed = _split(doc, g)
    gen = doc.get("gen") or {}

    def asked_for(look: list[str]) -> list[str]:
        return expected(look, gen.get("prompt") or "", gen.get("negative") or "")

    cast = [c._replace(look=asked_for(c.look)) for c in await picked_for(doc["_id"])]
    # As it was sent for this image (nothing, when all of it was struck),
    # else as their recipe has it.
    sent = {c.tag: c.look for c in cast}
    by_recipe = [tag for tag in missed if tag not in sent]
    beside = {"tags": by_recipe, "was": await _beside(gen, by_recipe)}
    known = await recipes.looks_of(by_recipe)
    looks = {
        **{tag: asked_for(look) for tag, look in known.items()},
        **{tag: sent[tag] for tag in missed if tag in sent},
    }
    # Nothing to know them by, or not a character of this library: a verdict
    # would be a guess, so none is asked.
    unknown = [
        tag
        for tag in missed
        if (not looks[tag] if tag in looks else tag in g.characters)
    ]
    missed = [tag for tag in missed if tag not in unknown]
    key = doc.get("thumb_key")
    text = prompt_text(
        gen.get("prompt") or "",
        gen.get("negative") or "",
        [(t, c) for t, c in seen if not g.boilerplate(t)],
        missed,
    )
    text += characters_text({tag: look for tag, look in looks.items() if look})
    text += picked_text(cast)
    started = time.time()
    thumbnail = await thumbnail_snapshot(key)
    if thumbnail is None:
        raise client.LlmError("This image has no thumbnail yet")
    version, data = thumbnail
    checked_input = fingerprint(doc, version)
    out = text_marks(
        shaped(await judge(cfg, data, "image/webp", text), missed),
        [t for t, _c in seen],
        gen.get("prompt") or "",
        gen.get("negative") or "",
    )
    taggable = g.tagger | g.characters
    verdicts = [{**m, "taggable": m["tag"] in taggable} for m in out["missed"]]
    # In the character's own layer: a fix has no hold of those.
    layered = {x for c in cast for x in (*c.look, *c.wears)}
    fixes = []
    for f in out["fixes"]:
        st = g.status(f["tag"])
        if st["status"] == "unknown":
            continue
        if f["where"] == "positive" and st["tag"] in layered:
            continue
        fixes.append({**f, "tag": st["tag"], "status": st["status"]})
    result = {
        "image_id": doc["_id"],
        "input": checked_input,
        "beside": beside,
        "model": cap["model"],
        "secs": round(time.time() - started, 1),
        "at": time.time(),
        "summary": out["summary"],
        "missed": verdicts,
        "unwanted": out["unwanted"],
        "fixes": fixes,
        "unchecked": [
            *(t for t in missed if t not in {v["tag"] for v in verdicts}),
            *unknown,
        ],
        # Prompted tags the tagger saw itself: the rest of the adherence bar.
        "matched": matched,
    }
    await _save(result)
    latest = await find_image(image_id, _FIELDS)
    if latest is None or fingerprint(latest) != checked_input:
        return {**shown(result), "outdated": True}
    outlines.make_soon(result)
    return shown(result)
