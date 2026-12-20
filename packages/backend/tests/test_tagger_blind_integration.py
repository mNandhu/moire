"""The image view marks prompt tags the tagger's word list doesn't have: it
can never see them, so "prompted, not seen" says nothing about the image."""

import pytest

from moire.services.tags import categories as tag_categories


@pytest.mark.asyncio
async def test_prompt_tags_outside_the_taggers_words_are_listed(
    seed, client, monkeypatch
):
    seed(
        "L1:a.png",
        tags=(
            "smile",
            "prompt:smile",
            "prompt:made_up",
            "prompt:sensitive",
            "prompt:hero_(series)",
        ),
    )
    vocab = tag_categories.vocab({"hero_(series)"}, {"smile"}, {"smile"})

    async def load():
        return vocab

    monkeypatch.setattr(tag_categories, "load", load)
    got = (await client.get("/images/L1:a.png")).json()
    # A rating word is what the tagger rates, not a tag it looks for.
    assert got["tagger_blind"] == ["made_up"]


@pytest.mark.asyncio
async def test_without_a_tagger_nothing_is_marked(seed, client, monkeypatch):
    seed("L1:a.png", tags=("prompt:made_up",))

    async def load():
        return tag_categories.EMPTY

    monkeypatch.setattr(tag_categories, "load", load)
    assert (await client.get("/images/L1:a.png")).json()["tagger_blind"] == []
