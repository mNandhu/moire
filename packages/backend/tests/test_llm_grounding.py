"""What the LLM writes is read as prompt syntax and held to the sensitivity
filter: a weight or an escape never hides a tag from it."""

from collections import Counter
from unittest.mock import AsyncMock, Mock

import pytest
import sqlalchemy as sa

from moire.database import db, schema as t
from moire.services.llm import (
    changes as edit_changes,
    client,
    feedback,
    clash,
    edit_loop,
    editor,
    style,
    turns,
    vocab,
    writer,
)
from moire.services.metadata.prompt_parse import prompt_pieces
from moire.services.tags import sensitivity as tag_sensitivity, sensitivity_filter

# A neutral stand-in for a tag above the filter.
HIDDEN = "secret_thing"


@pytest.fixture
def filter_on(monkeypatch):
    monkeypatch.setattr(sensitivity_filter, "_max", 0)
    monkeypatch.setattr(
        tag_sensitivity, "level_of", lambda tag: 3 if tag.lower() == HIDDEN else 0
    )


def test_prompt_pieces_read_weights_escapes_and_prose():
    got = prompt_pieces(
        "(red_dress:1.2), hu tao \\(genshin impact\\), <lora:x:0.8>, smile,"
        " she is standing alone in the rain"
    )
    assert got[0] == ("red_dress", "tag", 1.2)
    assert got[1] == ("hu_tao_(genshin_impact)", "tag", 1.0)
    assert ("smile", "tag", 1.0) in got
    assert got[-1][1] == "prose"
    assert not any("lora" in name for name, _, _ in got)


def test_free_text_naming_a_hidden_tag_is_not_allowed(filter_on):
    assert sensitivity_filter.text_allowed("a quiet walk at dusk")
    assert not sensitivity_filter.text_allowed("The Secret Thing at dusk")
    assert not sensitivity_filter.text_allowed("secret_thing")


@pytest.mark.parametrize(
    "text, ok",
    [
        ("Prompt -secret_thing", False),
        ("Prompt +rain, -secret_thing (the user's own edit)", False),
        ("Prompt +mist_(series)", False),
        ("Prompt mist_(series):1.2 → mist_(series)", False),
        (r"tree, (mist \(series\):1.2), hat", False),
        ("the mist (series) one", False),
        ("Prompt -mist, +rose_(series)", True),
        ("(mist:1.2), rain (soft)", True),
    ],
)
def test_a_change_naming_a_hidden_tag_is_not_allowed(monkeypatch, filter_on, text, ok):
    monkeypatch.setattr(
        tag_sensitivity, "level_of", lambda t: 3 * (t in (HIDDEN, "mist_(series)"))
    )
    assert sensitivity_filter.text_allowed(text) is ok


def test_free_text_is_always_allowed_with_the_filter_off(monkeypatch):
    monkeypatch.setattr(sensitivity_filter, "_max", None)
    assert sensitivity_filter.text_allowed(f"{HIDDEN} at dusk")


def _grounding():
    g = Mock()
    g.boilerplate.return_value = False
    g.status.side_effect = lambda t: {"tag": t, "status": "known"}
    return g


@pytest.mark.asyncio
async def test_a_weighted_hidden_tag_is_hidden_and_weights_kept(monkeypatch, filter_on):
    reply = {
        "title": "Secret thing at dusk",
        "prompt": f"({HIDDEN}:1.3), smile, (rain:1.2), a {HIDDEN.replace('_', ' ')} in a quiet field",
    }
    monkeypatch.setattr(
        client, "run_tools", AsyncMock(return_value=([], '{"x": 1}', False))
    )
    monkeypatch.setattr(client, "parse_json", Mock(return_value=reply))
    out = await writer._one(Mock(), _grounding(), "", [], 0.7, [])
    assert out["terms"] == [
        {"tag": "smile", "status": "known"},
        {"tag": "rain", "status": "known", "weight": 1.2},
    ]
    assert out["hidden"] == 2
    assert out["title"] == ""
    assert "negative" not in out


