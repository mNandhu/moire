"""Pattern suggestions (services/llm/patterns.py, docs/dev/llm-memory.md M6):
two independent conversations or nothing, the user's words, nothing saved,
dismissed or forgotten coming back, and nothing sent where it may not go."""

from __future__ import annotations

import asyncio

import pytest
import sqlalchemy as sa

from moire.database import schema as t
from moire.database.db import async_tx
from moire.services.llm import client as llm, memory, pattern_store, patterns
from moire.services.llm.pattern_store import Said

SPAN = 2**20
T0 = 1_790_000_000
A, B, C, D = (f"thread-key-000{n}" for n in range(1, 5))


def said(key, kind, text, at=1.0, quote="", part=None, **kw) -> Said:
    return Said(key, part or f"item:0:{key}{text}{at}", kind, text, quote, at=at, **kw)


def answer(*groups) -> dict:
    keys = {"about": "look", "agree": True, "against": [], "note": ""}
    return {"patterns": [{**keys, **g} for g in groups]}


GRAIN = [said(A, "keep", "film grain", 1), said(B, "keep", "film grain", 2)]


# --- The rules (pure) ---------------------------------------------------------


def test_two_conversations_make_a_pattern_and_one_never_does():
    one = answer({"statements": [1, 2], "note": "Keep the film grain"})
    [got] = patterns.checked(one, GRAIN)
    assert (got.text, got.scope) == ("Keep the film grain", "global")
    same = [said(A, "keep", "film grain", 1), said(A, "keep", "grain look", 2)]
    assert patterns.checked(one, same) == []


@pytest.mark.parametrize(
    "note", ["Film grain and moody neon light", "No film grain", "", "Always sharp"]
)
def test_a_note_that_adds_or_turns_the_users_words_becomes_their_own(note):
    [got] = patterns.checked(answer({"statements": [1, 2], "note": note}), GRAIN)
    assert got.text == "Film grain"


def test_what_is_avoided_reads_as_avoided():
    pool = [said(A, "avoid", "glossy light", 1), said(B, "avoid", "glossy skin", 2)]
    [got] = patterns.checked(
        answer({"statements": [1, 2], "note": "Glossy finish"}), pool
    )
    assert got.text == "Avoid glossy skin"


def test_the_opposite_said_since_ends_it_even_when_the_model_misses_it():
    ask = answer({"statements": [1, 2], "note": "Film grain"})
    pool = [*GRAIN, said(C, "avoid", "film grain", 3)]
    assert patterns.checked(ask, pool) == []
    # Said against once before both: they have gone back to it.
    pool = [*GRAIN, said(C, "avoid", "film grain", 0)]
    assert patterns.checked(ask, pool)
    # Another thing with a word of it isn't the opposite.
    pool = [*GRAIN, said(C, "avoid", "wood grain", 3)]
    assert patterns.checked(ask, pool)


def test_leaning_both_ways_is_no_pattern():
    pool = [GRAIN[0], said(B, "avoid", "film grain", 2)]
    assert (
        patterns.checked(answer({"statements": [1, 2], "note": "Film grain"}), pool)
        == []
    )


def test_for_one_thing_and_against_its_opposite_agree():
    pool = [said(A, "change", "softer light", 1), said(B, "avoid", "harsh light", 2)]
    [got] = patterns.checked(
        answer({"statements": [1, 2], "note": "Soft light, please"}), pool
    )
    assert len(got.said) == 2


def test_what_pictures_show_is_no_taste():
    ask = answer({"about": "content", "statements": [1, 2], "note": "Film grain"})
    assert patterns.checked(ask, GRAIN) == []


def note(text, **kw):
    keys = {"scope": "global", "scope_key": "", "updated_at": 0.0}
    return {"id": "m1", "text": text, **keys, **kw}


