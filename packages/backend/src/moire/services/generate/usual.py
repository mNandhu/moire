"""What the user usually puts in the prefix and negative layers for a
checkpoint: offered to fill an empty one, never filled unasked.

From Moiré's own batches first (the composer state each one stored), then,
for the negative only, the library's images made with that checkpoint (a
prefix there is part of the prompt, so it can't be told apart). Only a
clear habit counts: a few uses, the most common one. A run's batches and
images are no habit (the run chose their settings), a private turn's aren't
offered elsewhere, and neither is what a hidden image was given."""

from __future__ import annotations

import json
from collections import Counter
from typing import Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.schema import SORT_RECENT
from ...database.db import async_conn
from ..images import visibility
from ..metadata.model_names import ckpt_key
from .image_batch import NOT_RUN
from .image_marks import not_private_image, not_run_image

#: Newest batches and library images looked at.
BATCHES = 300
IMAGES = 500
#: Uses that make a habit: Moiré's batches, the library's images.
MIN_BATCHES = 2
MIN_IMAGES = 3


def _ref(v: Any) -> tuple[str, str] | None:
    if isinstance(v, dict) and isinstance(v.get("id"), str) and v["id"]:
        return v["id"], str(v.get("text") or "")
    return None


def habit(counts: Counter, least: int) -> Any:
    """The most common value, when it was used at least ``least`` times and
    more than any other."""
    top = counts.most_common(2)
    if not top or top[0][1] < least or (len(top) > 1 and top[1][1] == top[0][1]):
        return None
    return top[0][0]


def pick(
    composers: list[dict[str, Any]],
    negatives: list[str],
    presets: dict[str, tuple[str, str]],
) -> dict[str, Any]:
    """The usual prefix and negative from batch composer states (this
    checkpoint's) and library negatives; ``presets`` by id: (kind, text).
    A preset no longer saved is no habit. Pure."""

    def live(ref: tuple[str, str] | None, kind: str) -> dict[str, str] | None:
        if ref is None or presets.get(ref[0], ("", ""))[0] != kind:
            return None
        return {"id": ref[0], "text": presets[ref[0]][1]}

    prefixes: Counter = Counter()
    pairs: Counter = Counter()
    for c in composers:
        if p := live(_ref(c.get("prefix")), "positive"):
            prefixes[p["id"]] += 1
        preset = live(_ref(c.get("negativePreset")), "negative")
        text = str(c.get("negative") or "").strip()
        if preset or text:
            pairs[(preset["id"] if preset else None, text)] += 1
    prefix_id = habit(prefixes, MIN_BATCHES)
    prefix = {"id": prefix_id, "text": presets[prefix_id][1]} if prefix_id else None

    negative: dict[str, Any] | None = None
    if pair := habit(pairs, MIN_BATCHES):
        pid, text = pair
        negative = {
            "preset": {"id": pid, "text": presets[pid][1]} if pid else None,
            "text": text,
        }
    elif text := habit(Counter(n.strip() for n in negatives if n.strip()), MIN_IMAGES):
        # The same words as a saved negative preset: that preset.
        same = next(
            (
                i
                for i, (k, x) in presets.items()
                if k == "negative" and x.strip() == text
            ),
            None,
        )
        negative = {
            "preset": {"id": same, "text": presets[same][1]} if same else None,
            "text": "" if same else text,
        }
    return {"prefix": prefix, "negative": negative}


async def usual(checkpoint: str | None) -> dict[str, Any]:
    want = ckpt_key(checkpoint)
    b, im, pp = t.generation_batches.c, t.images.c, t.prompt_presets.c
    async with async_conn() as conn:
        batches = (
            await conn.execute(
                sa.select(b.inputs).where(NOT_RUN).order_by(b._id.desc()).limit(BATCHES)
            )
        ).all()
        presets = {
            r._id: (r.kind, r.text)
            for r in (await conn.execute(sa.select(pp._id, pp.kind, pp.text))).all()
        }
        negatives: list[str] = []
        if want:
            # The library's spellings of the checkpoint.
            models = [
                m
                for (m,) in (
                    await conn.execute(
                        sa.select(im.gen_model)
                        .where(im.gen_model.is_not(None))
                        .distinct()
                    )
                ).all()
                if ckpt_key(m) == want
            ]
            if models:
                negatives = [
                    n
                    for (n,) in (
                        await conn.execute(
                            sa.select(sa.func.json_extract(im.gen, "$.negative"))
                            .where(
                                im.gen_model.in_(models),
                                visibility.visible(),
                                not_run_image(im._id),
                                not_private_image(im._id),
                            )
                            .order_by(SORT_RECENT.desc(), im._id.desc())
                            .limit(IMAGES)
                        )
                    ).all()
                    if isinstance(n, str)
                ]
    composers = []
    for (inputs,) in batches:
        if isinstance(inputs, str):
            inputs = json.loads(inputs)
        if not isinstance(inputs, dict) or inputs.get("test") or inputs.get("private"):
            continue
        c = inputs.get("composer")
        if isinstance(c, dict) and (
            not want or ckpt_key(inputs.get("checkpoint")) == want
        ):
            composers.append(c)
    return pick(composers, negatives, presets)