async def _written(monkeypatch, prompt, intent, layers, picked=("miko",)):
    look = AsyncMock(return_value={"identity": [], "gender": "girl"})
    monkeypatch.setattr(edit_loop.Session, "look", look)
    monkeypatch.setattr(
        client, "run_tools", AsyncMock(return_value=([], '{"x": 1}', False))
    )
    monkeypatch.setattr(client, "parse_json", Mock(return_value={"prompt": prompt}))
    monkeypatch.setattr(clash, "clashes", AsyncMock(return_value=[]))
    monkeypatch.setattr(writer, "one_person", lambda p, *_: p)
    out = await writer._one(
        Mock(), _grounding(), "", [], 0.7, [*picked], intent=intent, layers=layers
    )
    return [t["tag"] for t in out["terms"]]


async def test_a_written_prompt_leaves_out_what_the_character_brings(monkeypatch):
    layers = "Miko: miko, blonde_hair, very_long_hair\nMiko outfit (Beach): sun_hat"
    wrote = "miko, long_hair, red hair, sun_hat, beach, smile"
    # Neither their own tags again, nor another length or colour of hair.
    got = await _written(monkeypatch, wrote, "at the beach", layers)
    assert got == ["beach", "smile"]
    # Unless it was asked for.
    got = await _written(monkeypatch, wrote, "at the beach with red hair", layers)
    assert got == ["red_hair", "beach", "smile"]
    # With two of them it could be the other's.
    got = await _written(monkeypatch, wrote, "beach", layers, ("miko", "rin"))
    assert got == ["long_hair", "red_hair", "beach", "smile"]


async def test_a_prompt_is_written_knowing_the_look_and_outfit(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(
        client, "probe", AsyncMock(return_value={"vision": False, "model": "m"})
    )
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=Mock()))
    monkeypatch.setattr(style, "sparks", Mock(return_value=[]))
    one = AsyncMock(return_value={})
    monkeypatch.setattr(writer, "_one", one)
    layers = "Miko: miko, ahoge\nMiko outfit (Beach): sun_hat"
    await writer.write("a pier", use_taste=False, characters=["miko"], layers=layers)
    assert layers in one.call_args.args[3][0]["text"]


@pytest.mark.asyncio
async def test_an_edit_reads_a_weighted_addition(monkeypatch):
    g = _grounding()
    got = edit_changes.validated_changes(
        [{"before": "smile", "after": "(grin:1.1), \\(sparkles\\)"}], ["smile"], g
    )
    assert got == [
        {"before": "smile", "after": "grin"},
        {"before": "", "after": "(sparkles)"},
    ]


@pytest.mark.asyncio
async def test_one_failed_variant_keeps_the_others():
    async def ok():
        return {"title": "a"}

    async def bad():
        raise client.LlmError("boom")

    assert await turns.some_of([ok(), bad(), ok()]) == [{"title": "a"}, {"title": "a"}]
    with pytest.raises(client.LlmError):
        await turns.some_of([bad()])


def test_a_served_check_leaves_out_what_the_filter_hides(filter_on):
    result = {
        "summary": f"A {HIDDEN.replace('_', ' ')} by a lake.",
        "missed": [
            {
                "tag": "lake",
                "verdict": "partial",
                "regions": [[0, 0, 0.2, 0.3]],
                "note": f"no {HIDDEN}",
            }
        ],
        "unwanted": [{"what": HIDDEN, "note": "x"}, {"what": "clutter", "note": "y"}],
        "fixes": [
            {"op": "add", "tag": HIDDEN, "where": "positive", "why": ""},
            {"op": "add", "tag": "lake", "where": "positive", "why": f"more {HIDDEN}"},
        ],
    }
    got = feedback.shown(result)
    assert got["summary"] == ""
    assert got["missed"][0]["note"] == ""
    assert "regions" not in got["missed"][0]
    assert got["unwanted"] == [{"what": "clutter", "note": "y"}]
    assert got["fixes"] == [
        {"op": "add", "tag": "lake", "where": "positive", "why": ""}
    ]


def test_verdicts_are_read_as_stored_names():
    out = feedback.shaped(
        {
            "missed": [
                {"tag": "blue eyes", "verdict": "absent", "note": ""},
                {"tag": "blue_eyes", "verdict": "partial", "note": ""},
            ]
        },
        ["blue_eyes"],
    )
    assert out["missed"] == [{"tag": "blue_eyes", "verdict": "absent", "note": ""}]


