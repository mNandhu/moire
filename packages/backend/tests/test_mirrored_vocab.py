"""Vocabularies kept by hand in both Python and TypeScript must stay equal.

Each test reads the frontend source table and compares it to the backend one,
so adding a colour, kaomoji, facet, merge kind, board section, feed sort or
thumbnail size on one side fails here until the other side follows."""

import json
import re
from pathlib import Path
from typing import get_args

import pytest

from moire.services.characters import attire, look as character_look
from moire.services.tags import canon as tag_canon, categories as tag_categories
from moire.services.tags.names import KAOMOJIS, canonical_name

SRC = Path(__file__).resolve().parents[2] / "frontend" / "src"


def _src(name: str) -> str:
    return (SRC / name).read_text(encoding="utf-8")


def _block(src: str, opener: str) -> str:
    """The text from ``opener`` to the first line that closes it."""
    start = src.index(opener)
    end = re.compile(r"^(\]\)|\]|\}\)|\}|\]\);|\};)\s*;?\s*$", re.M).search(src, start)
    assert end, opener
    return src[start : end.start()]


def _quoted(block: str) -> list[str]:
    return re.findall(r'"([^"]+)"', block)


def test_colour_table_matches():
    block = _block(_src("features/tags/lib/tagColour.ts"), "const COLOURS")
    ts = {
        name: tuple(int(n) for n in nums)
        for name, *nums in re.findall(
            r"^\s+(\w+): \[(\d+), (\d+), (\d+)\],", block, re.M
        )
    }
    assert {k: v for k, v in ts.items() if k in character_look.COLOURS} == (
        character_look.COLOURS
    )
    assert set(ts) - set(character_look.COLOURS) == set(character_look.NEUTRALS)


def test_multicolour_tags_match():
    block = _block(_src("features/tags/lib/tagColour.ts"), "const MULTICOLOUR")
    py = set().union(*character_look.MULTICOLOUR.values())
    assert set(_quoted(block)) == py


COLOUR_WORD = json.loads(
    (Path(__file__).parent / "fixtures" / "mirrored" / "colour_word.json").read_text(
        encoding="utf-8"
    )
)


@pytest.mark.parametrize("case", COLOUR_WORD["cases"], ids=lambda c: c["tag"])
def test_colour_word_reads_the_shared_cases(case):
    # tagColour.test.ts reads the same file through colourWord.
    assert character_look.colour_of(case["tag"]) == case["colour"]


CHARACTER_PARTS = json.loads(
    (
        Path(__file__).parent / "fixtures" / "mirrored" / "character_parts.json"
    ).read_text(encoding="utf-8")
)


@pytest.mark.parametrize("case", CHARACTER_PARTS["cases"], ids=lambda c: c["tag"])
def test_character_parts_read_the_shared_cases(case):
    # character.test.ts reads the same file through characterName.
    parts = tag_categories.character_parts(case["tag"])
    want = (case["name"], case["series"]) if case["series"] else None
    assert parts == want


def test_kaomojis_match():
    block = _block(_src("features/tags/lib/tags.ts"), "const KAOMOJIS")
    assert set(_quoted(block)) == set(KAOMOJIS)


def test_facets_match():
    src = _src("features/tags/lib/tagColour.ts")
    union = re.search(r"export type Facet = ([^;]+);", src)
    assert union
    assert tuple(_quoted(union.group(1))) == attire.FACETS
    for table in ("FACET_LABEL", "FACET_TINT"):
        block = _block(src, f"export const {table}")
        assert tuple(re.findall(r"^\s+(\w+):", block, re.M)) == attire.FACETS


def test_merge_kinds_match():
    kinds = set()
    for line in re.findall(r"Suggestion\(.*", Path(tag_canon.__file__).read_text()):
        kinds |= set(re.findall(r'"([a-z]+)"', line))
    order = re.search(
        r"KIND_ORDER[^=]*= \[([^\]]*)\]", _src("features/tags/lib/mergeSuggestions.ts")
    )
    assert order
    assert set(_quoted(order.group(1))) == kinds
    union = re.search(
        r"export type MergeKind = ([^;]+);", _src("features/tags/lib/queries.ts")
    )
    assert union
    assert set(_quoted(union.group(1))) == kinds


def test_canonical_name_rule_matches():
    # The TS twin is one expression; pin its shape, and the Python behaviour it
    # must reproduce.
    src = _src("features/tags/lib/tags.ts")
    fn = src[src.index("export function canonicalName") :].split("\n}\n")[0]
    assert 'startsWith("<")' in fn and r"replace(/\s+/g, " in fn and '"_"' in fn
    assert canonical_name("  blue   eyes ") == "blue_eyes"
    assert canonical_name("<lora:a b:0.8>") == "<lora:a b:0.8>"