def test_nothing_saved_or_dismissed_is_offered_whatever_the_model_says():
    p = patterns.Pattern("Film grain", tuple(GRAIN))
    saved = patterns.Known(saved=(note("I like film grain"),))
    assert patterns.placed(p, saved) is None
    assert patterns.placed(p, saved, {"same": [], "opposite": ["S1"]}) is None
    assert patterns.placed(p, patterns.Known(dismissed=("Film grain",))) is None
    # In other words, only the model can tell.
    other = patterns.Known(saved=(note("Analogue look"),), dismissed=("Noisy photos",))
    assert patterns.placed(p, other) == p
    assert patterns.placed(p, other, {"same": ["S9", 3, None], "opposite": "S1"}) == p
    for label in ("S1", "D1", "d1. '"):
        assert patterns.placed(p, other, {"same": [label], "opposite": []}) is None


def test_going_against_a_saved_note_offers_to_replace_it():
    pool = (said(A, "avoid", "film grain", 1), said(B, "avoid", "film grain", 2))
    p = patterns.Pattern("No film grain", pool)
    for text, raw in (
        ("Always film grain", None),
        ("Always film grain", {"same": ["S1"], "opposite": []}),
        ("Analogue look", {"same": [], "opposite": ["S1"]}),
    ):
        got = patterns.placed(p, patterns.Known(saved=(note(text),)), raw)
        assert (got.replaces, got.scope) == ("m1", "global")
        # Written after one of them was said: that one is no change of mind.
        late = patterns.Known(saved=(note(text, updated_at=2.4),))
        assert patterns.placed(p, late, raw) is None


def test_a_note_bears_only_on_what_it_is_for():
    p = patterns.Pattern("Film grain", tuple(GRAIN))
    mira = {"scope": "character", "scope_key": "mira vale"}
    for text in ("Film grain", "No film grain"):
        known = patterns.Known(saved=(note(text, **mira),))
        assert patterns.placed(p, known.beside(p)) == p
    # Said of one character against a note for every chat: both stand.
    hers = patterns.Pattern("Film grain", tuple(GRAIN), **mira)
    known = patterns.Known(saved=(note("No film grain"),))
    assert patterns.placed(hers, known.beside(hers)) == hers
    known = patterns.Known(saved=(note("Film grain"),))
    assert patterns.placed(hers, known.beside(hers)) is None


def test_what_is_kept_out_in_so_many_words_is_against_it():
    pool = [said(A, "keep", "no film grain", 1), said(B, "works", "no film grain", 2)]
    p = patterns.Pattern("No film grain", tuple(pool))
    assert patterns.placed(p, patterns.Known(saved=(note("No film grain"),))) is None
    ask = answer({"statements": [1, 2], "note": "No film grain"})
    assert patterns.checked(ask, pool)
    pool = [*pool, said(C, "keep", "film grain", 3)]
    assert patterns.checked(ask, pool) == []


def test_what_is_off_is_never_offered_as_wanted():
    pool = [said(A, "off", "harsh light", 1), said(B, "off", "harsh light", 2)]
    [got] = patterns.checked(answer({"statements": [1, 2], "note": "Moody"}), pool)
    assert got.text == "Avoid harsh light"


def test_said_again_in_one_conversation_the_last_time_counts():
    pool = pattern_store.distinct(
        [
            said(A, "avoid", "film grain", 1),
            said(A, "keep", "film grain", 2),
            said(B, "keep", "film grain", 3),
            said(A, "avoid", "film grain", 4),
        ]
    )
    assert [(s.kind, s.at) for s in pool] == [("keep", 2), ("keep", 3), ("avoid", 4)]
    assert len(pool[-1].refs) == 2
    ask = answer({"statements": [1, 2], "note": "Film grain"})
    assert patterns.checked(ask, pool) == []


def test_scope_is_the_character_only_when_all_are_about_that_one():
    one = frozenset({"mira_vale"})
    pool = [said(A, "keep", "x", characters=one), said(B, "keep", "x", characters=one)]
    assert patterns.scope(pool) == ("character", "mira vale")
    assert patterns.scope([pool[0], GRAIN[1]]) == ("global", "")