def test_an_alias_says_what_it_was_read_from():
    from moire.services.llm.vocab import Grounding
    from moire.services.tags import danbooru

    tags = danbooru.TagList(
        tags={"t-shirt": (0, 5000), "smile": (0, 9000)},
        aliases={"tshirt": "t-shirt"},
    )
    g = Grounding(
        danbooru=tags,
        tagger=frozenset(),
        characters=frozenset(),
        library=Counter(),
        liked=Counter(),
        liked_images=0,
        all_images=0,
        boilerplate=lambda t: False,
        resolver=Mock(),
    )
    assert g.status("smile") == {"tag": "smile", "status": "known"}
    assert g.status("tshirt") == {"tag": "t-shirt", "status": "fixed", "from": "tshirt"}


@pytest.mark.asyncio
async def test_the_edit_looks_up_whole_words_only(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(client, "probe", AsyncMock(return_value={"vision": False}))
    g = _grounding()
    g.status.side_effect = lambda t: {"tag": t, "status": "unknown"}
    g.danbooru.tags = {}
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(
        client, "chat_json", AsyncMock(return_value={"changes": [], "reason": "x"})
    )
    looked = Mock(return_value="")
    monkeypatch.setattr(edit_loop, "tag_options", looked)
    await editor.edit("make that smaller", "hat", ["hat"], "", 1, [])
    looked.assert_not_called()
    await editor.edit("make the hat smaller", "hat", ["hat"], "", 1, [])
    assert looked.call_args.args[1] == ["hat"]


@pytest.mark.asyncio
async def test_a_route_says_when_no_llm_is_set_up(client, monkeypatch):
    from moire.services.llm import client as llm_client

    monkeypatch.setattr(llm_client, "config", Mock(return_value=None))
    r = await client.post("/llm/feedback/L1:a.png")
    assert r.status_code == 409


def _real_grounding(tags, library=()):
    from moire.services.llm.vocab import Grounding
    from moire.services.tags import danbooru

    return Grounding(
        danbooru=danbooru.TagList(tags=tags, aliases={}),
        tagger=frozenset(),
        characters=frozenset(),
        library=Counter(library),
        liked=Counter(),
        liked_images=0,
        all_images=0,
        boilerplate=lambda t: False,
        resolver=Mock(suggest=Mock(return_value=None)),
    )


def test_a_library_spelling_gives_way_to_the_plural_tag():
    g = _real_grounding({"indoors": (0, 5000), "gloves": (0, 900)}, ["indoor"])
    assert g.status("indoor") == {"tag": "indoors", "status": "fixed", "from": "indoor"}
    assert g.status("glove")["tag"] == "gloves"
    assert g.status("indoors") == {"tag": "indoors", "status": "known"}


def test_a_subject_tag_is_never_replaced_by_another_kind():
    g = _grounding()
    got = edit_changes.validated_changes(
        [
            {"before": "1girl", "after": "raincoat"},
            {"before": "red_dress", "after": "blue_dress"},
        ],
        ["1girl", "red_dress"],
        g,
    )
    assert got == [
        {"before": "", "after": "raincoat"},
        {"before": "red_dress", "after": "blue_dress"},
    ]


@pytest.mark.parametrize(
    "tags, before, after, swapped",
    [
        (["1girl", "solo"], "1girl", "cowboy_shot", False),
        (["1girl", "solo"], "solo", "close-up", False),
        (["1girl", "cowboy_shot"], "cowboy_shot", "close-up", True),
        (["1girl", "cowboy_shot"], "cowboy_shot", "2girls", False),
        (["1girl", "solo"], "1girl", "2girls", True),
        (["1girl", "1boy"], "1boy", "solo", True),
        (["1girl", "smile"], "1girl", "solo", False),
        (["1girl", "1boy"], "1boy", "", True),
    ],
)
def test_a_count_of_people_only_gives_way_to_another(tags, before, after, swapped):
    got = edit_changes.validated_changes(
        [{"before": before, "after": after}], tags, _grounding()
    )
    assert got == [{"before": before if swapped else "", "after": after}]


@pytest.mark.parametrize("backwards", [False, True])
def test_the_last_person_stays_in_any_order_of_the_edits(backwards):
    changes = [{"before": "1girl", "after": "solo"}, {"before": "1boy", "after": ""}]
    got = edit_changes.validated_changes(
        changes[::-1] if backwards else changes, ["1girl", "1boy"], _grounding()
    )
    assert {"before": "", "after": "solo"} in got
    assert {"before": "1boy", "after": ""} in got


def test_the_lookup_reads_plural_words_as_singular():
    g = _real_grounding({"hair_ribbon": (0, 5000), "smile": (0, 9000)})
    assert "hair_ribbon" in edit_changes.tag_options(g, ["ribbons_in_her_hair"])


@pytest.mark.asyncio
async def test_an_invented_tag_is_looked_up_and_what_landed_kept(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    g = _grounding()
    real = {"gift", "rope", "smile", "bow"}
    g.status.side_effect = lambda t: {
        "tag": t,
        "status": "known" if t in real else "unknown",
    }
    g.danbooru.tags = {}
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=g))
    first = {
        "changes": [
            {"before": "gift", "after": ""},
            {"before": "", "after": "rope_wrapped_body"},
        ],
        "reason": "",
    }
    second = {"choices": [1]}
    monkeypatch.setattr(client, "chat_json", AsyncMock(side_effect=[first, second]))
    looked = Mock(return_value="rope (9000)")
    monkeypatch.setattr(edit_changes, "tag_options", looked)
    out = await editor.edit(
        "wrap her in rope", "gift, smile", ["gift", "smile"], "", 1, []
    )
    assert looked.call_args.args[1] == ["rope_wrapped_body"]
    v = out["variants"][0]
    assert v["changes"] == [
        {"before": "gift", "after": ""},
        {"before": "", "after": "rope"},
    ]


