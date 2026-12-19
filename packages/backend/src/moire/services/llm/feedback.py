"""Feedback on one image: the image (the model looks at it) against its
prompt and what the tagger saw.

The tag diff (prompted vs seen) is computed here, not asked for: the model
only judges what the diff can't. Measured on a library sample (2026-12):

- "Prompted, not seen" tags the model calls present were right on every
  image checked by eye; most are tags the tagger knows but scored under its
  threshold, the rest are names outside its word list (it can never see
  those: ``taggable`` says which).
- Defects (hands, anatomy) are noisy: given a slot, it fills it, and the
  same image reads clean when asked alone. They show as "worth a look".
- Its 1-5 score didn't follow the user's ratings, so there is none.
- Text-only models guess verdicts, so feedback needs vision.
"""

from __future__ import annotations

import ast
import json
import time
from typing import Any

from ..library import storage_fs
from ..tags.image_tags import find_image
from ..tags.kinds import is_prompt
from . import client
from .vocab import grounding

SYSTEM = """You review anime images made with Stable Diffusion style models (Danbooru tag prompts) for the person who generated them. Adult content is expected; judge it like any other image.
You get the image, its prompt, and the prompted tags an automatic tagger did NOT see ("missed").
- missed: for each missed tag, look at the image: is it there after all (tagger_missed), only partly (partial), or not drawn (absent)? Short note on what you see.
- unwanted: things in the image the prompt didn't ask for that look like mistakes or unwanted extras. Skip harmless ones. Empty is fine.
- look_at: only clear, visible generation flaws. Empty if nothing is clearly wrong: a false alarm is worse than a miss.
- fixes: prompt edits that would get closer to the prompt's intent, as real Danbooru tags (underscored). Never invent tags.
- summary: one or two plain sentences.
Notes under 15 words."""

_STR = {"type": "string", "maxLength": 140}
SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "required": ["missed", "unwanted", "look_at", "fixes", "summary"],
    "properties": {
        "missed": {
            "type": "array",
            "maxItems": 30,
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["tag", "verdict", "note"],
                "properties": {
                    "tag": _STR,
                    "verdict": {"enum": ["tagger_missed", "partial", "absent"]},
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
                "required": ["what", "note"],
                "properties": {"what": _STR, "note": _STR},
            },
        },
        "look_at": {
            "type": "array",
            "maxItems": 4,
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["where", "note"],
                "properties": {"where": _STR, "note": _STR},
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
    '{"missed": [{"tag": "...", "verdict": "tagger_missed|partial|absent", "note": "..."}], '
    '"unwanted": [{"what": "...", "note": "..."}], "look_at": [{"where": "...", "note": "..."}], '
    '"fixes": [{"op": "add|remove|weight_up|weight_down", "tag": "...", "where": "positive|negative", "why": "..."}], '
    '"summary": "..."}'
)

_cache: dict[str, dict[str, Any]] = {}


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
    return (
        boiler(tag)
        or tag.startswith(("artist:", "embedding:", "(", "<", "year_"))
        or ":" in tag
    )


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


def cached(image_id: str) -> dict[str, Any] | None:
    return _cache.get(image_id)


async def run(image_id: str) -> dict[str, Any] | None:
    cfg = client.config()
    if cfg is None:
        raise client.LlmError("No LLM is set up")
    cap = await client.probe(cfg)
    if not cap["vision"]:
        raise client.LlmError("The model can't see images")
    doc = await find_image(image_id, ["tags", "ai", "gen", "thumb_key"])
    if doc is None:
        return None
    g = await grounding()
    seen, matched, missed = _split(doc, g)
    gen = doc.get("gen") or {}
    key = doc.get("thumb_key")
    path = storage_fs.thumb_path(key) if key else None
    if path is None or not path.exists():
        raise client.LlmError("This image has no thumbnail yet")
    text = (
        f"PROMPT:\n{gen.get('prompt') or ''}\n\nNEGATIVE:\n{gen.get('negative') or ''}\n\n"
        f"TAGGER SAW: {', '.join(f'{t} {c:.2f}' for t, c in seen if not g.boilerplate(t))}\n\n"
        f"MISSED (prompted, tagger didn't see): {', '.join(missed) or 'none'}"
    )
    started = time.time()
    out = await client.chat_json(
        cfg,
        [
            {"role": "system", "content": SYSTEM},
            {
                "role": "user",
                "content": [
                    client.image_part(path.read_bytes(), "image/webp"),
                    {"type": "text", "text": text},
                ],
            },
        ],
        schema=SCHEMA,
        hint=HINT,
        name="feedback",
    )
    taggable = g.tagger | g.characters
    want = set(missed)
    verdicts = [
        {**m, "taggable": m["tag"] in taggable}
        for m in out.get("missed", [])
        if isinstance(m, dict) and m.get("tag") in want
    ]
    fixes = []
    for f in out.get("fixes", []):
        if not isinstance(f, dict) or not f.get("tag"):
            continue
        st = g.status(f["tag"])
        if st["status"] == "unknown":
            continue
        fixes.append({**f, "tag": st["tag"], "status": st["status"]})
    result = {
        "image_id": doc["_id"],
        "model": cap["model"],
        "secs": round(time.time() - started, 1),
        "at": time.time(),
        "summary": out.get("summary", ""),
        "missed": verdicts,
        "unwanted": out.get("unwanted", []),
        "look_at": out.get("look_at", []),
        "fixes": fixes,
        "unchecked": [t for t in missed if t not in {v["tag"] for v in verdicts}],
        # Prompted tags the tagger saw itself: the rest of the adherence bar.
        "matched": matched,
    }
    _cache[doc["_id"]] = result
    return result