@pytest.mark.parametrize(
    "raw",
    [
        None,
        [],
        {"patterns": [3]},
        {"patterns": [{}]},
        answer({"statements": ["1", 99, True, -1]}),
        answer({"statements": "1,2"}),
    ],
)
def test_a_broken_answer_offers_nothing(raw):
    assert patterns.checked(raw, GRAIN) == []


def test_a_copied_conversation_counts_as_the_one_it_was_copied_from():
    part = f"item:0:{T0 * SPAN}"
    pool = [said(k, "keep", "film grain", part=part) for k in (A, B)]
    assert len(pattern_store.distinct(pool)) == 1


# --- Read from the conversations, offered and answered ------------------------


def item(kind, text, at, **kw):
    return {
        f"item:0:{(T0 + at) * SPAN}": {
            "list": kind,
            "text": text,
            "source": "chat",
            "turn": (T0 + at) * SPAN,
            **kw,
        }
    }


async def talk(client, key, parts, rev=0, name="A talk", last=1.0):
    body = {
        "rev": rev,
        "last": last,
        "by": "t",
        "parts": {"name": {"name": name}, **parts},
    }
    r = await client.post(f"/llm/conversations/{key}", json=body)
    assert r.json()["refused"] == [], r.text


@pytest.fixture
def model(monkeypatch):
    """A local server whose answer the test sets; ``sent`` holds what it got."""

    class Model:
        reply: dict = answer({"statements": [1, 2], "note": "Film grain"})
        sent: list[str] = []
        during = None
        known = {"same": [], "opposite": []}

    m = Model()
    m.sent = []
    cfg = llm.LlmConfig(
        provider="openai_compatible", base_url="http://x/v1", model="m", api_key=""
    )
    monkeypatch.setattr(llm, "config", lambda: cfg)
    monkeypatch.setattr(llm, "hosted", lambda provider=None: m.hosted)
    m.hosted = False

    async def chat_json(cfg, messages, **kw):
        await llm._check_send()
        m.sent.append(messages[1]["content"])
        if kw["name"] == "known_notes":
            return m.known
        if m.during:
            await m.during()
        return m.reply

    monkeypatch.setattr(llm, "chat_json", chat_json)
    patterns._looked.clear()
    return m


async def look(client, thread=None):
    r = await client.post("/llm/memory/patterns/look", json={"thread": thread})
    assert r.status_code == 200, r.text
    return r.json()


async def open_now(client):
    return (await client.get("/llm/memory/patterns")).json()["items"]


async def two(client):
    await talk(
        client,
        A,
        item("keep", "film grain", 1, said="keep the film grain"),
        name="Rain",
    )
    await talk(
        client,
        B,
        item("keep", "film grain", 2, said="that film grain stays"),
        name="Harbour",
    )


async def test_offered_with_what_was_said_and_saved_only_on_a_click(client, model):
    await two(client)
    got = await look(client, B)
    assert got["result"] == "looked"
    [o] = got["items"]
    assert o["text"] == "Film grain" and set(o["threads"]) == {A, B}
    assert [(s["name"], s["text"]) for s in o["said"]] == [
        ("Rain", "keep the film grain"),
        ("Harbour", "that film grain stays"),
    ]
    assert (await client.get("/llm/memory")).json()["items"] == []
    # Offered already: a further message there asks nothing.
    assert (await look(client, B))["result"] == "full"
    assert len(model.sent) == 1
    r = await client.post(
        f"/llm/memory/patterns/{o['id']}/save",
        json={"text": "Subtle film grain", "scope": "global"},
    )
    assert r.status_code == 200 and r.json()["created"]
    [note] = (await client.get("/llm/memory")).json()["items"]
    assert note["text"] == "Subtle film grain" and note["source"] == {"kind": "pattern"}
    assert await open_now(client) == []
    assert (
        await client.post(f"/llm/memory/patterns/{o['id']}/save", json={"text": "x"})
    ).status_code == 404


async def test_forgetting_the_note_does_not_bring_it_back(client, model):
    await two(client)
    [o] = (await look(client))["items"]
    note = (
        await client.post(
            f"/llm/memory/patterns/{o['id']}/save", json={"text": o["text"]}
        )
    ).json()
    await client.delete(f"/llm/memory/{note['id']}")
    assert (await look(client))["items"] == []
    assert len(model.sent) == 1
    assert all("grain" not in r.text for r in await pattern_store.rows())