@pytest.mark.asyncio
async def test_a_remix_keeps_the_weights_it_started_from(monkeypatch):
    reply = {"title": "t", "prompt": "smile, toy, (rain:1.2)"}
    monkeypatch.setattr(
        client, "run_tools", AsyncMock(return_value=([], '{"x": 1}', False))
    )
    monkeypatch.setattr(client, "parse_json", Mock(return_value=reply))
    out = await writer._one(
        Mock(), _grounding(), "", [], 0.7, [], weights={"toy": 0.7, "rain": 0.9}
    )
    assert out["terms"] == [
        {"tag": "smile", "status": "known"},
        {"tag": "toy", "status": "known", "weight": 0.7},
        {"tag": "rain", "status": "known", "weight": 1.2},
    ]


@pytest.mark.asyncio
async def test_a_check_the_image_has_moved_on_from_is_served_as_outdated(seed, client):
    import sqlalchemy as sa

    from moire.database import db, schema as t

    seed("L1:a.png", gen={"prompt": "smile"})
    with db.sync_tx() as conn:
        conn.execute(
            sa.insert(t.llm_feedback).values(
                image_id="L1:a.png",
                model="m",
                at=1.0,
                result={"summary": "old", "input": "not-this-image"},
            )
        )
    # The background checker reads it as missing, so it checks again.
    assert await feedback.cached("L1:a.png") is None
    r = await client.get("/llm/feedback/L1:a.png")
    assert r.status_code == 200
    assert r.json()["outdated"] is True
    assert r.json()["summary"] == "old"


@pytest.mark.asyncio
async def test_taste_is_kept_apart_for_hosted_and_local_models(temp_db, monkeypatch):
    from moire.services.llm import auto

    hosted = {"now": False}
    monkeypatch.setattr(client, "hosted", lambda provider=None: hosted["now"])
    assert (await auto.get_settings())["use_taste"] is True
    await auto.put_settings({"use_taste": False})
    assert (await auto.get_settings())["use_taste"] is False
    # A hosted provider starts off: the profile isn't sent unless asked.
    hosted["now"] = True
    assert (await auto.get_settings())["use_taste"] is False
    await auto.put_settings({"use_taste": True, "check_all": True})
    assert (await auto.get_settings())["use_taste"] is True
    hosted["now"] = False
    got = await auto.get_settings()
    assert got["use_taste"] is False and got["check_all"] is True
    # Leaving it out keeps it.
    await auto.put_settings({"check_all": False})
    assert (await auto.get_settings())["use_taste"] is False


def test_hosted_providers_are_the_ones_without_an_address():
    assert client.hosted("openai") and client.hosted("anthropic")
    assert not client.hosted("ollama") and not client.hosted("openai_compatible")
    assert not client.hosted("")