def test_ai_settings_keys_match():
    from moire.services.ai.settings import DEFAULT_AI_SETTINGS

    block = _block(_src("features/ai/lib/ai.ts"), "export type AISettings")
    ts = set(re.findall(r"^\s+(\w+): ", block, re.M))
    assert ts == set(DEFAULT_AI_SETTINGS)


def test_ratings_match():
    from moire.services.tags.image_tags import RATINGS

    block = _block(_src("lib/rating.ts"), "export const RATINGS")
    assert ("-", *_quoted(block)) == RATINGS


def test_board_sections_match():
    from moire.services.generate.prompt_board import SECTIONS

    union = re.search(
        r"export type BoardSection =([^;]+);", _src("features/generate/lib/queries.ts")
    )
    assert union
    assert tuple(_quoted(union.group(1))) == SECTIONS


def test_feed_sorts_match():
    from moire.services.images.feed import SORTS

    src = _src("features/images/lib/imageFilter.ts")
    union = re.search(r"export type FeedSort = ([^;]+);", src)
    assert union
    assert tuple(_quoted(union.group(1))) == tuple(SORTS)
    listed = re.search(r"const SORTS: readonly FeedSort\[\] = \[([^\]]*)\]", src)
    assert listed
    assert tuple(_quoted(listed.group(1))) == tuple(SORTS)
    # The sort switch offers every order.
    block = _block(
        _src("features/images/components/SortControl.tsx"), "export const SORT_OPTIONS"
    )
    assert tuple(re.findall(r'value: "(\w+)"', block)) == tuple(SORTS)


def test_thumb_sizes_match():
    from moire.api.image_media import ThumbSize

    # No TS union: each size is a helper in media.ts that adds its query.
    # Comment lines are skipped so a stale doc mention cannot stand in for a
    # helper that is gone.
    code = "\n".join(
        line
        for line in _src("lib/media.ts").splitlines()
        if not line.lstrip().startswith(("//", "*", "/*"))
    )
    assert set(re.findall(r"size=(\w+)", code)) == set(get_args(ThumbSize))


def test_prompt_vocab_matches_fixture():
    """The splitter's word lists, shared with promptOutline.test.ts."""
    from moire.services.metadata import prompt_parse as pp

    fx = json.loads(
        (
            Path(__file__).parent / "fixtures" / "mirrored" / "prompt_vocab.json"
        ).read_text(encoding="utf-8")
    )
    assert pp._JOINERS == set(fx["joiners"])
    assert pp._PROSE_WORDS == set(fx["prose_words"])
    assert pp._ABBREV == set(fx["abbrev"])
    assert KAOMOJIS == set(fx["kaomojis"])
    assert pp._EMOTICONS == set(fx["kaomojis"]) | set(fx["emoticons_extra"])


BASE_FITS = json.loads(
    (Path(__file__).parent / "fixtures" / "mirrored" / "base_fits.json").read_text(
        encoding="utf-8"
    )
)


@pytest.mark.parametrize("case", BASE_FITS["cases"], ids=lambda c: c["case"])
def test_base_model_fits_reads_the_shared_cases(case):
    # baseModels.test.ts reads the same file through its own fits.
    from moire.services.metadata import base_models

    assert {b["name"]: b["parent"] for b in BASE_FITS["bases"]} == base_models.KNOWN
    assert base_models.fits(case["supported"], case["base"]) is case["fits"]


def test_assistant_limits_and_facets_match():
    from moire.api import llm, llm_advice
    from moire.services.llm import brief, memory

    def longest(model, field: str) -> int:
        return next(
            m.max_length
            for m in model.model_fields[field].metadata
            if hasattr(m, "max_length")
        )

    src = _src("features/llm/lib/limits.ts")
    facets = re.search(r"const FACETS = \[([^\]]*)\]", src)
    assert facets and tuple(_quoted(facets.group(1))) == memory.FACETS
    assert dict(re.findall(r"const (\w+_MAX) = (\d+);", src)) == {
        k: str(v)
        for k, v in {
            "MEMORY_TEXT_MAX": memory.MAX_TEXT,
            "BRIEF_ITEMS_MAX": brief.MAX_ITEMS,
            "BRIEF_VERDICTS_MAX": brief.MAX_VERDICTS,
            "MESSAGE_MAX": longest(llm.MessageBody, "text"),
            "CONTEXT_MAX": longest(llm.MessageBody, "conversation"),
            "BASELINE_PROMPT_MAX": longest(brief.Brief, "baseline_prompt"),
            "ADVICE_PROMPT_MAX": longest(llm_advice.AdviceBody, "prompt"),
        }.items()
    }