async def test_a_note_written_by_hand_and_forgotten_is_not_offered_from_before(
    client, model
):
    await two(client)
    note = await memory.create({"text": "I love film grain"})
    await memory.forget(note["id"])
    assert (await look(client))["items"] == [] and not model.sent


async def test_forget_all_takes_offers_and_dismissed_words(client, model):
    await two(client)
    [o] = (await look(client))["items"]
    await client.post(f"/llm/memory/patterns/{o['id']}/dismiss")
    await client.delete("/llm/memory")
    assert {(r.state, r.text) for r in await pattern_store.rows()} == {("spent", "")}
    assert (await look(client))["items"] == []


async def test_dismissed_stays_dismissed_with_two_more_conversations(client, model):
    await two(client)
    [o] = (await look(client))["items"]
    assert (
        await client.post(f"/llm/memory/patterns/{o['id']}/dismiss")
    ).status_code == 200
    await talk(client, C, item("keep", "film grain", 3))
    await talk(client, D, item("keep", "film grain", 4))
    assert (await look(client, D))["items"] == []
    # In other words the model is asked, beside what was dismissed.
    await client.post(
        f"/llm/conversations/{C}",
        json={
            "rev": 1,
            "last": 1.0,
            "by": "t",
            "parts": item("keep", "analogue noise", 3),
        },
    )
    model.known = {"same": ["D1"], "opposite": []}
    model.reply = answer({"statements": [1, 2], "note": "Analogue noise"})
    assert (await look(client))["items"] == []
    assert 'D1. "Film grain"' in model.sent[-1]


async def test_an_offer_goes_with_what_it_stands_on(client, model):
    await two(client)
    await look(client)
    # Edited: it no longer says what was read.
    await talk(client, B, item("keep", "sharp detail", 2), rev=1)
    assert await open_now(client) == []
    # It holds nothing back: said again elsewhere, it can be offered.
    await talk(client, C, item("keep", "film grain", 3))
    model.reply = answer({"statements": [1, 3], "note": "Film grain"})
    [o] = (await look(client))["items"]
    assert set(o["threads"]) == {A, C}
    await client.delete(f"/llm/conversations/{C}")
    assert await open_now(client) == []
    assert not [
        r
        for r in await pattern_store.rows()
        if r.state == "open" and C in str(r.evidence)
    ]


async def test_saying_the_opposite_takes_an_offer_back(client, model):
    await two(client)
    assert (await look(client))["items"]
    await talk(client, C, item("avoid", "film grain", 3, said="no film grain"))
    assert await open_now(client) == []


async def test_a_verdict_on_a_hidden_image_is_no_statement(client, seed, model):
    seed("L1:a.png")
    seed("L1:q.png", quarantined=True)
    v = {"verdict": "works", "note": "love the film grain", "source": "user", "id": 1}
    await talk(client, A, {"verdict:0:u1": {**v, "image": "L1:a.png"}})
    await talk(client, B, {"verdict:0:u1": {**v, "image": "L1:q.png"}})
    assert [s.key for s in await pattern_store.read()] == [A]


async def test_nothing_is_sent_where_it_may_not_go(client, model):
    await two(client)
    put = lambda **s: client.put("/llm/memory/settings", json=s)  # noqa: E731
    await put(paused=True)
    assert (await look(client))["result"] == "paused"
    await put(paused=False, suggest=False)
    assert (await look(client, B))["result"] == "off"
    await put(suggest=True)
    model.hosted = True
    assert (await look(client))["result"] == "sharing_off"
    await put(text_hosted=True)
    # Shared with it, still only when asked.
    assert (await look(client, B))["result"] == "hosted"
    assert not model.sent
    assert len((await look(client))["items"]) == 1
    await put(paused=True)
    assert await open_now(client) == []