@pytest.mark.asyncio
async def test_write_swaps_an_invented_tag_for_a_looked_up_one(monkeypatch):
    g = _grounding()
    real = {"smile", "leg_lift", "rain"}
    g.status.side_effect = lambda t: {
        "tag": t,
        "status": "known" if t in real else "unknown",
    }
    reply = {"title": "t", "prompt": "smile, lifting_leg, (rain:1.2)"}
    monkeypatch.setattr(
        client, "run_tools", AsyncMock(return_value=([], '{"x": 1}', False))
    )
    monkeypatch.setattr(client, "parse_json", Mock(return_value=reply))
    chat = AsyncMock(
        return_value={"title": "", "prompt": "smile, leg_lift, (rain:1.2)"}
    )
    monkeypatch.setattr(client, "chat_json", chat)
    looked = Mock(return_value="leg_lift (9000)")
    monkeypatch.setattr(writer, "tag_options", looked)
    out = await writer._one(Mock(), g, "", [], 0.7, [])
    assert looked.call_args.args[1] == ["lifting_leg"]
    assert "leg_lift (9000)" in chat.call_args.args[1][-1]["content"]
    assert [t["tag"] for t in out["terms"]] == ["smile", "leg_lift", "rain"]
    assert out["terms"][2]["weight"] == 1.2
    # The first answer's title is kept.
    assert out["title"] == "t"


@pytest.mark.asyncio
async def test_write_keeps_its_draft_when_the_retry_fails(monkeypatch):
    g = _grounding()
    g.status.side_effect = lambda t: {
        "tag": t,
        "status": "known" if t == "smile" else "unknown",
    }
    reply = {"title": "t", "prompt": "smile, lifting_leg"}
    monkeypatch.setattr(
        client, "run_tools", AsyncMock(return_value=([], '{"x": 1}', False))
    )
    monkeypatch.setattr(client, "parse_json", Mock(return_value=reply))
    monkeypatch.setattr(
        client, "chat_json", AsyncMock(side_effect=client.LlmError("down"))
    )
    monkeypatch.setattr(writer, "tag_options", Mock(return_value=""))
    out = await writer._one(Mock(), g, "", [], 0.7, [])
    assert [(t["tag"], t["status"]) for t in out["terms"]] == [
        ("smile", "known"),
        ("lifting_leg", "unknown"),
    ]


@pytest.mark.asyncio
async def test_a_chat_question_is_answered_without_a_lookup(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(client, "probe", AsyncMock(return_value={"vision": False}))
    g = _grounding()
    g.status.side_effect = lambda t: {"tag": t, "status": "unknown"}
    g.danbooru.tags = {}
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=g))
    ask = AsyncMock(return_value={"reply": "Try a softer light.", "changes": []})
    monkeypatch.setattr(client, "chat_json", ask)
    looked = Mock(return_value="")
    monkeypatch.setattr(edit_loop, "tag_options", looked)
    out = await editor.edit(
        "how can we improve the hat?", "hat", ["hat"], "", 1, [], chat=True
    )
    looked.assert_not_called()
    assert ask.await_count == 1
    assert "reply" in ask.call_args.kwargs["schema"]["required"]
    (v,) = out["variants"]
    assert v["reply"] == "Try a softer light."
    assert v["changes"] == [] and v["reason"] == ""
    # Outside a chat the same empty answer is a cue to look closer.
    await editor.edit("how can we improve the hat?", "hat", ["hat"], "", 1, [])
    looked.assert_called_once()


@pytest.mark.asyncio
async def test_a_chat_write_says_something_back(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(
        client, "probe", AsyncMock(return_value={"vision": False, "model": "m"})
    )
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=_grounding()))
    monkeypatch.setattr(style, "taste", Mock(return_value={}))
    run = AsyncMock(
        return_value=(
            [],
            '{"reply": "A quiet garden it is.", "title": "Garden", "prompt": ""}',
            False,
        )
    )
    monkeypatch.setattr(client, "run_tools", run)
    out = await writer.write("a garden", use_taste=False, chat=True)
    assert out["variants"][0]["reply"] == "A quiet garden it is."
    assert "reply" in run.call_args.args[1][0]["content"]
    out = await writer.write("a garden", use_taste=False)
    assert "reply" not in out["variants"][0]


@pytest.mark.asyncio
async def test_a_character_pick_keeps_the_answer_to_the_rest(monkeypatch):
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    g = _grounding()
    g.danbooru.tags = {}
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(
        client,
        "chat_json",
        AsyncMock(
            return_value={
                "reply": "Both are there because the first draft kept them.",
                "changes": [],
                "recommend_slot": 1,
            }
        ),
    )
    monkeypatch.setattr(
        editor,
        "recommend",
        AsyncMock(
            return_value=[{"changes": [], "characters": ["x"], "reason": "Fits."}]
        ),
    )
    out = await editor.edit(
        "pick someone. why both?", "hat", ["hat"], "", 1, [], chat=True
    )
    (v,) = out["variants"]
    assert v["reply"] == "Both are there because the first draft kept them. Fits."


