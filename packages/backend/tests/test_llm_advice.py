"""Checkpoint advice (services/llm/advice.py) and what trials in other
conversations showed (services/llm/evidence.py), M4."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
import sqlalchemy as sa

from moire.database import db, schema as t
from moire.services.llm import (
    advice,
    brief_text,
    client as llm_client,
    evidence,
    memory,
    strengths as st,
    trials,
    trial_store,
)
from moire.services.tags import sensitivity_filter

VOCAB = {"fog", "rain", "night", "hat", "scarf", "1girl"}
PROMPT = "1girl, fog, rain, masterpiece"


def _s(**rates):
    """``DrawRates`` from ``checkpoint={tag: (images, seen)}``."""
    rows = [
        (ck, tag, n, k) for ck, tags in rates.items() for tag, (n, k) in tags.items()
    ]
    return st.from_rows(rows, [(ck, 100) for ck in rates], [], VOCAB)


WEAK = {"fog": (40, 4), "rain": (40, 38), "1girl": (40, 40)}
STRONG = {"fog": (40, 38), "rain": (40, 38), "1girl": (40, 40)}
TAGS = ["1girl", "fog", "rain"]


# --- The comparison (pure) ------------------------------------------------------


def test_a_tag_has_a_state_only_with_enough_images():
    s = _s(
        a={"fog": (7, 7), "rain": (40, 38), "hat": (40, 2), "night": (40, 24)}, b=WEAK
    )
    got = {
        r["tag"]: r
        for r in advice.tag_rows(s, "a", ["fog", "rain", "hat", "night", "scarf"])
    }
    assert [got[x]["state"] for x in ("fog", "rain", "hat", "night", "scarf")] == [
        "unknown",
        "usually",
        "rarely",
        "sometimes",
        "unknown",
    ]
    assert got["fog"]["rate"] is None and got["fog"]["n"] == 7
    # Rare with no other checkpoint to tell by: maybe the tagger's miss.
    assert got["hat"]["unsure"]
    both = _s(a=WEAK, b=STRONG)
    assert not advice.tag_rows(both, "a", ["fog"])[0]["unsure"]


def test_the_one_that_draws_the_tags_is_suggested_once_recommending_is_on():
    s = _s(a=WEAK, b=STRONG)
    got = advice.advise(s, TAGS, "a", ["a", "b"], recommend=True)
    assert (got["verdict"], got["suggest"]) == ("better", "b")
    assert got["against"]["b"]["more"] == ["fog"] and not got["against"]["b"]["less"]
    # Swapped, the advice follows.
    assert advice.advise(s, TAGS, "b", ["a", "b"], recommend=True)["suggest"] is None


def test_as_shipped_it_gives_the_difference_and_suggests_none():
    assert advice.RECOMMEND is False
    got = advice.advise(_s(a=WEAK, b=STRONG), TAGS, "a", ["b"])
    assert (got["verdict"], got["suggest"]) == ("differs", None)
    assert got["against"]["b"]["verdict"] == "differs"
    assert got["against"]["b"]["more"] == ["fog"]


def test_a_gain_that_costs_another_tag_is_no_recommendation():
    s = _s(a=WEAK, b={**STRONG, "rain": (40, 4)})
    got = advice.advise(s, TAGS, "a", ["b"], recommend=True)
    assert (got["verdict"], got["suggest"]) == ("differs", None)
    assert got["against"]["b"]["less"] == ["rain"]


def test_no_clear_difference_and_too_little_known_are_told_apart():
    same = _s(a=STRONG, b=STRONG)
    assert advice.advise(same, TAGS, "a", ["b"], recommend=True)["verdict"] == "same"
    # Enough on one tag of three is not enough to say so.
    thin = _s(a=STRONG, b={"1girl": (40, 40), "fog": (5, 5)})
    assert advice.advise(thin, TAGS, "a", ["b"], recommend=True)["verdict"] == "unknown"
    few = _s(a={"fog": (6, 0)}, b={"fog": (6, 6)})
    assert advice.advise(few, TAGS, "a", ["b"], recommend=True)["verdict"] == "unknown"
    assert (
        advice.advise(same, TAGS, None, ["b"], recommend=True)["verdict"] == "unknown"
    )


def test_versions_are_kept_apart():
    s = _s(**{"model_v1.safetensors": STRONG, "other": WEAK})
    got = advice.advise(
        s, TAGS, "SDXL/model_v2.safetensors", ["model_v1", "other"], recommend=True
    )
    assert {r["state"] for r in got["rows"]["model_v2"]} == {"unknown"}
    assert (got["verdict"], got["suggest"]) == ("unknown", None)


def test_the_checks_correction_never_decides():
    """Only one side has LLM checks: compared, its corrected rate would win."""
    there = [("b", {"missed": [{"tag": "fog", "verdict": "tagger_missed"}]})] * 5
    rows = [("a", "fog", 40, 4), ("b", "fog", 40, 4)]
    s = st.from_rows(rows, [], there, VOCAB)
    assert s.rate("b", "fog")["drawn"] == pytest.approx(1.0)
    assert advice.advise(s, ["fog"], "a", ["b"], recommend=True)["verdict"] == "same"


def test_nearly_all_or_hardly_any_of_its_own_images_settle_a_state():
    """However the other checkpoints draw it: 14 of 14 is not "sometimes"."""
    s = _s(a={"hat": (14, 14), "fog": (8, 0)}, b={"hat": (60, 20), "fog": (60, 60)})
    hat, fog = advice.tag_rows(s, "a", ["hat", "fog"])
    assert hat["rate"] < st.RELIABLE and hat["state"] == "usually"
    assert fog["rate"] > st.DROPPED and fog["state"] == "rarely"
    assert "hat" in [r["tag"] for r in s.profile("a")["reliable"]]


def test_the_list_shows_what_the_profile_does_once_checked():
    there = [("a", {"missed": [{"tag": "fog", "verdict": "tagger_missed"}]})] * 5
    rows = [("a", "fog", 40, 4), ("b", "fog", 40, 4), ("c", "fog", 40, 30)]
    s = st.from_rows(rows, [], there, VOCAB)
    a, b = (advice.tag_rows(s, k, ["fog"])[0] for k in "ab")
    assert (a["state"], a["unsure"]) == ("usually", False)
    assert "fog" in [r["tag"] for r in s.profile("a")["reliable"]]
    assert b["state"] == "rarely"
    assert "about 100% of 40 images by the image checks" in advice._drew(a)
    # The gap to one the tagger sees it on is the tagger's own misses.
    got = advice.advise(s, ["fog"], "a", ["b", "c"])["against"]
    assert got["b"]["verdict"] == got["c"]["verdict"] == "same"
    assert advice.advise(s, ["fog"], "b", ["c"])["against"]["c"]["more"] == ["fog"]


# --- The routes ----------------------------------------------------------------


GRAPH = {
    "1": {
        "class_type": "CheckpointLoaderSimple",
        "inputs": {"ckpt_name": "weak.safetensors"},
    },
    "2": {
        "class_type": "KSampler",
        "inputs": {
            "model": ["1", 0],
            "positive": ["3", 0],
            "latent_image": ["4", 0],
            "seed": 1,
        },
    },
}


def _workflow(gid="wf", slot=True):
    with db.sync_tx() as conn:
        conn.execute(
            sa.insert(t.generators).values(
                _id=gid,
                name=gid,
                kind="custom",
                graph=GRAPH,
                slots={"checkpoint": ["1", "ckpt_name"]} if slot else {},
                created_at=1.0,
                updated_at=1.0,
            )
        )


@pytest.fixture
def library(seed, monkeypatch):
    """``weak`` and ``strong``: installed, fog drawn on one only."""
    monkeypatch.setattr(
        st.tag_categories,
        "load",
        AsyncMock(
            return_value=SimpleNamespace(general=frozenset(VOCAB), names=frozenset())
        ),
    )
    for ck, fog in (("weak", False), ("strong", True)):
        for i in range(20):
            drawn = ("1girl", "rain", *(("fog",) if fog else ()))
            seed(
                f"OUT:{ck}{i}.png",
                tags=("prompt:1girl", "prompt:rain", "prompt:fog", *drawn),
                gen={"model": f"{ck}.safetensors", "prompt": PROMPT},
                score=4 if ck == "weak" and i < 5 else 0,
                mtime=100.0 + i,
            )
    _install("weak.safetensors", "strong.safetensors", "new_v2.safetensors")
    _workflow()


def _install(*names):
    with db.sync_tx() as conn:
        conn.execute(sa.delete(t.comfy_models))
        conn.execute(
            sa.insert(t.comfy_models),
            [{"kind": "checkpoint", "name": n, "stem": n.split(".")[0]} for n in names],
        )


async def _list(client, **kw):
    body = {"prompt": PROMPT, "checkpoint": "weak.safetensors", "workflow": "wf", **kw}
    r = await client.post("/llm/advice", json=body)
    assert r.status_code == 200, r.text
    got = r.json()
    return got, {c["key"]: c for c in got["checkpoints"]}


async def test_a_few_scores_make_no_mean(client, library):
    async with db.async_tx() as conn:
        await conn.execute(
            sa.update(t.images).where(t.images.c._id == "OUT:weak0.png").values(score=0)
        )
    got, rows = await _list(client)
    scores = rows["weak"]["scores"]
    assert (scores["count"], scores["mean"]) == (4, None)
    said = advice._facts(rows["weak"], True)
    assert "4 scored images, too few for a mean" in said and "None" not in said


async def test_the_list_gives_each_signal_apart(client, library):
    got, rows = await _list(client)
    assert got["tags"] == ["1girl", "fog", "rain"] and got["unjudged"] == [
        "masterpiece"
    ]
    assert set(rows) == {"weak", "strong", "new_v2"}
    weak = rows["weak"]
    assert weak["current"] and got["current"] == "weak"
    assert weak["scores"] == {"count": 5, "mean": 4.0, "stars": [0, 0, 0, 5, 0]}
    assert weak["images"] == 20 and weak["ran_here"] == 0
    assert {m["tag"]: m["state"] for m in weak["tags"]}["fog"] == "rarely"
    assert (
        rows["strong"]["more"] == ["fog"] and rows["strong"]["scores"]["mean"] is None
    )
    assert rows["new_v2"]["verdict"] == "unknown" and rows["new_v2"]["images"] == 0
    # Scores never decide, and as shipped nothing is recommended.
    assert (got["verdict"], got["suggest"], got["switch"]) == ("differs", None, None)


async def test_a_suggestion_is_a_proposed_change_unless_it_cant_be(
    client, library, monkeypatch
):
    monkeypatch.setattr(advice, "RECOMMEND", True)
    got, _ = await _list(client)
    assert got["suggest"] == "strong" and got["held"] is None
    assert got["switch"] == {
        "field": "Checkpoint",
        "before": "weak.safetensors",
        "after": "strong.safetensors",
    }
    got, _ = await _list(client, locked=True)
    assert (got["suggest"], got["switch"], got["held"]) == ("strong", None, "locked")
    # The workflow loads its own: the draft's pick isn't what runs.
    _workflow("own", slot=False)
    got, _ = await _list(client, checkpoint="strong.safetensors", workflow="own")
    assert (got["current"], got["fixed"]) == ("weak", True)
    assert (got["switch"], got["held"]) == (None, "fixed")
    _install("weak.safetensors", "a/strong.safetensors", "b/strong.ckpt")
    got, _ = await _list(client)
    assert (got["switch"], got["held"]) == (None, "ambiguous")
    # Gone from ComfyUI: no candidate, whatever is known of it.
    _install("weak.safetensors")
    got, rows = await _list(client)
    assert (got["suggest"], got["switch"]) == (None, None) and "strong" not in rows
    # The one in use stays listed even so.
    _install("strong.safetensors")
    _, rows = await _list(client)
    assert rows["weak"]["installed"] is False and rows["weak"]["current"]


async def test_an_image_made_here_counts_once_and_tests_and_runs_dont(library):
    """A retry returns the same image from another request."""
    made = [("a", {}, 2), ("b", {"test": True}, 1), ("c", {"run": {"id": "r"}}, 1)]
    with db.sync_tx() as conn:
        for i, (_, more, requests) in enumerate(made):
            batch = conn.execute(
                sa.insert(t.generation_batches).values(
                    name="b",
                    generator_id="wf",
                    state="done",
                    created_at=1,
                    inputs={"checkpoint": "weak.safetensors", **more},
                )
            ).inserted_primary_key[0]
            for n in range(requests):
                r = conn.execute(
                    sa.insert(t.generation_requests).values(
                        batch_id=batch,
                        idx=n,
                        state="done",
                        seed=1,
                    )
                ).inserted_primary_key[0]
                conn.execute(
                    sa.insert(t.generation_outputs).values(
                        request_id=r,
                        idx=0,
                        filename="x.png",
                        image_id=f"OUT:weak{i}.png",
                    )
                )
    assert await advice._ran("wf") == {"weak": 1}


async def test_hidden_images_count_nowhere(client, library):
    with db.sync_tx() as conn:
        conn.execute(
            sa.update(t.images)
            .where(t.images.c._id.like("OUT:strong%"))
            .values(quarantined=True)
        )
    _, rows = await _list(client)
    assert rows["strong"]["images"] == 0 and rows["strong"]["verdict"] == "unknown"


async def test_a_profile_says_what_isnt_known(client, library):
    r = await client.get(
        "/llm/advice/profile", params={"checkpoint": "strong", "workflow": "wf"}
    )
    assert r.status_code == 200, r.text
    p = r.json()
    assert (p["images"], p["judged"], p["first"], p["last"]) == (20, 20, 100.0, 119.0)
    assert "fog" in [x["tag"] for x in p["reliable"]]
    assert p["unknown"] == ["scores", "trials", "workflow"]
    # Without a checkpoint named: the workflow's default.
    r = await client.get("/llm/advice/profile", params={"workflow": "wf"})
    assert r.json()["key"] == "weak" and "fog" in [
        x["tag"] for x in r.json()["dropped"]
    ]
    r = await client.get("/llm/advice/profile", params={"checkpoint": "new_v2"})
    assert r.json()["unknown"] == ["images", "tags", "scores", "trials"]
    assert (await client.get("/llm/advice/profile")).status_code == 404


# --- The chat's card and text ----------------------------------------------------


async def test_the_card_compares_where_they_differ_or_both_do_badly(
    library, monkeypatch
):
    s = _s(
        weak={**WEAK, "hat": (40, 2), "night": (40, 4)},
        strong={**STRONG, "hat": (40, 3)},
    )
    monkeypatch.setattr(st, "strengths", AsyncMock(return_value=s))
    listed = await advice.listing(PROMPT + ", hat, night", "weak.safetensors", "wf")
    card = advice.card(listed)
    assert {x["tag"]: x["differs"] for x in card["tags"]} == {
        "fog": "more",
        "hat": None,
    }
    assert (card["known"], card["of"]) == (4, 5)
    assert (
        card["other"]["key"] == "strong"
        and not card["suggested"]
        and card["switch"] is None
    )
    # The one the message names, and nothing without a checkpoint.
    assert advice.card(listed, "is new_v2 any good?")["other"]["key"] == "new_v2"
    assert advice.card({**listed, "checkpoints": []}) is None


async def test_the_text_words_the_counts_and_the_result(library, monkeypatch):
    listed = await advice.listing(PROMPT, "weak.safetensors", "wf")
    text = advice.advice_text(listed)
    assert (
        "fog (in 20 of 20 images, against in 0 of 20 images on the one in use)" in text
    )
    assert "The counts don't settle which suits the prompt." in text
    monkeypatch.setattr(advice, "RECOMMEND", True)
    for kw, said in (
        ({}, "The app adds the switch"),
        ({"locked": True}, "locked the checkpoint, so don't suggest"),
    ):
        listed = await advice.listing(PROMPT, "weak.safetensors", "wf", **kw)
        assert said in advice.advice_text(listed)
    listed = await advice.listing(PROMPT, "new_v2.safetensors", "wf")
    assert "too little is known" in advice.advice_text(listed)


@pytest.mark.parametrize(
    "text, want",
    [
        ("Which checkpoint suits this?", True),
        ("would another model draw the fog better", True),
        ("switch the model", True),
        ("try model_v2 instead", True),
        ("Make it night", False),
        ("the fog is barely there", False),
        ("change the model's hair", False),
        ("a fashion model on a runway", False),
        ("model_v20 is out", False),
    ],
)
def test_what_is_about_the_checkpoint(text, want):
    assert advice.asks(text, ["model_v2", "walnut"]) is want


def test_the_short_names_of_a_file():
    names = {
        "fernHazelv1.safetensors": ["fern", "hazel"],
        "sub/Hazel_v16.safetensors": ["hazel"],
        "mixmossXLHazel_v31.safetensors": ["mixmoss", "hazel"],
        "willowModelSuite_final.safetensors": ["willow"],
        "oB_v20B.safetensors": [],
    }
    assert {n: advice.nicknames(n) for n in names} == names


@pytest.mark.parametrize(
    "text, want",
    [
        ("Would Hazel be better for this?", True),
        ("Fern or Hazel here?", True),
        ("switch to fern?", True),
        ("Does hazel draw the fog?", True),
        ("Would NoobAI do this better?", True),
        ("can you add a hazel tree", False),
        ("hazel eyes please", False),
        ("Should it rain or snow?", False),
    ],
)
def test_a_short_name_counts_where_one_is_weighed(text, want):
    assert advice.asks(text, ["fernhazelv1", "hazel_v16"], ["fern", "hazel"]) is want


async def test_the_comparison_is_the_apps_own_words(library):
    listed = await advice.listing(PROMPT, "weak.safetensors", "wf")
    said = advice.comparison(listed, "Which checkpoint?")
    assert said == (
        "strong draws fog (20 of 20 against 0 of 20) more often. The counts don't "
        "settle which suits the prompt. Your mean Scores: 4 over 5 for weak."
    )
    assert said in advice.advice_text(listed, "Which checkpoint?")
    assert "Scores" not in advice.comparison(listed, "Which checkpoint?", scores=False)
    # From the other side, the same tag is the one in use's.
    back = await advice.listing(PROMPT, "strong.safetensors", "wf")
    assert advice.comparison(back, "Is weak_v1 or weak better?").startswith(
        "strong (in use) draws fog (20 of 20 against 0 of 20) more often."
    )
    # Named with nothing known: no other checkpoint's counts are told.
    text = advice.advice_text(listed, "Is new_v2 better?")
    assert "new_v2 has too few images to compare" in text and "strong" not in text
    # Of the one in use alone, the model words its tags.
    text = advice.advice_text(listed, "How well does this checkpoint draw this?")
    assert "ask how well the one in use draws" in text and "strong" not in text
    assert advice.comparison(listed, "How well does this checkpoint draw this?") == ""
    # With no images of its own the app says so: left to it, the model made up counts.
    new = await advice.listing(PROMPT, "new_v2.safetensors", "wf")
    ask = "How well does this checkpoint draw this?"
    assert advice.comparison(new, ask) == (
        "new_v2 has too few images to tell how it draws this prompt."
    )


def test_a_reply_without_the_comparison_is_replaced_by_it():
    said = "b draws tall_hat (9 of 9 against 1 of 9) more often. Your call."
    kept = f"Here you go. {said.replace('tall_hat', 'tall hat')} Want a draft?"
    wrong = "a draws tall_hat (9 of 9) more often."
    more = said + " a draws fog (3 of 4) more often."
    got = advice.Turn(said=said).add_to(
        {"variants": [{"reply": kept}, {"reply": wrong}, {"reply": more}]}
    )
    assert [v["reply"] for v in got["variants"]] == [kept, said, said]
    assert advice.Turn().add_to({"variants": [{"reply": wrong}]})["variants"] == [
        {"reply": wrong}
    ]


async def test_the_one_called_by_a_short_name_is_compared(library, monkeypatch):
    _install("weak.safetensors", "mixmossHazel_v3.safetensors", "Hazel_v2.safetensors")
    listed = await advice.listing(PROMPT, "weak.safetensors", "wf")
    ask = "Would Hazel be better?"
    assert advice.card(listed, ask)["other"]["key"] == "hazel_v2"
    assert 'By "hazel" the user means "Hazel_v2".' in advice.advice_text(listed, ask)
    assert advice.card(listed, "mixmoss or this?")["other"]["key"] == "mixmosshazel_v3"
    said = advice.advice_text(listed, "Is NoobAI better?")
    assert 'No installed checkpoint is called "noobai"' in said
    # A word the one in use goes by too means that one, not a sibling.
    listed = await advice.listing(PROMPT, "Hazel_v2.safetensors", "wf")
    assert advice._nicknamed(listed, "Is Hazel good at fog?") is None
    # A name that is a tag is something to draw.
    _install("weak.safetensors", "Scarf_v2.safetensors")
    listed = await advice.listing(PROMPT, "weak.safetensors", "wf")
    assert advice._nicknamed(listed, "Would a scarf be better?") is None


# --- Observations from other conversations -----------------------------------------


HERE, THERE = "thread-here-01", "thread-there-01"
FOG = {"field": "prompt", "before": "fog", "after": "fog:1.2"}


def _trial(
    name,
    effect="better",
    *,
    thread=THERE,
    ckpt="weak",
    workflow="wf",
    change=FOG,
    aspect="",
    images=("OUT:weak0.png", "OUT:weak1.png"),
):
    recipe = {
        "source": "batch",
        "workflow": workflow,
        "graph": "g",
        "checkpoint": ckpt,
        "missing": [],
        "seed": 1,
        "index": 0,
    }
    n = abs(hash(name)) % 10**8
    with db.sync_tx() as conn:
        conn.execute(
            sa.insert(t.llm_trials).values(
                _id=name,
                thread_key=thread,
                batch_id=n,
                baseline_image=images[0],
                baseline=recipe,
                trial=recipe,
                diff=[change],
                created_at=1.0,
            )
        )
        conn.execute(
            sa.insert(t.llm_outcomes).values(
                _id="o-" + name,
                thread_key=thread,
                trial_id=name,
                first={"image": images[0], "role": "baseline"},
                second={
                    "image": images[1],
                    "role": "trial",
                    "batch": n,
                    "seed": 1,
                    "index": 0,
                },
                effect=effect,
                aspect=aspect,
                created_at=float(n),
            )
        )


@pytest.fixture
async def tried(library):
    _trial("up", "better")
    _trial("down", "worse")
    await memory.put_settings({"trial_history": True})


def _ask(**kw):
    base = dict(
        text="More fog, please",
        checkpoint="weak.safetensors",
        workflow="wf",
        thread=HERE,
    )
    return evidence.Ask(**{**base, "hosted": False, **kw})


async def test_both_sides_are_carried_as_counts(tried):
    [o] = (await evidence.retrieve(_ask())).items
    assert (o["helped"], o["hurt"], o["total"]) == (1, 1, 2)
    text = evidence.render([o])
    assert "helped in 1 of 2, made it worse in 1" in text and "never a rule" in text


@pytest.mark.parametrize(
    "change, why",
    [
        ({"private": True}, "private"),
        ({"thread": ""}, None),
        ({"thread": THERE}, None),
        ({"checkpoint": "weak_v2.safetensors"}, None),
        ({"checkpoint": ""}, None),
        ({"workflow": "other"}, None),
        ({"text": "Make it night"}, None),
        ({"hosted": True}, "sharing_off"),
    ],
)
async def test_a_condition_not_met_sends_nothing(tried, change, why):
    assert (await evidence.retrieve(_ask())).items
    got = await evidence.retrieve(_ask(**change))
    assert (got.items, got.withheld) == ([], why)


@pytest.mark.parametrize(
    "patch, why",
    [
        ({"trial_history": False}, "history_off"),
        ({"paused": True}, "paused"),
        ({"text_local": False}, "sharing_off"),
    ],
)
async def test_a_setting_off_sends_nothing(tried, patch, why):
    await memory.put_settings(patch)
    got = await evidence.retrieve(_ask())
    assert (got.items, got.withheld) == ([], why)


async def test_sharing_with_a_hosted_provider_lets_them_through(tried):
    await memory.put_settings({"text_hosted": True})
    assert (await evidence.retrieve(_ask(hosted=True))).items


async def test_a_hidden_image_takes_its_judgment_along(tried):
    _trial("shown", "better", images=("OUT:weak2.png", "OUT:weak3.png"))
    with db.sync_tx() as conn:
        conn.execute(
            sa.update(t.images)
            .where(t.images.c._id == "OUT:weak1.png")
            .values(quarantined=True)
        )
    [o] = (await evidence.retrieve(_ask())).items
    assert (o["helped"], o["hurt"]) == (1, 0)
    # Deleted is not hidden: what was judged stands.
    with db.sync_tx() as conn:
        conn.execute(sa.delete(t.images).where(t.images.c._id == "OUT:weak1.png"))
    [o] = (await evidence.retrieve(_ask())).items
    assert (o["helped"], o["hurt"]) == (2, 1)


async def test_words_over_the_sensitivity_filter_stay_out(client, tried, monkeypatch):
    monkeypatch.setattr(
        sensitivity_filter, "text_allowed", lambda s: "fog" not in (s or "")
    )
    assert (await evidence.retrieve(_ask())).items == []
    p = await client.get("/llm/advice/profile", params={"checkpoint": "weak"})
    assert p.json()["observations"] == []


async def _forget(thread):
    async with db.async_tx() as conn:
        await trial_store.delete_thread_tx(conn, thread)


async def test_deleting_the_conversation_removes_them(client, tried):
    _trial("other", "better", thread="thread-third-01")
    await _forget(THERE)
    [o] = (await evidence.retrieve(_ask())).items
    assert o["total"] == 1
    await _forget("thread-third-01")
    assert (await evidence.retrieve(_ask())).items == []


async def test_one_left_out_stays_out_once_more_is_judged(tried):
    [o] = (await evidence.retrieve(_ask())).items
    oid = evidence.observation_id(o)
    _trial("again", "better")
    assert (await evidence.retrieve(_ask(ignore=(oid,)))).items == []
    [o] = (await evidence.retrieve(_ask())).items
    assert o["total"] == 3 and evidence.observation_id(o) == oid


def _obs(tag, *outcomes, aspect="", level="change"):
    return [
        {
            "trial": f"{tag}{aspect}{i}",
            "first": "B",
            "second": f"T{i}",
            "effect": e,
            "aspect": aspect,
            "checkpoint": "Weak.safetensors",
            "workflow": "wf",
            "at": i,
            "level": level,
            "changes": [{"field": "prompt", "before": None, "after": tag}],
            "reasons": [],
        }
        for i, e in enumerate(outcomes)
    ]


def test_at_most_six_and_never_only_the_side_that_helped():
    rows = [x for a in memory.FACETS[:5] for x in _obs("fog", "better", aspect=a)]
    got = evidence.select(
        trials.observations(rows + _obs("thick_fog", "better")), _ask(text="fog")
    )
    # "thick_fog" isn't named by "fog".
    assert len(got) == 5
    rows += _obs("rain", "better", aspect="light") + _obs(
        "rain", "worse", aspect="mood"
    )
    got = evidence.select(trials.observations(rows), _ask(text="fog and rain"))
    assert len(got) == 6
    rain = [o for o in got if o["changes"][0]["after"] == "rain"]
    assert any(o["hurt"] for o in rain) or not rain
    # An aspect the message names is enough.
    got = evidence.select(
        trials.observations(_obs("hat", "worse", aspect="light")),
        _ask(text="better lighting"),
    )
    assert [o["hurt"] for o in got] == [1]


def test_observations_group_by_the_checkpoints_key():
    a, b = _obs("fog", "better", "worse")
    b["checkpoint"] = "weak"
    c = {**_obs("fog", "better")[0], "trial": "v2", "checkpoint": "weak_v2"}
    got = trials.observations([a, b, c])
    assert sorted(o["total"] for o in got) == [1, 2]


# --- The turn ---------------------------------------------------------------------


@pytest.fixture
def cfg(monkeypatch):
    cfg = llm_client.LlmConfig(provider="openai_compatible", model="fake")
    monkeypatch.setattr(llm_client, "config", lambda: cfg)
    monkeypatch.setattr(llm_client, "hosted", lambda *a: False)
    return cfg


async def _turn(cfg, text, **kw):
    base = dict(
        prompt=PROMPT, checkpoint="weak.safetensors", workflow="wf", thread=HERE
    )
    return await advice.turn(text, cfg=cfg, **{**base, **kw})


async def test_an_ordinary_message_carries_nothing(library, cfg):
    also = AsyncMock()
    got = await _turn(cfg, "Make it night", also=also)
    assert (got.text, got.card, got.used) == ("", None, []) and got.check is also
    assert got.add_to({"variants": []}) == {"variants": []}


async def test_a_question_brings_the_card_and_trials_their_ids(tried, cfg):
    got = await _turn(cfg, "Which checkpoint draws fog better?")
    result = got.add_to({"variants": [], "used_memories": ["m1"]})
    [o] = got.observations
    assert result["used_memories"] == ["m1", o["id"]]
    assert o["changes"] == ["Prompt fog → fog:1.2"] and (o["helped"], o["hurt"]) == (
        1,
        1,
    )
    assert result["advice"]["other"]["key"] == "strong"
    assert "Result:" in got.text and "other conversations" in got.text
    left = await _turn(cfg, "More fog", ignore=got.used)
    assert left.text == "" and left.used == []


async def test_a_kept_turn_holds_no_trial_evidence(client, tried, cfg):
    got = await _turn(cfg, "Which checkpoint draws fog better?")
    result = got.add_to({"variants": []})
    kept = json.dumps(result)
    assert "helped" not in kept and "1.2" not in kept and "trials" not in kept

    async def looked_up():
        r = await client.get(
            "/llm/advice/observations",
            params={"ids": result["used_memories"], "thread": HERE},
        )
        assert r.status_code == 200, r.text
        return r.json()

    [o] = await looked_up()
    assert (o["helped"], o["hurt"]) == (1, 1)
    await _forget(THERE)
    assert await looked_up() == []


async def test_an_empty_prompt_is_not_called_unknown(library, cfg):
    got = await _turn(cfg, "Which checkpoint should I use?", prompt="")
    assert "no tags to compare yet" in got.text
    assert "too little" not in got.text and "too few" not in got.text


def test_a_long_prompt_keeps_the_comparison(monkeypatch):
    tags = [f"a_rather_long_tag_name_{i}" for i in range(60)]
    s = st.from_rows(
        [
            row
            for i, x in enumerate(tags)
            for row in (
                ("a", x, 40, (40, 24, 2, 40)[i % 4]),
                *([("b", x, 40, 40)] if i % 4 != 3 else [("b", x, 40, 2)]),
            )
        ],
        [("a", 100), ("b", 100)],
        [],
        set(tags),
    )
    got = advice.advise(s, tags, "a", ["b"])
    rows = [
        {
            "key": k,
            "name": k,
            "current": k == "a",
            "images": 100,
            "ran_here": 0,
            "installed": True,
            "scores": {"count": 0, "mean": None, "stars": [0] * 5},
            "tags": r,
            **(got["against"].get(k) or {"verdict": None, "more": [], "less": []}),
        }
        for k, r in got["rows"].items()
    ]
    text = advice.advice_text(
        {
            "tags": tags,
            "checkpoints": rows,
            "verdict": got["verdict"],
            "suggest": None,
            "locked": False,
            "fixed": False,
            "held": None,
        }
    )
    assert "draws more often than the one in use" in text
    assert 'the one in use, "a", draws more often: ' in text
    assert "Result:" in text and len(text) < advice.MAX_CHARS + 1200


@pytest.mark.parametrize("path", ["write", "edit"])
async def test_beside_the_memory_it_reaches_the_model_on_both_paths(
    tried, cfg, monkeypatch, path
):
    from unittest.mock import Mock

    from moire.services.llm import editor, vocab, writer

    monkeypatch.setattr(
        llm_client, "probe", AsyncMock(return_value={"vision": False, "model": "fake"})
    )
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=Mock()))
    monkeypatch.setattr(editor, "missing_parts", lambda *args: [])
    draft = AsyncMock(return_value={"reply": "Draft"})
    edits = AsyncMock(return_value={"variants": [{"reply": "Edit"}]})
    monkeypatch.setattr(writer, "_one", draft)
    monkeypatch.setattr(editor, "_edit_answer", edits)
    kw = dict(
        chat=True,
        capture=False,
        checkpoint="weak.safetensors",
        workflow="wf",
        thread=HERE,
    )
    if path == "write":
        result = await writer.write("More fog", use_taste=False, **kw)
        sent = str(draft.call_args.args[3])
    else:
        result = await editor.edit("More fog", "fog", ["fog"], "", 1, [], **kw)
        sent = str(edits.call_args.args[-2])
    assert "helped in 1 of 2, made it worse in 1" in sent
    [used] = result["used_memories"]
    assert used.startswith("obs_") and "advice" not in result


@pytest.mark.parametrize("taste", [False, True])
async def test_a_hosted_provider_reads_scores_only_with_taste_sharing(
    library, cfg, monkeypatch, taste
):
    from moire.services.llm import auto

    ask = "Which checkpoint should I use?"
    assert "Scores" in (await _turn(cfg, ask)).text
    monkeypatch.setattr(llm_client, "hosted", lambda *a: True)
    await auto.put_settings({"use_taste": taste})
    got = await _turn(cfg, ask)
    assert ("Scores" in got.text) is taste
    # The card is the user's own screen: it has them either way, and says
    # whether the model read them, so the reply stays out of later history.
    assert got.card["current"]["scores"]
    assert got.card["scored"] is taste


async def test_what_changed_since_is_caught_before_the_send(client, tried, cfg):
    also = AsyncMock()
    got = await _turn(cfg, "More fog", also=also)
    await got.check()
    assert also.await_count == 1
    _trial("since", "worse")
    with pytest.raises(llm_client.ContextChanged):
        await got.check()
    got = await _turn(cfg, "More fog")
    await got.check()
    await memory.put_settings({"trial_history": False})
    with pytest.raises(llm_client.ContextChanged):
        await got.check()


async def test_the_preview_lists_them_too(client, tried):
    body = {
        "text": "More fog",
        "checkpoint": "weak.safetensors",
        "workflow": "wf",
        "thread": HERE,
    }
    r = await client.post("/llm/memory/preview", json=body)
    [o] = r.json()["observations"]
    assert o["total"] == 2
    r = await client.post(
        "/llm/memory/preview", json={**body, "ignore_memories": [o["id"]]}
    )
    assert r.json()["observations"] == []


def test_a_brief_line_keeps_both_counts():
    [o] = trials.observations(_obs("fog", "better", "worse"))
    assert "helped in 1 of 2, made it worse in 1" in brief_text.observation_line(o)
