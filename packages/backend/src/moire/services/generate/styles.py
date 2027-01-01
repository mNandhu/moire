"""Styles: what makes an image look the way it does, whatever it is of, kept
under a name: a checkpoint, LoRAs at their strengths, the words that go with
them, a negative and the sampling. Made by the user, from an image or from
Generate's draft; picking one there sets all of it and leaves the prompt and
the characters be.

An image is **made in** a style when it has its checkpoint and exactly its
LoRAs at their strengths; one without LoRAs also goes by its words, or every
plain image of the checkpoint would be in it."""

from __future__ import annotations

import re
from collections import Counter, OrderedDict, defaultdict
from collections.abc import Iterable, Iterator, Mapping
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncConnection

from ...database import schema as t
from ...database.db import async_conn, async_tx
from ..images import covers, visibility
from ..library import thumb_version
from ..metadata.gen_metadata import tokenize_prompt
from ..metadata.model_names import ckpt_key, model_stem
from ..tags import sensitivity_filter, settings as tag_settings, views as tag_views
from .image_marks import not_private_image, not_run_image
from .preset_store import PresetError, Store, clean_name
from .remix import image_sampling

MAX_LORAS = 20
MAX_TEXT = 8000
#: The sampling a style can hold, and how each value is read.
_SAMPLING: dict[str, type] = {
    "sampler": str,
    "scheduler": str,
    "steps": int,
    "cfg": float,
    "clip_skip": int,
}

_I, _L, _T = t.images.c, t.image_loras.c, t.image_gen_terms.c


# -- What is stored ---------------------------------------------------------------


def _text(value: Any, what: str) -> str:
    text = str(value or "").strip()
    if len(text) > MAX_TEXT:
        raise PresetError(f"{what} is too long")
    return text


def _number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _loras(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list) or len(value) > MAX_LORAS:
        raise PresetError(f"loras must be a list of at most {MAX_LORAS}")
    out: dict[str, dict[str, Any]] = {}
    for x in value:
        name = str(x.get("name") or "").strip() if isinstance(x, dict) else ""
        if not name or not _number(x.get("strength")) or abs(x["strength"]) > 10:
            raise PresetError("each LoRA needs a name and a strength")
        out.setdefault(
            model_stem(name), {"name": name, "strength": round(float(x["strength"]), 2)}
        )
    return list(out.values())


def _sampling(value: Any) -> dict[str, Any] | None:
    if value is None:
        return None
    if not isinstance(value, dict):
        raise PresetError("sampling must be an object")
    out: dict[str, Any] = {}
    for key, kind in _SAMPLING.items():
        v = value.get(key)
        if v is None or v == "":
            continue
        if not (isinstance(v, str) if kind is str else _number(v)):
            raise PresetError(f"{key} isn't valid")
        out[key] = kind(v)
    return out


def clean(patch: dict[str, Any], *, new: bool) -> dict[str, Any]:
    """A style from the API. ``negative`` and ``sampling`` are null where the
    style leaves them alone. Pure."""
    out: dict[str, Any] = {}
    if "name" in patch or new:
        out["name"] = clean_name(patch)
    if "checkpoint" in patch or new:
        out["checkpoint"] = str(patch.get("checkpoint") or "").strip()
        if not out["checkpoint"]:
            raise PresetError("checkpoint is required")
    if "loras" in patch or new:
        out["loras"] = _loras(patch.get("loras") or [])
    if "words" in patch or new:
        out["words"] = _text(patch.get("words"), "words")
    if "negative" in patch:
        negative = patch["negative"]
        out["negative"] = None if negative is None else _text(negative, "negative")
    if "sampling" in patch:
        out["sampling"] = _sampling(patch["sampling"])
    for key in ("cover", "workflow"):
        if key in patch:
            out[key] = str(patch[key]) if patch[key] else None
    return out


# -- The images made in one -------------------------------------------------------


def _stack(loras: Iterable[tuple[str, float | None]]) -> frozenset[tuple[str, float]]:
    """LoRAs as a set to compare: the order they load in says nothing."""
    return frozenset(
        (model_stem(n), round(1.0 if s is None else s, 2)) for n, s in loras
    )


