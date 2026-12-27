"""Extraction settings: the keywords prompt guessing scores texts by
(:mod:`services.metadata.prompt_guess`), and :class:`ExtractionConfig`, everything
extraction reads besides a signature's ruleset.

Keywords are stored in the ``app_settings`` row "extraction". Until the user
saves lists, the defaults apply, so improving the defaults reaches everyone who
hasn't customised theirs. Saving reprojects every image, since a changed list
can guess (or stop guessing) any image whose graph has no readable prompt.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn, sync_conn
from ..ai import settings as ai_settings
from .. import app_settings
from . import model_aliases, prompt_guess
from .model_names import Renamed
from ..tags import rules as tag_rules

_ROW = "extraction"


@dataclass(frozen=True)
class ExtractionConfig:
    """What deriving ``gen.*`` reads besides the ruleset: the guessing
    keywords, the positive-only switch (stored with the AI settings) and the
    merge and split rules (``from -> [to, ...]``, see services/tags/rules.py).
    Reprojection and the rules preview both load it here and derive through
    :func:`services.metadata.gen_metadata.derive`, so they can't disagree."""

    keywords: prompt_guess.Keywords
    positive_only: bool
    rules: dict[str, list[str]]
    #: Model files renamed since (`model_names.name_now`). Never in a stamp:
    #: a rename derives the images it concerns itself.
    renamed: Renamed = field(default_factory=dict)


def _lists(doc: dict | None) -> tuple[list[str], list[str]]:
    doc = doc or {}
    pos, neg = doc.get("guess_positive"), doc.get("guess_negative")
    return (
        list(pos) if isinstance(pos, list) else list(prompt_guess.DEFAULT_POSITIVE),
        list(neg) if isinstance(neg, list) else list(prompt_guess.DEFAULT_NEGATIVE),
    )


def _keywords(doc: dict | None) -> prompt_guess.Keywords:
    pos, neg = _lists(doc)
    return prompt_guess.Keywords(frozenset(pos), frozenset(neg))


def _config(keywords_doc, ai_doc, rules, renamed) -> ExtractionConfig:
    return ExtractionConfig(
        keywords=_keywords(keywords_doc),
        positive_only=ai_settings.prompt_positive_only(ai_doc),
        rules=rules,
        renamed=renamed,
    )


def load_sync() -> ExtractionConfig:
    """The stored extraction config, for the reprojection thread."""
    with sync_conn() as conn:
        return _config(
            conn.execute(app_settings.doc_stmt(_ROW)).scalar(),
            conn.execute(app_settings.doc_stmt(ai_settings.ROW)).scalar(),
            tag_rules.load_rules_sync(conn),
            model_aliases.load_sync(conn),
        )


async def load() -> ExtractionConfig:
    """The stored extraction config, for the rules preview."""
    async with async_conn() as conn:
        return _config(
            (await conn.execute(app_settings.doc_stmt(_ROW))).scalar(),
            (await conn.execute(app_settings.doc_stmt(ai_settings.ROW))).scalar(),
            await tag_rules.load_rules(conn),
            await model_aliases.load(conn),
        )


async def get_settings() -> dict[str, Any]:
    async with async_conn() as conn:
        doc = (await conn.execute(app_settings.doc_stmt(_ROW))).scalar()
        guessed = (
            await conn.execute(
                sa.select(sa.func.count()).where(
                    sa.func.json_array_length(t.images.c.gen, "$.guessed") > 0
                )
            )
        ).scalar_one()
    pos, neg = _lists(doc)
    return {
        "guess_positive": pos,
        "guess_negative": neg,
        "default_positive": list(prompt_guess.DEFAULT_POSITIVE),
        "default_negative": list(prompt_guess.DEFAULT_NEGATIVE),
        "guessed_images": guessed,
    }


async def set_keywords(positive: Any, negative: Any) -> None:
    doc = {
        "guess_positive": prompt_guess.clean_keywords(positive),
        "guess_negative": prompt_guess.clean_keywords(negative),
    }
    await app_settings.write(_ROW, doc)