async def test_unrelated_talk_asks_no_model(client, model):
    await talk(client, A, item("keep", "film grain", 1))
    await talk(client, B, item("avoid", "crowded street", 2))
    assert (await look(client, B))["result"] == "nothing"
    assert not model.sent


async def test_dismissed_or_deleted_while_the_model_answers_is_not_offered(
    client, model
):
    await two(client)

    async def gone():
        await client.delete(f"/llm/conversations/{A}")

    model.during = gone
    assert (await look(client))["items"] == []
    assert not [r for r in await pattern_store.rows() if r.state == "open"]


async def saved_before(**body) -> dict:
    """A note saved before anything was said."""
    note = await memory.create(body)
    async with async_tx() as conn:
        await conn.execute(sa.update(t.llm_memories).values(updated_at=1.0))
    return note


async def test_replacing_a_note_keeps_one_and_its_history(client, model):
    note = await saved_before(text="Always film grain", facet="texture")
    await talk(client, A, item("avoid", "film grain", 1, said="no film grain"))
    await talk(client, B, item("avoid", "film grain", 2, said="lose the film grain"))
    model.reply = answer({"statements": [1, 2], "note": "No film grain"})
    [o] = (await look(client))["items"]
    assert o["replaces"] == {
        "id": note["id"],
        "revision": 1,
        "text": "Always film grain",
        "scope": "global",
        "scope_key": "",
        "facet": "texture",
    }
    await client.post(f"/llm/memory/patterns/{o['id']}/save", json={"text": o["text"]})
    [now] = await memory.list_all()
    assert (now["id"], now["text"], now["revision"]) == (note["id"], "No film grain", 2)
    assert now["facet"] == "texture"


async def forgotten(client, model) -> None:
    [o] = (await look(client))["items"]
    url = f"/llm/memory/patterns/{o['id']}/save"
    note = (await client.post(url, json={"text": o["text"]})).json()
    await client.delete(f"/llm/memory/{note['id']}")


async def test_a_copy_of_a_statement_brings_nothing_back(client, model):
    """Carried to another branch, or kept under a new key after a delete."""
    first, second = item("keep", "film grain", 1), item("keep", "film grain", 2)
    there = lambda p: {k.replace("item:0", "item:77"): v for k, v in p.items()}  # noqa: E731
    await talk(client, A, {**first, **there(first)})
    await talk(client, B, {**second, **there(second)})
    await forgotten(client, model)
    await talk(client, A, dict.fromkeys(first), rev=1)
    await talk(client, B, dict.fromkeys(second), rev=1)
    assert (await look(client))["items"] == []
    for key, new, parts in ((A, C, first), (B, D, second)):
        await client.delete(f"/llm/conversations/{key}")
        await talk(client, new, parts)
    assert len(await pattern_store.read()) == 2
    assert (await look(client))["items"] == []


async def test_what_was_hidden_when_its_note_was_forgotten_stays_gone(
    client, seed, model
):
    v = {"verdict": "works", "note": "love the film grain", "source": "user"}
    for key, img, at in ((A, "L1:a.png", 1), (B, "L1:b.png", 2)):
        seed(img)
        own = (T0 + at) * SPAN
        part = {f"verdict:0:u{own}": {**v, "id": own, "image": img}}
        await talk(client, key, part)
    note = await memory.create({"text": "Film grain"})
    hide = lambda on: sa.update(t.images).values(quarantined=on)  # noqa: E731
    async with async_tx() as conn:
        await conn.execute(hide(True))
    await memory.forget(note["id"])
    async with async_tx() as conn:
        await conn.execute(hide(False))
    assert len(await pattern_store.read()) == 2
    assert (await look(client))["items"] == [] and not model.sent


async def test_a_typed_feel_is_as_old_as_it_is(client, model):
    ms = (T0 + 900) * 1000.0
    feel = {"text": "film grain", "source": "user"}
    own = {**feel, "id": (T0 + 1) * SPAN}
    await talk(client, A, {"feel:0:user": own}, last=ms)
    # An id from before ids had a time: the conversation's last change.
    await talk(client, B, {"feel:0:user": {**feel, "id": 3}}, last=ms)
    assert [s.at for s in await pattern_store.read()] == [T0 + 1, T0 + 900]