async def _by_models(
    conn: AsyncConnection, checkpoints: set[str]
) -> dict[tuple[str, frozenset[tuple[str, float]]], list[str]]:
    """The visible images of these checkpoints (by key), by checkpoint and
    LoRAs: the best first, as a cover goes."""
    spelled = [
        n
        for n in (
            await conn.execute(
                sa.select(_I.gen_model).where(_I.gen_model.is_not(None)).distinct()
            )
        ).scalars()
        if ckpt_key(n) in checkpoints
    ]
    if not spelled:
        return {}
    mine = (_I.gen_model.in_(spelled), visibility.visible())
    loras: dict[str, list[tuple[str, float | None]]] = defaultdict(list)
    for image_id, name, strength in await conn.execute(
        sa.select(_L.image_id, _L.name, _L.strength)
        .select_from(t.image_loras.join(t.images, _I._id == _L.image_id))
        .where(*mine)
    ):
        loras[image_id].append((name, strength))
    out: dict[tuple[str, frozenset[tuple[str, float]]], list[str]] = defaultdict(list)
    for image_id, model in await conn.execute(
        sa.select(_I._id, _I.gen_model)
        .where(*mine, not_run_image(_I._id), not_private_image(_I._id))
        .order_by(
            covers.landscape(),
            sa.func.coalesce(_I.score, 0).desc(),
            _I.mtime.desc(),
            _I._id.desc(),
        )
    ):
        out[ckpt_key(model), _stack(loras.get(image_id, ()))].append(image_id)
    return out


def terms_of(words: str) -> set[str]:
    """A style's words as prompt terms are kept, which embeddings aren't among.
    Pure."""
    return set(tokenize_prompt(words, source="comfyui"))


def _split(ids: list[str]) -> Iterator[list[str]]:
    """``ids`` in lists a query can bind: SQLite takes 32766 values."""
    return (ids[i : i + 10_000] for i in range(0, len(ids), 10_000))


async def _saying(conn: AsyncConnection, images: list[str], words: str) -> list[str]:
    """Those of ``images`` whose prompts say two thirds of ``words``."""
    terms = terms_of(words)
    if not terms or not images:
        return []
    found: set[str] = set()
    for ids in _split(images):
        said = await conn.execute(
            sa.select(_T.image_id)
            .where(_T.term.in_(terms), _T.image_id.in_(ids))
            .group_by(_T.image_id)
            .having(sa.func.count() * 3 >= len(terms) * 2)
        )
        found.update(said.scalars())
    return [i for i in images if i in found]


