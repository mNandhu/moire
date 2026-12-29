"""Who a prompt is of: the characters it names, however they are spelled, and
the one whose look it describes."""

from __future__ import annotations

import asyncio

import pytest

from moire.services.generate import character_guess
from moire.services.tags import categories as tag_categories

HU_TAO = "hu_tao_(genshin_impact)"
YOIMIYA = "yoimiya_(genshin_impact)"
HESTIA = "hestia_(danmachi)"

LOOKS = {
    "a": ["red_eyes", "twintails", "flower-shaped_pupils", "brown_hair"],
    "b": ["blue_eyes", "short_hair", "blonde_hair", "ahoge"],
    "c": ["red_eyes", "short_hair", "black_hair", "fang"],
    "none": [],
}


def by_look(*tags, looks=LOOKS):
    found = character_guess.by_look(set(tags), looks)
    return found and found[0]


def test_a_look_takes_several_telling_tags():
    said = {"1girl", "red_eyes", "twintails", "flower-shaped_pupils", "smile"}
    assert character_guess.by_look(said, LOOKS) == (
        "a",
        ["red_eyes", "twintails", "flower-shaped_pupils"],
    )
    assert by_look("red_eyes", "twintails") is None
    assert by_look() is None


def test_another_hair_colour_is_another_person():
    said = ("red_eyes", "twintails", "flower-shaped_pupils")
    assert by_look(*said, "brown_hair") == "a"
    assert by_look(*said, "blue_hair") is None


def test_no_guess_between_two_alike_or_of_two_people():
    said = ("red_eyes", "twintails", "flower-shaped_pupils")
    assert by_look(*said, looks={**LOOKS, "twin": LOOKS["a"]}) is None
    assert by_look(*said, "2girls") is None


@pytest.fixture
def listed(monkeypatch):
    async def load():
        return tag_categories.vocab(
            {HU_TAO, YOIMIYA, HESTIA},
            {"red_eyes", "twintails", "flower-shaped_pupils", "smile"},
            {"red_eyes", "twintails", "flower-shaped_pupils", "smile"},
        )

    monkeypatch.setattr(tag_categories, "load", load)


def _library(seed):
    look = ("red_eyes", "twintails", "flower-shaped_pupils")
    for i in range(4):
        seed(f"L1:h{i}", tags=(HU_TAO, *look))
        seed(f"L1:d{i}", tags=(HESTIA,))
        seed(f"L1:x{i}", tags=("smile",))
        seed(f"L1:y{i}", tags=("smile",))


async def _split(client, prompt):
    r = await client.post("/generate/prompt-characters", json={"prompt": prompt})
    assert r.status_code == 200, r.text
    return r.json()["characters"], r.json()["prompt"]


async def _guess(client, prompt, *picked):
    body = {"prompt": prompt, "picked": picked}
    r = await client.post("/generate/character-guess", json=body)
    assert r.status_code == 200, r.text
    return [(g["tag"], g["by"]) for g in r.json()]


@pytest.mark.parametrize(
    "name",
    ["hu tao", "Hu Tao", "hutao", "(hu tao:1.2)", "hu tao \\(genshin impact\\)"],
)
async def test_a_name_however_it_is_spelled(client, seed, listed, name):
    await asyncio.to_thread(_library, seed)
    got = await _split(client, f"<lora:x:1>, {name}, red eyes, smile")
    assert got == ([HU_TAO], "smile")


async def test_a_listed_character_the_library_has_no_image_of(client, seed, listed):
    await asyncio.to_thread(_library, seed)
    assert await _split(client, "yoimiya \\(genshin impact\\), smile") == (
        [YOIMIYA],
        "smile",
    )
    # Her first name alone may be any word, unless the series is there.
    assert await _split(client, "yoimiya, smile") == ([], "yoimiya, smile")
    got = await _split(client, "yoimiya, genshin impact, smile")
    assert got == ([YOIMIYA], "genshin impact, smile")
    r = await client.get(f"/generate/recipes/{YOIMIYA}")
    assert r.status_code == 200
    assert (r.json()["count"], r.json()["identity"]) == (0, [])


async def test_one_made_by_hand_is_found_by_name(client, listed):
    await client.post("/tags/characters", json={"tag": "my_oc"})
    assert await _split(client, "my oc, smile") == (["my_oc"], "smile")


async def test_guesses(client, seed, listed):
    await asyncio.to_thread(_library, seed)
    # One word may mean something else, so it is offered, not taken.
    assert await _split(client, "hestia, smile") == ([], "hestia, smile")
    assert await _guess(client, "hestia, smile") == [(HESTIA, "name")]
    said = "A portrait of Hu Tao in the rain."
    assert await _guess(client, said, HESTIA) == [(HU_TAO, "name")]
    assert await _guess(client, "hu tao, smile", HU_TAO) == []
    look = "red eyes, twintails, flower-shaped pupils, smile"
    assert await _guess(client, look) == [(HU_TAO, "look")]
    assert await _guess(client, look, HESTIA) == []
    # A tag the user took out of their look is no sign of them.
    await client.put(f"/generate/recipes/{HU_TAO}", json={"dropped": ["twintails"]})
    assert await _guess(client, look) == []