@pytest.mark.asyncio
async def test_a_refused_tool_round_forgets_what_it_picked(monkeypatch):
    async def run_tools(cfg, msgs, *, tools, call, temperature):
        await call("select_characters", {"tags": ["hero"], "role": "drawn_in_image"})
        return msgs, None, False

    from moire.services.llm import tools

    monkeypatch.setattr(
        tools.recipes, "character_key", AsyncMock(return_value=("hero", [], {}, []))
    )
    monkeypatch.setattr(client, "run_tools", run_tools)
    monkeypatch.setattr(
        client, "chat_json", AsyncMock(return_value={"title": "t", "prompt": "smile"})
    )
    out = await writer._one(Mock(), _grounding(), "", [], 0.7, ["kept"])
    assert out["characters"] == []
    assert [t["tag"] for t in out["terms"]] == ["smile"]


def test_taste_sorts_liked_tags_by_facet_inside_the_filter(monkeypatch, filter_on):
    g = Mock()
    g.danbooru.tags = {"artist_one": (1, 100), "hero_(series)": (4, 100)}
    g.characters = frozenset({"hero_(series)"})
    g.boilerplate.side_effect = lambda t: t == "masterpiece"
    liked = {
        "rooftop": 20,
        "ponytail": 20,
        "close_thing": 20,
        HIDDEN: 20,
        "masterpiece": 20,
        "1girl": 20,
        "hero_(series)": 10,
        "artist_one": 10,
        "rare": 2,
    }
    g.liked = Counter(liked)
    # 1girl is everywhere: no lift, no taste.
    g.library = Counter({**{t: 30 for t in liked}, "1girl": 900})
    g.liked_images, g.all_images = 40, 1000
    facets = {"rooftop": "scene", "ponytail": "look", "close_thing": "pose"}
    monkeypatch.setattr(edit_changes.attire, "facet_of", lambda t: facets.get(t))
    levels = {"close_thing": 2, HIDDEN: 3}
    monkeypatch.setattr(tag_sensitivity, "level_of", lambda t: levels.get(t, 0))
    monkeypatch.setattr(sensitivity_filter, "_max", 2)
    taste = style.taste(g)
    assert taste == {
        "shot": ["rooftop"],
        "subject": ["ponytail"],
        "adult": ["close_thing"],
        "characters": ["hero_(series)"],
        "artists": ["artist_one"],
    }