async def _shown(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """With how many images each made, and a cover: the one it was saved
    from, else the best of those."""
    if not rows:
        return rows
    async with async_conn() as conn:
        made = await _by_models(conn, {ckpt_key(r["checkpoint"]) for r in rows})
        saved = [r["cover"] for r in rows if r["cover"]]
        there = set(
            (
                await conn.execute(
                    sa.select(_I._id).where(_I._id.in_(saved), visibility.visible())
                )
            ).scalars()
        )
        for r in rows:
            stack = _stack((x["name"], x["strength"]) for x in r["loras"])
            images = made.get((ckpt_key(r["checkpoint"]), stack), [])
            if not stack:
                images = await _saying(conn, images, r["words"])
            r["images"] = len(images)
            if r["cover"] not in there:
                r["cover"] = images[0] if images else None
    urls = await thumb_version.urls(r["cover"] for r in rows)
    for r in rows:
        r["thumb_url"] = urls.get(r["cover"] or "")
        # Where its texts hold words the sensitivity filter hides.
        r["hidden_spans"] = {
            k: sensitivity_filter.hidden_prompt_spans(r[k], "comfyui")
            for k in ("words", "negative")
        }
    return rows


#: The last styles deleted, as they were, for an Undo right after.
_deleted: OrderedDict[str, dict[str, Any]] = OrderedDict()


class _Styles(Store):
    async def delete(self, preset_id: str) -> bool:
        st = self.table
        async with async_tx() as conn:
            row = (
                await conn.execute(sa.select(st).where(st.c._id == preset_id))
            ).first()
            if row is None:
                return False
            await conn.execute(sa.delete(st).where(st.c._id == preset_id))
        _deleted[preset_id] = dict(row._mapping)
        while len(_deleted) > 20:
            _deleted.popitem(last=False)
        return True

    async def restore(self, style_id: str) -> dict[str, Any] | None:
        """A style just deleted, back as it was: what is in it still is."""
        row = _deleted.pop(style_id, None)
        if row is None:
            return None
        async with async_tx() as conn:
            await conn.execute(sa.insert(self.table).values(**row))
        return (await _shown([dict(row)]))[0]

    async def listing(self) -> list[dict[str, Any]]:
        return await _shown(await super().listing())

    async def create(self, body: dict[str, Any]) -> dict[str, Any]:
        return (await _shown([await super().create(body)]))[0]

    async def update(
        self, preset_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        row = await super().update(preset_id, patch)
        return (await _shown([row]))[0] if row else None


store = _Styles(
    t.styles,
    clean,
    [sa.func.lower(t.styles.c.name), t.styles.c._id],
    defaults={"negative": None, "sampling": None, "cover": None, "workflow": None},
)


# -- An image's style words -------------------------------------------------------

#: Prompts before what repeats in them says anything.
MIN_PROMPTS = 3
REPEATED = 0.9
#: Parts of the scene that say how it is drawn, and what it is of.
DRAWN = frozenset({"style", "lighting", "quality"})
SUBJECT = frozenset(
    {"subject", "hair", "eyes", "expression", "body", "attire", "pose", "background"}
)
#: How a picture is shown, said of every one with the same models or not.
_RATING = re.compile(r"^(rating[_ :]?)?(safe|general|sensitive|questionable|explicit)$")


def is_style(section: str | None, known: bool, seen: int, prompts: int) -> bool:
    """Whether a prompt's word is of its style: one that says how to draw
    (by its ``section``, or ``known`` as boilerplate or a LoRA's trigger
    word), or one in nearly all ``prompts`` of the same models that isn't
    about the subject. Pure."""
    if known or section in DRAWN:
        return True
    return (
        prompts >= MIN_PROMPTS and seen >= REPEATED * prompts and section not in SUBJECT
    )


def _boilerplate(entries: Iterable[str]) -> re.Pattern[str]:
    each = (
        re.escape("_".join(e.lower().split())).replace(r"\*", ".*") for e in entries
    )
    return re.compile(f"(?:{'|'.join(each) or '(?!)'})")


async def words_of(image_id: str) -> dict[str, Any] | None:
    """An image's prompt words in the order written, each with its weight,
    whether it is taken for the style's, and in how many of the ``prompts``
    made with the same checkpoint and LoRAs it is. With the sampling it was made
    with, as ComfyUI names it. None for an image that isn't there to see."""
    async with async_conn() as conn:
        gen = await conn.scalar(
            sa.select(_I.gen).where(_I._id == image_id, visibility.visible())
        )
        if not isinstance(gen, Mapping):
            return None
        model, loras = gen.get("model"), gen.get("loras") or []
        stack = _stack((x["name"], x.get("strength")) for x in loras)
        made = await _by_models(conn, {ckpt_key(model)}) if model and stack else {}
        same = made.get((ckpt_key(model), stack), []) if model else []
        seen: Counter[str] = Counter()
        prompts: set[str] = set()
        if same:
            of: list[str] = []
            for ids in _split(same):
                for i, text in await conn.execute(
                    sa.select(_I._id, sa.func.json_extract(_I.gen, "$.prompt")).where(
                        _I._id.in_(ids)
                    )
                ):
                    # A batch of one prompt says a thing once.
                    if text and text not in prompts:
                        prompts.add(text)
                        of.append(i)
            for ids in _split(of):
                said = await conn.execute(
                    sa.select(_T.term, sa.func.count())
                    .where(_T.image_id.in_(ids))
                    .group_by(_T.term)
                )
                for term, n in said:
                    seen[term] += n
        links = t.civitai_links.c
        triggers = {
            term
            for (words,) in await conn.execute(
                sa.select(links.words).where(
                    links.kind == "lora", links.key.in_([s for s, _ in stack])
                )
            )
            for entry in words or []
            for term in terms_of(entry)
        }
    sampling = await image_sampling(image_id)
    # An A1111 image says it in its text, which that leaves out.
    if gen.get("clip_skip") is not None:
        sampling = {"clip_skip": gen["clip_skip"], **sampling}
    terms = [x for x in gen.get("prompt_terms") or [] if not _RATING.match(x)]
    terms = [x for x in terms if sensitivity_filter.text_allowed(x.replace("_", " "))]
    placed = (await tag_views.place(terms))["names"]
    known = _boilerplate((await tag_settings.get_tag_settings())["boilerplate"])
    weights = gen.get("prompt_weights") or {}
    written = " ".join(
        re.sub(r"[\\_]+", " ", str(gen.get("prompt") or "").lower()).split()
    )

    def at(term: str) -> int:
        found = written.find(term.replace("_", " "))
        return found if found >= 0 else len(written)

    return {
        "prompts": len(prompts),
        "sampling": sampling,
        "words": [
            {
                "term": x,
                "weight": weights.get(x, 1.0),
                "style": is_style(
                    placed.get(x, {}).get("section"),
                    x in triggers or bool(known.fullmatch(x)),
                    seen[x],
                    len(prompts),
                ),
                "seen": seen[x],
            }
            for x in sorted(terms, key=at)
        ],
    }