async def test_a_replaced_verdict_or_feel_no_longer_counts(client, seed, model):
    seed("L1:a.png")
    n = [(T0 + i) * SPAN for i in range(4)]
    v = {"image": "L1:a.png", "source": "chat"}
    f = {"source": "chat"}
    parts = {
        f"verdict:0:{n[1]}": {**v, "id": 1, "verdict": "works", "said": "nice grain"},
        f"verdict:0:u{n[2]}": {**v, "id": n[2], "verdict": "off", "source": "user"},
        f"feel:0:{n[1]}": {**f, "id": 1, "text": "dreamy haze", "turn": n[1]},
        f"feel:0:{n[3]}": {**f, "id": 2, "text": "crisp report", "turn": n[3]},
    }
    await talk(client, A, parts)
    assert [s.text for s in await pattern_store.read()] == ["crisp report"]
    # What the user typed stands over a later message's.
    own = {"id": n[2], "text": "quiet dusk", "source": "user"}
    await talk(client, A, {"feel:0:user": own}, rev=1)
    assert [s.text for s in await pattern_store.read()] == ["quiet dusk"]


async def test_an_offer_goes_when_a_note_says_it_by_now(client, model):
    await two(client)
    [o] = (await look(client))["items"]
    await client.post("/llm/memory", json={"text": "Film grain"})
    assert await open_now(client) == []
    r = await client.post(f"/llm/memory/patterns/{o['id']}/save", json={"text": "x"})
    assert r.status_code == 404
    assert len(await memory.list_all()) == 1


async def test_every_note_and_dismissed_one_is_known_however_many(client, model):
    await two(client)
    await memory.create({"text": "I like film grain"})
    for i in range(patterns.MAX_NOTES + 1):
        await memory.create({"text": f"thing number{'abcdefgh'[i % 8]}{i} zz"})
    assert (await look(client))["items"] == []


async def test_forgetting_the_note_to_replace_frees_what_was_said(client, model):
    note = await saved_before(text="Dark scenes")
    await talk(client, A, item("change", "brighter light", 1))
    await talk(client, B, item("change", "brighter light", 2))
    model.reply = answer({"statements": [1, 2], "note": "Brighter light"})
    model.known = {"same": [], "opposite": ["S1"]}
    [o] = (await look(client))["items"]
    assert o["replaces"]["id"] == note["id"]
    # Changed since it was offered: it may agree by now.
    await memory.update(note["id"], {"text": "Dark scenes, well lit"})
    assert await open_now(client) == []
    await memory.forget(note["id"])
    [o] = (await look(client))["items"]
    assert o["replaces"] is None
    assert len(await pattern_store.rows()) == 1


async def test_two_clicks_save_one_note(client, model):
    await two(client)
    [o] = (await look(client))["items"]
    got = await asyncio.gather(
        *(patterns.save(o["id"], {"text": x}) for x in ("Film grain", "Fine grain")),
        return_exceptions=True,
    )
    assert sum(isinstance(x, memory.NotFound) for x in got) == 1
    assert len(await memory.list_all()) == 1


async def test_turned_off_while_a_look_waits_it_sends_nothing(
    client, model, monkeypatch
):
    await two(client)
    ask = llm.chat_json

    async def turned_off(*a, **kw):
        await memory.put_settings({"suggest": False})
        return await ask(*a, **kw)

    monkeypatch.setattr(llm, "chat_json", turned_off)
    assert (await look(client, B))["items"] == [] and not model.sent
    # Asked in Settings, it looks all the same.
    assert len((await look(client))["items"]) == 1


async def test_dismissed_words_are_counted_until_all_is_forgotten(client, model):
    await two(client)
    [o] = (await look(client))["items"]
    await client.post(f"/llm/memory/patterns/{o['id']}/dismiss")
    assert (await client.get("/llm/memory")).json()["dismissed"] == 1
    await client.delete("/llm/memory")
    assert (await client.get("/llm/memory")).json()["dismissed"] == 0
