"""Activation presets for style LoRAs: per LoRA (by stem), named sets of the
words it wants in the prompt and a default strength. The composer's Style
layer picks one per LoRA, like Prefix picks a prompt preset. The words it
suggests are :mod:`services.generate.lora_words`. One CivitAI knows starts
with presets of its trigger words (:func:`start_with`).
"""

from __future__ import annotations

import re
import time
import uuid
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncConnection

from ...database import schema as t
from ...database.db import async_conn
from ..metadata.model_names import model_stem
from ..tags import sensitivity_filter
from .preset_store import PresetError, Store, clean_name, clean_text


#: The first preset made of a LoRA's trigger words, and how many are at most.
TRIGGER = "Trigger words"
MAX_MADE = 12

_LORA_TAG = re.compile(r"<lora:[^>]*>", re.IGNORECASE)
#: A tag's own qualifier (``fern (series)``), not a weight's parentheses.
_QUALIFIER = re.compile(r"(?<=[^\s,(][ _])\(([^(),:\\]+(?::[^(),\\\d][^(),\\]*)?)\)")


def tags_of(entry: str) -> list[str]:
    """The tags of one of a maker's trigger words, as a prompt takes them:
    without the LoRA itself, which some list too. Pure."""
    text = _QUALIFIER.sub(r"\\(\1\\)", _LORA_TAG.sub("", entry))
    return [w for x in text.split(",") if (w := " ".join(x.split()))]


def from_words(words: list[str]) -> list[tuple[str, str]]:
    """(name, text) of the presets a LoRA's trigger words make. Its maker
    lists either single words, which go together, or whole sets: the first is
    what it always wants (a character), each other adds to it (an outfit) and
    goes by its own first word. Pure."""
    sets = [tags for w in words if (tags := tags_of(w))]
    if not sets:
        return []
    if all(len(s) == 1 for s in sets):
        sets = [[s[0] for s in sets]]
    out: dict[str, tuple[str, str]] = {}
    texts: set[str] = set()
    for i, tags in enumerate(sets):
        name = TRIGGER if i == 0 else tags[0].replace("\\", "")[:80].strip()
        # A stray "or" between two sets is no set.
        if i and len(name) < 3:
            continue
        every: dict[str, str] = {}
        for tag in [*sets[0], *tags]:
            every.setdefault(tag.lower(), tag)
        text = ", ".join(every.values())[:4000]
        if name.lower() not in out and text not in texts:
            out[name.lower()] = (name, text)
            texts.add(text)
    return list(out.values())[:MAX_MADE]


async def start_with(conn: AsyncConnection, stem: str, words: list[str]) -> None:
    """Presets of its trigger words for a LoRA that has none yet."""
    p = t.lora_presets
    if (await conn.execute(sa.select(p.c._id).where(p.c.stem == stem))).first():
        return
    now = time.time()
    rows = [
        # The first is the latest, which is what a LoRA is added with.
        {
            "_id": uuid.uuid4().hex,
            "stem": stem,
            "name": name,
            "text": text,
            "strength": None,
            "updated_at": now - i / 1000,
        }
        for i, (name, text) in enumerate(from_words(words))
    ]
    if rows:
        await conn.execute(sa.insert(p), rows)


async def drop_made(conn: AsyncConnection, stem: str, words: list[str]) -> None:
    """Lets go of the presets :func:`start_with` made of ``words``, as far as
    the user left them as they were."""
    p = t.lora_presets
    for name, text in from_words(words):
        await conn.execute(
            sa.delete(p).where(
                p.c.stem == stem,
                p.c.name == name,
                p.c.text == text,
                p.c.strength.is_(None),
            )
        )


def clean(patch: dict[str, Any], *, new: bool) -> dict[str, Any]:
    """A preset from the API: stem (from a LoRA name), name (1-80 chars),
    text, strength (null or -2..2). Pure."""
    out: dict[str, Any] = {}
    if new:
        stem = model_stem(str(patch.get("lora") or patch.get("stem") or "").strip())
        if not stem:
            raise PresetError("lora is required")
        out["stem"] = stem
    if "name" in patch or new:
        out["name"] = clean_name(patch)
    if "text" in patch or new:
        out["text"] = clean_text(patch)
    if "strength" in patch:
        s = patch["strength"]
        if s is not None and (
            isinstance(s, bool) or not isinstance(s, (int, float)) or not -2 <= s <= 2
        ):
            raise PresetError("strength must be null or between -2 and 2")
        out["strength"] = None if s is None else round(float(s), 2)
    return out


def shown(row: dict[str, Any], words: list[str]) -> dict[str, Any] | None:
    """A preset without what the sensitivity filter hides, as far as it was
    made of its LoRA's trigger words: the user's own text is theirs."""
    if (row["name"], row["text"]) not in from_words(words):
        return row
    if not sensitivity_filter.text_allowed(row["name"]):
        return None
    tags = [x for x in row["text"].split(", ") if sensitivity_filter.text_allowed(x)]
    return {**row, "text": ", ".join(tags)} if tags else None


class _Store(Store):
    async def _words(self, stem: str | None = None) -> dict[str, list[str]]:
        c = t.civitai_links.c
        asked = sa.select(c.key, c.words).where(c.kind == "lora", c.words.is_not(None))
        if stem is not None:
            asked = asked.where(c.key == stem)
        async with async_conn() as conn:
            return {key: words or [] for key, words in await conn.execute(asked)}

    async def listing(self) -> list[dict[str, Any]]:
        rows, words = await super().listing(), await self._words()
        return [s for r in rows if (s := shown(r, words.get(r["stem"], [])))]

    async def update(
        self, preset_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        p = self.table
        async with async_conn() as conn:
            was = (await conn.execute(sa.select(p).where(p.c._id == preset_id))).first()
        words = await self._words(was.stem) if was else {}
        if was and "text" in patch:
            # Saved as it was shown, the words not shown stay.
            seen = shown(dict(was._mapping), words.get(was.stem, []))
            if seen and clean_text(patch) == seen["text"]:
                patch = {k: v for k, v in patch.items() if k != "text"}
        row = await super().update(preset_id, patch)
        return row and (shown(row, words.get(row["stem"], [])) or row)


store = _Store(
    t.lora_presets,
    clean,
    [t.lora_presets.c.stem, sa.func.lower(t.lora_presets.c.name)],
    defaults={"strength": None},
)