@pytest.mark.asyncio
async def test_rejected_edits_cannot_claim_success():
    edit = edit_loop.Edit(
        cfg=None,
        g=_grounding(),
        text="Add rain",
        tags=["rain"],
        characters=[],
        negative_tags=[],
        reference_id=None,
        chat=True,
        messages=[],
        temperature=0,
    )
    changes = [{"before": "", "after": "rain"}]
    result = await edit.finish(
        {"reply": "I added rain.", "changes": changes}, changes, [], [], False
    )
    assert result["changes"] == []
    assert (
        result["reply"]
        == "None of the suggested edits could be applied to this recipe."
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("retry_succeeds", [True, False])
async def test_chat_followup_repairs_empty_edit_once(monkeypatch, retry_succeeds):
    g = _grounding()
    g.danbooru.tags = {}
    monkeypatch.setattr(client, "config", Mock(return_value=Mock()))
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(clash, "clashes", AsyncMock(return_value=[]))
    empty = {"reply": "I added the hat.", "changes": []}
    changes = [{"before": "", "after": t} for t in ("hat", "scarf")]
    ask = AsyncMock(
        side_effect=[empty, {"changes": changes} if retry_succeeds else empty]
    )
    monkeypatch.setattr(client, "chat_json", ask)
    history = (
        "User: Let's add hat and scarf\nAssistant: A hat would work.\nNow: portrait"
    )
    out = await editor.edit(
        "add the tags",
        "portrait",
        ["portrait"],
        "",
        1,
        [],
        conversation=history,
        chat=True,
    )
    assert ask.await_count == 2
    for call in ask.await_args_list:
        assert history in call.args[1][1]["content"]
        assert "Request: add the tags" in call.args[1][1]["content"]
    v = out["variants"][0]
    assert v["changes"] == (changes if retry_succeeds else [])
    assert "History sent" in v["diagnostics"][0]
    assert "No edits returned" in v["diagnostics"][1]
    assert "Retry" in v["diagnostics"][2]
    if not retry_succeeds:
        assert "Nothing was changed" in v["reply"]


def test_edit_diagnostics_distinguish_duplicate_unknown_and_alias():
    g = _grounding()
    g.status.side_effect = lambda t: {
        "rain": {"tag": "rain", "status": "known"},
        "invented": {"tag": "invented", "status": "unknown"},
        "hats": {"tag": "hat", "from": "hats", "status": "fixed"},
    }[t]
    trace = []
    changes = [{"before": "", "after": t} for t in ("rain", "invented", "hats")]
    assert edit_changes.validated_changes(changes, ["rain"], g, trace) == [
        {"before": "", "after": "hat"}
    ]
    assert "already present" in trace[0]
    assert "unknown tag" in trace[1]
    assert "Normalized" in trace[2]


@pytest.mark.parametrize(
    "text,cast,name,allowed",
    [
        ("Make the valley misty", [], "misty", False),
        ("Make it misty around the character", [], "misty", False),
        ("Add Misty to the cast", [], "misty", True),
        ("Add the character Misty", [], "misty", True),
        ("Make her look happier", ["misty_(pokemon)"], "misty", True),
        ("Add misty_(pokemon)", [], r"misty_\(pokemon\)", True),
    ],
)
def test_prompt_edits_only_resolve_qualified_character_aliases_in_context(
    text, cast, name, allowed
):
    tag = "misty_(pokemon)"
    g = _grounding()
    g.status.side_effect = lambda t: {"tag": tag, "status": "fixed"}
    g.characters = {tag}
    g.danbooru.tags = {tag: (4, 300)}
    g.library = {}
    edit = {"before": "", "after": name}
    got = edit_changes.validated_changes(
        [edit], [], edit_changes.EditGrounding(g, text, cast)
    )
    assert got == ([{"before": "", "after": tag}] if allowed else [])


@pytest.mark.parametrize(
    "text, name, expected",
    [
        ("Also add rain.", "rainy", "rain"),
        ("add fog", "foggy", "fog"),
        # Not what the message said, or no tag there either.
        ("make it wet", "rainy", None),
        ("add gloom", "gloomy", None),
        # A real tag stays as written.
        ("some sun please", "sunny", "sunny"),
    ],
)
def test_an_adjective_no_list_has_is_the_tag_the_message_used(text, name, expected):
    known = {"rain", "fog", "sun", "sunny"}
    g = _grounding()
    g.status.side_effect = lambda t: {
        "tag": t,
        "status": "fixed" if t in known else "unknown",
    }
    g.characters, g.library, g.danbooru.tags = set(), {}, {}
    edit = {"before": "", "after": name}
    got = edit_changes.validated_changes(
        [edit], [], edit_changes.EditGrounding(g, text, [])
    )
    assert got == ([{"before": "", "after": expected}] if expected else [])


async def test_a_runs_images_are_none_of_the_users_habits(temp_db, seed):
    for i in range(4):
        seed(f"L1:{i}.png", tags=("prompt:cat" if i else "prompt:hat",), score=5)
    with db.sync_tx() as conn:
        marks = [{"image_id": f"L1:{i}.png", "at": 2e9} for i in (2, 3)]
        conn.execute(sa.insert(t.run_images), marks)
    g = await vocab._build()
    assert g.liked == g.library == Counter(cat=1, hat=1)
    assert (g.liked_images, g.all_images) == (2, 2)


async def test_an_answer_with_a_null_prompt_is_only_a_reply(monkeypatch):
    g = Mock()
    g.status.return_value = {"status": "unknown"}
    g.boilerplate.return_value = False
    asked = AsyncMock(return_value={"prompt": "rain"})
    text = '{"reply": "It is a hat.", "prompt": null}'
    monkeypatch.setattr(client, "chat_json", asked)
    monkeypatch.setattr(client, "run_tools", AsyncMock(return_value=([], text, True)))
    got = await writer._one(Mock(), g, "", "what is this?", 0.7, [], chat=True)
    assert got["reply"] == "It is a hat." and got["terms"] == []
    asked.assert_not_called()
