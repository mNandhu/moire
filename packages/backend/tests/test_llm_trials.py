"""Trials and comparisons (services/llm/trials.py, trial_store.py,
api/llm_trials.py, M3): snapshots, the server's diff, what an outcome can
teach, observations derived on read, opt-in storage keyed by thread, and the
comparisons a chat request carries."""

from __future__ import annotations

from unittest.mock import AsyncMock, Mock

import pytest
import sqlalchemy as sa

from moire.database import db, schema as t
from moire.services.generate import recipe_diff
from moire.services.metadata.prompt_parse import prompt_pieces
from moire.services.llm.open_suggestion import OpenSuggestion
from moire.services.llm import (
    baseline,
    brief_capture,
    brief_text,
    brief as brief_mod,
    client as llm_client,
    results,
    trial_store,
    trials,
    editor,
    replies,
    turns,
    vocab,
)

KEY = "thread-key-0001"
OTHER = "thread-key-0002"


# --- Fixtures ---------------------------------------------------------------


def _inputs(prompt: str, **kw) -> dict:
    return {
        "positive_text": prompt,
        "negative_text": kw.pop("negative", "lowres"),
        "checkpoint": kw.pop("checkpoint", "modelA.safetensors"),
        "sampling": kw.pop("sampling", {"steps": 28, "cfg": 5}),
        "width": 832,
        "height": 1216,
        "loras": [],
        "characters": [],
        "per_request": kw.pop("per_request", 1),
        "count": kw.pop("count", 1),
        **kw,
    }


def _batch(
    inputs: dict, seeds: list[int], outputs: dict[str, tuple[int, int]], created=100.0
) -> int:
    """A batch with a request per seed; ``outputs``: image id -> (request
    position, output index in it)."""
    with db.sync_tx() as conn:
        bid = conn.execute(
            sa.insert(t.generation_batches).values(
                name="b",
                generator_id="builtin",
                inputs=inputs,
                state="done",
                created_at=created,
            )
        ).inserted_primary_key[0]
        rids = []
        for i, s in enumerate(seeds):
            rids.append(
                conn.execute(
                    sa.insert(t.generation_requests).values(
                        batch_id=bid,
                        idx=i,
                        seed=s,
                        images=inputs.get("per_request"),
                        state="done",
                    )
                ).inserted_primary_key[0]
            )
        for image_id, (req, idx) in outputs.items():
            conn.execute(
                sa.insert(t.generation_outputs).values(
                    request_id=rids[req], idx=idx, filename=image_id, image_id=image_id
                )
            )
    return int(bid)


@pytest.fixture
def history(client):
    async def _set(on: bool) -> None:
        resp = await client.put("/llm/memory/settings", json={"trial_history": on})
        assert resp.status_code == 200, resp.text
        assert resp.json()["trial_history"] is on

    return _set


def _rows(table) -> int:
    with db.sync_conn() as conn:
        return conn.execute(sa.select(sa.func.count()).select_from(table)).scalar()


@pytest.fixture
def scene(seed):
    """A baseline (#1) from one batch and a trial batch with three outputs:
    two from the baseline's seed (the same and another position), one from
    another seed."""
    for iid in (
        "OUT:base.png",
        "OUT:t1.png",
        "OUT:t2.png",
        "OUT:t3.png",
        "OUT:other.png",
    ):
        seed(iid, gen={"source": "comfyui", "prompt": "x"})
    base = _batch(
        _inputs("1girl, rain, soft_lighting", per_request=2),
        [7],
        {"OUT:base.png": (0, 0)},
    )
    trial = _batch(
        _inputs("1girl, rain, rim_lighting", per_request=2, count=4),
        [7, 8],
        {"OUT:t1.png": (0, 0), "OUT:t2.png": (0, 1), "OUT:t3.png": (1, 0)},
        created=200.0,
    )
    return {"base": base, "trial": trial}


# --- The diff (pure) --------------------------------------------------------


def test_terms_keep_weights_and_drop_duplicates():
    assert recipe_diff.terms("1girl, (fog:1.1), Fog, rain") == [
        "1girl",
        "fog:1.1",
        "rain",
    ]


#: A Generator as load_generator reads it: no slot left to fill.
GEN = {"kind": "builtin", "graph": {}, "slots": {}}


def _snap(prompt: str, **kw) -> dict:
    return recipe_diff.from_batch(
        _inputs(prompt, **kw), GEN, seed=7, index=0, images=1, generator_id="builtin"
    )


def test_a_proposal_swap_is_one_change_and_an_extra_edit_is_the_users():
    base, run = _snap("rain, soft_lighting"), _snap("rain, rim_lighting, fog")
    proposed = [{"field": "Prompt", "before": "soft lighting", "after": "rim lighting"}]
    got = recipe_diff.diff(base, run, proposed)
    assert [(e["before"], e["after"], e["by"]) for e in got] == [
        ("soft_lighting", "rim_lighting", "proposal"),
        (None, "fog", "user"),
    ]


def test_without_the_proposal_each_term_counts_and_none_is_attributed():
    got = recipe_diff.diff(_snap("rain, soft_lighting"), _snap("rain, rim_lighting"))
    assert len(got) == 2 and all("by" not in e for e in got)


def test_a_stale_proposal_never_writes_the_diff():
    # Proposed against an older recipe (umbrella), applied after it moved:
    # the diff is what actually ran, and nothing it changed is explained.
    proposed = [{"field": "Prompt", "before": "umbrella", "after": "lantern"}]
    got = recipe_diff.diff(
        _snap("rain, soft_lighting"), _snap("rain, soft_lighting, fog"), proposed
    )
    assert [(e["after"], e["by"]) for e in got] == [("fog", "user")]


def test_weights_and_settings_are_changes_seed_is_not():
    base = _snap("rain, fog")
    run = recipe_diff.from_batch(
        _inputs("rain, (fog:1.2)", sampling={"steps": 28, "cfg": 7}),
        GEN,
        seed=99,
        index=None,
        images=1,
        generator_id="builtin",
    )
    got = {
        (e["field"], str(e["before"]), str(e["after"]))
        for e in recipe_diff.diff(base, run)
    }
    assert got == {("prompt", "fog", "fog:1.2"), ("cfg", "5", "7")}


def test_a_metadata_baseline_leaves_unknown_fields_out():
    base = recipe_diff.from_metadata(
        {"prompt": "rain, soft_lighting", "model": "modelA"}
    )
    assert {"seed", "steps", "cfg"} <= set(base["missing"])
    got = recipe_diff.diff(base, _snap("rain, rim_lighting"))
    assert {e["field"] for e in got} == {"prompt"}


def test_generator_defaults_fill_in_unless_the_workflow_changed_since():
    gen = {
        "graph": {"3": {"inputs": {"steps": 20, "cfg": 6}}},
        "slots": {"steps": ["3", "steps"], "cfg": ["3", "cfg"]},
        "kind": "custom",
        "updated_at": 50.0,
    }
    inputs = _inputs("rain", sampling={})
    fresh = recipe_diff.from_batch(
        inputs, gen, seed=1, index=0, images=1, generator_id="g", created_at=100.0
    )
    assert (fresh["steps"], fresh["cfg"]) == (20, 6) and not fresh["missing"]
    stale = recipe_diff.from_batch(
        inputs,
        {**gen, "updated_at": 150.0},
        seed=1,
        index=0,
        images=1,
        generator_id="g",
        created_at=100.0,
    )
    assert stale["steps"] is None and "workflow edited since it ran" in stale["missing"]


# --- What one outcome teaches (pure) ------------------------------------------


def _trial(
    base_prompt="rain, soft_lighting", run_prompt="rain, rim_lighting", base=None
):
    b = base or _snap(base_prompt)
    r = recipe_diff.from_batch(
        _inputs(run_prompt),
        GEN,
        seed=None,
        index=None,
        images=1,
        generator_id="builtin",
    )
    return {
        "batch": 2,
        "baseline_image": "B",
        "baseline": b,
        "trial": r,
        "diff": recipe_diff.diff(
            b,
            r,
            [{"field": "prompt", "before": "soft_lighting", "after": "rim_lighting"}],
        ),
    }


BASE = {"image": "B", "batch": 1, "seed": 7, "index": 0}


def test_a_deleted_workflow_lowers_confidence():
    base = recipe_diff.from_batch(
        _inputs("rain"), None, seed=7, index=0, images=1, generator_id="gone"
    )
    assert "workflow gone" in base["missing"]


def test_one_change_same_seed_and_output_is_a_change_level_lead():
    got = trials.assess(
        _trial(), BASE, {"image": "T", "batch": 2, "seed": 7, "index": 0}
    )
    assert got["level"] == "change" and got["reasons"] == []


@pytest.mark.parametrize(
    ("out", "reason"),
    [
        ({"seed": 8, "index": 0}, "different seed"),
        ({"seed": 7, "index": 1}, "different output in its batch"),
        ({"seed": None, "index": None}, "trial output's seed unknown"),
    ],
)
def test_a_changed_seed_or_output_lowers_confidence_with_a_reason(out, reason):
    got = trials.assess(_trial(), BASE, {"image": "T", "batch": 2, **out})
    assert got["level"] == "recipe" and reason in got["reasons"]


def test_several_changes_are_recipe_level_only():
    got = trials.assess(
        _trial(run_prompt="fog, rim_lighting"),
        BASE,
        {"image": "T", "batch": 2, "seed": 7, "index": 0},
    )
    assert got["level"] == "recipe" and got["reasons"][0] == "3 changes at once"


def test_missing_baseline_metadata_says_so():
    base = recipe_diff.from_metadata({"prompt": "rain, soft_lighting"})
    got = trials.assess(
        _trial(base=base),
        {"image": "B"},
        {"image": "T", "batch": 2, "seed": 7, "index": 0},
    )
    assert got["level"] == "recipe"
    assert "baseline recipe read from its file's metadata" in got["reasons"]
    assert "baseline lacks seed, checkpoint, sampler, steps, cfg" in got["reasons"]


def test_nothing_changed_teaches_nothing_and_other_pairs_are_preference_only():
    same = _trial(run_prompt="rain, soft_lighting")
    assert (
        trials.assess(same, BASE, {"image": "T", "batch": 2, "seed": 7, "index": 0})[
            "level"
        ]
        == "none"
    )
    other = trials.assess(_trial(), {"image": "X"}, {"image": "T", "batch": 2})
    assert other["level"] == "preference"


# --- Observations (pure) ----------------------------------------------------


def _o(
    trial,
    effect,
    *,
    first="B",
    second="T",
    at=0,
    preferred=None,
    ckpt="modelA",
    level="change",
    changes=None,
):
    return {
        "trial": trial,
        "first": first,
        "second": second,
        "effect": effect,
        "preferred": preferred,
        "aspect": "light",
        "checkpoint": ckpt,
        "workflow": "builtin",
        "at": at,
        "level": level,
        "changes": changes
        or [{"field": "prompt", "before": "soft_lighting", "after": "rim_lighting"}],
        "reasons": [],
    }


def test_counts_are_per_trial_with_contradictions_beside_support():
    got = trials.observations([_o("a", "better"), _o("b", "better"), _o("c", "worse")])
    [o] = got
    assert (o["helped"], o["hurt"], o["total"]) == (2, 1, 3)
    assert o["summary"] == "helped in 2 of 3, made it worse in 1 on modelA"
    assert [e["trial"] for e in o["conflicting"]] == ["c"]
    assert not o["lead"]


def test_one_success_is_a_lead():
    [o] = trials.observations([_o("a", "better")])
    assert o["lead"] and o["summary"] == "helped in 1 of 1 on modelA"


def test_siblings_count_once_and_the_latest_judgment_of_a_pair_wins():
    got = trials.observations(
        [
            _o("a", "worse", second="T1", at=1),
            _o("a", "better", second="T1", at=2),  # the same pair again
            _o("a", "worse", second="T2", at=3),  # a sibling disagrees
        ]
    )
    [o] = got
    assert o["total"] == 1 and o["other"][0]["effect"] == "mixed"
    assert "2 outputs of one batch, counted once" in o["reasons"]


def test_checkpoints_never_merge_and_unknown_ones_stay_apart():
    got = trials.observations(
        [
            _o("a", "better"),
            _o("b", "better", ckpt="modelB"),
            _o("c", "better", ckpt=None),
            _o("d", "better", ckpt=None),
        ]
    )
    assert len(got) == 4


def test_preference_is_counted_apart_from_the_effect():
    [o] = trials.observations([_o("a", "worse", preferred=True)])
    assert (o["helped"], o["hurt"], o["preferred"], o["judged"]) == (0, 1, 1, 1)


# --- Storage and routes -------------------------------------------------------


async def _record(client, scene, **kw):
    body = {
        "thread": KEY,
        "baseline": "OUT:base.png",
        "batch": scene["trial"],
        "created": 200.0,
        **kw,
    }
    resp = await client.post("/llm/trials", json=body)
    assert resp.status_code == 200, resp.text
    return resp.json()


async def _judge(client, scene, eid, second="OUT:t1.png", **kw):
    body = {
        "thread": KEY,
        "id": eid,
        "first": "OUT:base.png",
        "second": second,
        "effect": "better",
        "aspect": "light",
        "batch": scene["trial"],
        **kw,
    }
    resp = await client.post("/llm/trials/outcomes", json=body)
    assert resp.status_code == 200, resp.text
    return resp.json()


async def test_history_off_answers_the_same_and_stores_nothing(client, scene):
    got = await _record(
        client,
        scene,
        proposed=[
            {"field": "Prompt", "before": "soft lighting", "after": "rim lighting"}
        ],
    )
    assert got["stored"] is False
    assert [(e["before"], e["after"], e["by"]) for e in got["diff"]] == [
        ("soft_lighting", "rim_lighting", "proposal")
    ]
    assert got["baseline"]["seed"] == 7 and got["trial"]["seeds"] == [7, 8]
    out = await _judge(client, scene, "event-0001", trial=got)
    assert out["stored"] is False and out["evidence"]["level"] == "change"
    assert _rows(t.llm_trials) == 0 and _rows(t.llm_outcomes) == 0


async def test_history_on_keeps_trials_and_a_resent_event_once(client, scene, history):
    await history(True)
    got = await _record(client, scene)
    assert got["stored"] is True
    first = await _judge(client, scene, "event-0001")
    again = await _judge(client, scene, "event-0001")
    assert first["stored"] and again["duplicate"]
    assert _rows(t.llm_trials) == 1 and _rows(t.llm_outcomes) == 1
    listed = (await client.get("/llm/trials", params={"thread": KEY})).json()
    [o] = listed["observations"]
    assert o["summary"] == "helped in 1 of 1 on modelA" and o["level"] == "recipe"
    # Without a proposal, the swap counts as two changes.
    assert len(o["changes"]) == 2


async def test_private_turns_never_persist(client, scene, history):
    await history(True)
    assert (await _record(client, scene, private=True))["stored"] is False
    assert (await _judge(client, scene, "event-0002", private=True))["stored"] is False
    assert _rows(t.llm_trials) == 0 and _rows(t.llm_outcomes) == 0


async def test_a_private_mark_keeps_trials_and_judgments_off_the_server(
    client, scene, history
):
    """The mark alone, though the caller says nothing of it: the conversation
    that made it is gone, or on another device."""
    await history(True)
    with db.sync_tx() as conn:
        conn.execute(
            sa.update(t.generation_batches)
            .where(t.generation_batches.c._id == scene["base"])
            .values(inputs={**_inputs("1girl, rain"), "private": True})
        )
    assert (await _record(client, scene))["stored"] is False
    assert (await _judge(client, scene, "event-0002"))["stored"] is False
    assert _rows(t.llm_trials) == 0 and _rows(t.llm_outcomes) == 0


async def test_a_multi_output_batch_counts_as_one_trial(client, scene, history):
    await history(True)
    await _record(
        client,
        scene,
        proposed=[
            {"field": "Prompt", "before": "soft lighting", "after": "rim lighting"}
        ],
    )
    same = await _judge(client, scene, "event-0001", second="OUT:t1.png")
    pos = await _judge(client, scene, "event-0002", second="OUT:t2.png", effect="worse")
    seed = await _judge(client, scene, "event-0003", second="OUT:t3.png")
    assert same["evidence"]["level"] == "change"
    assert "different output in its batch" in pos["evidence"]["reasons"]
    assert "different seed" in seed["evidence"]["reasons"]
    listed = (await client.get("/llm/trials", params={"thread": KEY})).json()
    # Siblings disagree: one trial, mixed, under the lower-confidence group
    # its latest judgment sits in.
    totals = sum(o["total"] for o in listed["observations"])
    assert totals == 1 and len(listed["trials"]) == 1
    assert len(listed["trials"][0]["outcomes"]) == 3


async def test_the_snapshot_outlives_its_batches(client, scene, history):
    await history(True)
    await _record(client, scene)
    with db.sync_tx() as conn:
        conn.execute(sa.delete(t.generation_batches))
    listed = (await client.get("/llm/trials", params={"thread": KEY})).json()
    [trial] = listed["trials"]
    assert trial["baseline"]["prompt"] == ["1girl", "rain", "soft_lighting"]
    # Judged after the batch went: the output's seed is unknown now.
    got = await _judge(client, scene, "event-0009", outputs=["OUT:t1.png"])
    assert got["evidence"]["level"] == "recipe"
    assert "trial output's seed unknown" in got["evidence"]["reasons"]


async def test_a_deleted_baseline_says_so_and_keeps_its_batch_recipe(client, scene):
    with db.sync_tx() as conn:
        conn.execute(sa.delete(t.images).where(t.images.c._id == "OUT:base.png"))
    got = (await client.get("/llm/trials/baseline/OUT:base.png")).json()
    assert got["state"] == "deleted"
    assert got["batch"]["seed"] == 7 and got["recipe"]["source"] == "batch"
    assert (await _record(client, scene))["baseline_state"] == "deleted"


async def test_a_baseline_without_a_batch_falls_back_to_its_metadata(client, seed):
    seed(
        "L1:old.png",
        gen={"source": "a1111", "prompt": "rain, fog", "seed": 3},
        width=512,
        height=512,
    )
    got = (await client.get("/llm/trials/baseline/L1:old.png")).json()
    assert got["batch"] is None and got["recipe"]["source"] == "metadata"
    assert got["recipe"]["seed"] == 3 and got["state"] == "ok"


async def test_deleting_a_thread_deletes_its_evidence_only(client, scene, history):
    await history(True)
    await _record(client, scene)
    await _judge(client, scene, "event-0001")
    await _record(client, scene, thread=OTHER)
    await _judge(client, scene, "event-0002", thread=OTHER)
    async with db.async_tx() as conn:
        gone = await trial_store.delete_thread_tx(conn, KEY)
    assert gone == {"trials": 1, "outcomes": 1}
    left = (await client.get("/llm/trials")).json()
    assert len(left["trials"]) == 1 and left["trials"][0]["thread_key"] == OTHER


async def test_a_thread_deleted_meanwhile_keeps_nothing(
    client, scene, history, monkeypatch
):
    await history(True)
    real, real_provenance = trial_store.snapshot, trial_store.provenance

    async def gone():
        with db.sync_tx() as conn:
            conn.execute(
                sa.insert(t.conversations)
                .prefix_with("OR IGNORE")
                .values(_id=KEY, deleted_at=1.0)
            )

    async def snapshot(*a, **kw):
        got = await real(*a, **kw)
        await gone()
        return got

    async def provenance(*a, **kw):
        got = await real_provenance(*a, **kw)
        await gone()
        return got

    with monkeypatch.context() as m:
        m.setattr(trial_store, "snapshot", snapshot)
        assert (await _record(client, scene))["stored"] is False
    with db.sync_tx() as conn:
        conn.execute(sa.delete(t.conversations))
    monkeypatch.setattr(trial_store, "provenance", provenance)
    assert (await _judge(client, scene, "event-0001"))["stored"] is False
    assert _rows(t.llm_trials) == 0 and _rows(t.llm_outcomes) == 0


async def test_clearing_a_judgment_removes_its_outcomes_only(client, scene, history):
    await history(True)
    await _record(client, scene)
    await _judge(client, scene, "event-0001")
    await _judge(client, scene, "event-0002", effect="worse")
    await _record(client, scene, thread=OTHER)
    await _judge(client, scene, "event-0003", thread=OTHER)
    # Either order names the pair.
    resp = await client.request(
        "DELETE",
        "/llm/trials/outcomes",
        params={"thread": KEY, "first": "OUT:t1.png", "second": "OUT:base.png"},
        json=["event-0001", "event-0002", "event-0003"],
    )
    assert resp.json() == {"outcomes": 2}
    mine = (await client.get("/llm/trials", params={"thread": KEY})).json()
    assert mine["trials"] and not mine["trials"][0]["outcomes"]
    assert not mine["observations"]
    other = (await client.get("/llm/trials", params={"thread": OTHER})).json()
    assert len(other["trials"][0]["outcomes"]) == 1
    same = await client.request(
        "DELETE",
        "/llm/trials/outcomes",
        params={"thread": KEY, "first": "OUT:base.png", "second": "OUT:base.png"},
        json=["event-0001"],
    )
    assert same.status_code == 422


@pytest.mark.parametrize(
    "body",
    [
        {},  # no preference and no effect: nothing implicit is an outcome
        {"preference": "split"},  # a split names its aspects
        {"preference": "winner"},
        {"effect": "great"},
        {"second": "OUT:base.png", "effect": "better"},
    ],
)
async def test_only_an_explicit_judgment_is_an_outcome(client, scene, history, body):
    await history(True)
    payload = {
        "thread": KEY,
        "id": "event-0100",
        "first": "OUT:base.png",
        "second": "OUT:t1.png",
        **body,
    }
    payload.setdefault("effect", None)
    resp = await client.post("/llm/trials/outcomes", json=payload)
    assert resp.status_code == 422
    assert _rows(t.llm_outcomes) == 0


async def test_a_bad_thread_key_is_refused(client, scene):
    assert (
        await client.post(
            "/llm/trials", json={"thread": "x", "baseline": "B", "batch": 1}
        )
    ).status_code == 422
    assert (
        await client.get("/llm/trials", params={"thread": "../all"})
    ).status_code == 422


async def test_a_batch_id_that_comes_back_is_a_new_trial(client, scene, history):
    await history(True)
    first = await _record(client, scene)
    with db.sync_tx() as conn:
        conn.execute(
            sa.delete(t.generation_batches).where(
                t.generation_batches.c._id == scene["trial"]
            )
        )
        conn.execute(
            sa.insert(t.generation_batches).values(
                _id=scene["trial"],
                name="b",
                generator_id="builtin",
                inputs=_inputs("1girl, rain, fog"),
                state="done",
                created_at=300.0,
            )
        )
    again = await _record(client, scene, created=300.0)
    assert again["id"] != first["id"] and "fog" in again["trial"]["prompt"]
    assert _rows(t.llm_trials) == 2


async def test_a_private_trial_keeps_its_judgments_private(client, scene, history):
    off = await _record(client, scene, private=True)
    await history(True)
    got = await _judge(client, scene, "event-0200", trial={**off, "private": True})
    assert got["stored"] is False
    assert _rows(t.llm_trials) == 0 and _rows(t.llm_outcomes) == 0


def _worn(text, tags, **kw):
    one = {"tag": "alice", "tags": tags, **kw}
    return recipe_diff.from_batch(
        _inputs(text, characters=[one] if tags is not None else []),
        GEN,
        seed=7,
        index=0,
        images=1,
        generator_id="builtin",
    )


def test_a_tag_moved_between_the_prompt_and_a_character_is_no_change():
    text = "alice_(x), red_hair, rain"
    typed = _worn(text, ["alice_(x)"])
    worn = _worn(text, ["alice_(x)", "red_hair"])
    assert recipe_diff.diff(typed, worn) == recipe_diff.diff(worn, typed) == []
    # The same character with another look is a change.
    blue = _worn("alice_(x), blue_hair, rain", ["alice_(x)", "blue_hair"])
    assert [recipe_diff.describe(e) for e in recipe_diff.diff(worn, blue)] == [
        "Prompt -red_hair",
        "Prompt +blue_hair",
    ]
    # A character added who has what the prompt said before.
    bare = _worn("red_hair, rain", None)
    assert [e["field"] for e in recipe_diff.diff(bare, worn)] == ["character"]


def test_a_character_swap_is_not_term_by_term():
    a = {"tag": "alice", "tags": ["alice_(x)", "red_hair"]}
    b = {"tag": "bea", "tags": ["bea_(y)", "blue_hair"]}
    base = recipe_diff.from_batch(
        _inputs("alice_(x), red_hair, rain", characters=[a]),
        GEN,
        seed=7,
        index=0,
        images=1,
        generator_id="builtin",
    )
    run = recipe_diff.from_batch(
        _inputs("bea_(y), blue_hair, rain", characters=[b]),
        GEN,
        seed=7,
        index=0,
        images=1,
        generator_id="builtin",
    )
    got = recipe_diff.diff(
        base, run, [{"field": "Characters", "before": "alice", "after": "bea"}]
    )
    assert [(e["field"], e["by"]) for e in got] == [
        ("character", "proposal"),
        ("character", "proposal"),
    ]


async def test_another_batch_under_the_id_is_not_the_trial(client, scene):
    resp = await client.post(
        "/llm/trials",
        json={
            "thread": KEY,
            "baseline": "OUT:base.png",
            "batch": scene["trial"],
            "created": 999.0,
        },
    )
    assert resp.status_code == 404


async def test_a_long_proposal_is_trimmed_never_refused(client, scene, history):
    await history(True)
    swap = {"field": "Prompt", "before": "soft lighting", "after": "rim lighting"}
    prose = {"field": "Prompt", "before": "", "after": "a long line " * 40}
    many = [{"field": "Prompt", "before": "", "after": f"tag_{i}"} for i in range(80)]
    got = await _record(client, scene, proposed=[swap, prose, *many])
    assert got["stored"] is True
    # Read whole, the oldest change too: the swap is the proposal's, not the
    # user's; and only what explains the diff is kept.
    assert [(e["before"], e["after"], e["by"]) for e in got["diff"]] == [
        ("soft_lighting", "rim_lighting", "proposal")
    ]
    assert got["proposed"] == [swap]


async def test_each_branch_keeps_its_own_judgment(client, scene, history):
    await history(True)
    await _record(client, scene, branch=0)
    await _judge(client, scene, "event-0001", branch=0)
    await _judge(client, scene, "event-0002", branch=1, effect="worse")
    [o] = (await client.get("/llm/trials", params={"thread": KEY})).json()[
        "observations"
    ]
    # Neither replaces the other, and the trial and its output count once.
    assert (o["total"], o["other"][0]["effect"]) == (1, "mixed")
    assert o["other"][0]["outputs"] == 1
    pair = {"thread": KEY, "first": "OUT:base.png", "second": "OUT:t1.png"}
    resp = await client.request(
        "DELETE",
        "/llm/trials/outcomes",
        params={**pair, "branch": 1},
        json=["event-0001", "event-0002"],
    )
    assert resp.json() == {"outcomes": 1}
    [o] = (await client.get("/llm/trials", params={"thread": KEY})).json()[
        "observations"
    ]
    assert (o["helped"], o["hurt"]) == (1, 0)
    # One kept before branches were: it reads, and any branch clears it.
    with db.sync_tx() as conn:
        conn.execute(sa.update(t.llm_outcomes).values(branch=None))
    listed = (await client.get("/llm/trials", params={"thread": KEY})).json()
    assert listed["observations"][0]["total"] == 1
    resp = await client.request(
        "DELETE",
        "/llm/trials/outcomes",
        params={**pair, "branch": 1},
        json=["event-0001"],
    )
    assert resp.json() == {"outcomes": 1}


async def test_a_kept_judgment_is_cleared_with_history_off_and_memory_paused(
    client, scene, history
):
    await history(True)
    await _record(client, scene, branch=0)
    await _judge(client, scene, "event-0001", branch=0)
    await history(False)
    resp = await client.put("/llm/memory/settings", json={"paused": True})
    assert resp.status_code == 200, resp.text
    resp = await client.request(
        "DELETE",
        "/llm/trials/outcomes",
        params={
            "thread": KEY,
            "first": "OUT:base.png",
            "second": "OUT:t1.png",
            "branch": 0,
        },
        json=["event-0001"],
    )
    assert resp.json() == {"outcomes": 1}


def test_a_baseline_naming_no_character_compares_the_characters_tags():
    hero = {"tag": "alice", "tags": ["alice_(x)", "red_hair"]}
    inputs = _inputs("alice_\\(x\\), (red_hair:1.2), rain, fog", characters=[hero])
    run = recipe_diff.from_batch(
        inputs, GEN, seed=7, index=0, images=1, generator_id="builtin"
    )
    assert run["prompt"] == ["rain", "fog"]
    # The original batch deleted: only its file's prompt is left.
    base = recipe_diff.from_metadata(
        {"prompt": "alice_\\(x\\), (red_hair:1.2), rain", "model": "modelA"}
    )
    got = recipe_diff.diff(base, run, [])
    assert [(e["before"], e["after"], e["by"]) for e in got] == [(None, "fog", "user")]
    # A snapshot kept before those tags were still reads.
    old = {k: v for k, v in run.items() if k != "worn"}
    assert {e["before"] or e["after"] for e in recipe_diff.diff(base, old)} == {
        "alice_(x)",
        "red_hair:1.2",
        "fog",
    }


# --- What a chat request carries ----------------------------------------------


def _comparison(**kw) -> dict:
    return {
        "first": "#1",
        "second": "#2",
        "first_role": "baseline",
        "second_role": "trial",
        "preference": "second",
        "effect": "worse",
        "aspect": "light",
        "trial": "t1",
        "changes": [
            {
                "field": "prompt",
                "before": "soft_lighting",
                "after": "rim_lighting",
                "by": "proposal",
            }
        ],
        "level": "change",
        "checkpoint": "modelA",
        **kw,
    }


async def test_comparisons_reach_the_model_and_hidden_images_drop(
    client, seed, monkeypatch, history
):
    seed("L1:a.png", gen={"source": "comfyui", "prompt": "x"})
    seed("L1:b.png", gen={"source": "comfyui", "prompt": "x"}, quarantined=True)
    monkeypatch.setattr(llm_client, "config", Mock(return_value=Mock()))
    g = Mock()
    g.danbooru.tags = {}
    g.boilerplate.return_value = False
    g.status.side_effect = lambda x: {"tag": x, "status": "known"}
    g.section.return_value = "other"
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(turns, "checkpoint_note", AsyncMock(return_value=("", None)))
    monkeypatch.setattr(editor, "open_facet", lambda _t: None)
    monkeypatch.setattr(editor, "missing_parts", lambda *_: [])
    chat = AsyncMock(return_value={"find_images": {}, "reply": "Sure.", "changes": []})
    monkeypatch.setattr(llm_client, "chat_json", chat)
    await history(True)
    brief = {
        "baseline": "#1",
        "baseline_prompt": "rain, soft_lighting",
        "comparisons": [
            _comparison(),
            _comparison(
                first="#3",
                second="#1",
                first_role="other",
                level="preference",
                effect=None,
                note="hidden one",
            ),
        ],
        "images": {"#1": "L1:a.png", "#2": "L1:a.png", "#3": "L1:b.png"},
    }
    resp = await client.post(
        "/llm/edit",
        json={
            "text": "make the rain heavier",
            "current": "rain, rim_lighting",
            "tags": ["rain", "rim_lighting"],
            "layers": "",
            "chat": True,
            "brief": brief,
        },
    )
    assert resp.status_code == 200, resp.text
    sent = [c for c in chat.call_args_list if c.kwargs.get("name") == "edit_prompt"][
        -1
    ].args[1]
    system, user = sent[0]["content"], sent[1]["content"]
    assert "never merge them" in system
    assert "#1 (the baseline) vs #2 (a trial output)" in user
    assert "preference: prefers #2; intended effect on light: worse" in user
    assert "ran with this prompt: rain, soft_lighting" in user
    assert "hidden one" not in user and "L1:a.png" not in user
    # A chat turn is never an outcome.
    assert _rows(t.llm_outcomes) == 0 and _rows(t.llm_trials) == 0


def test_the_block_drops_old_comparisons_whole():
    many = [_comparison(note="n" * 280, trial=f"t{i}") for i in range(8)]
    out = brief_text.render_comparisons(brief_mod.Brief(comparisons=many))
    assert len(out) <= brief_text.MAX_COMPARISON_CHARS
    lines = [x for x in out.splitlines() if x.startswith("- #")]
    assert lines and all(
        "evidence: one change, same seed and output: a lead to check, not a rule" in x
        for x in lines
    )


def test_a_long_line_loses_its_changes_never_its_caveat():
    many = [{"field": "prompt", "after": f"tag_{i}_" + "x" * 60} for i in range(40)]
    out = brief_text.render_comparisons(
        brief_mod.Brief(
            comparisons=[
                _comparison(
                    level="recipe",
                    changes=many,
                    reasons=["40 changes at once", "different seed"],
                    note="n" * 300,
                )
            ]
        )
    )
    assert "credit no single change; lower confidence: different seed" in out


def test_the_baseline_prompt_goes_whole_outside_the_budget():
    prompt = ", ".join(f"tag_{i}" for i in range(400))
    assert len(prompt) > 2000
    out = brief_text.render_comparisons(
        brief_mod.Brief(
            baseline="#1", baseline_prompt=prompt, comparisons=[_comparison()]
        )
    )
    assert out.endswith(prompt)


async def test_the_send_time_check_covers_the_baseline_prompt(seed, monkeypatch):
    from moire.services.llm import trial_store
    from moire.services.tags import sensitivity_filter

    seed("L1:a.png")
    seed("L1:hidden.png", quarantined=True)
    b = brief_mod.Brief

    # No id to check it by: not sent.
    got = await trial_store.checked(b(baseline="#1", baseline_prompt="rain"))
    assert got.baseline_prompt is None
    got = await trial_store.checked(
        b(baseline="#1", baseline_prompt="rain", images={"#1": "L1:hidden.png"})
    )
    assert got.baseline_prompt is None and got.images == {}
    got = await trial_store.checked(
        b(baseline="#1", baseline_prompt="rain", images={"#1": "L1:a.png"})
    )
    assert got.baseline_prompt == "rain"
    # A filtered change is withheld, so the count stays.
    monkeypatch.setattr(
        sensitivity_filter, "text_allowed", lambda x: "secret" not in (x or "")
    )
    two = _comparison(
        level="recipe",
        changes=[
            {"field": "prompt", "after": "secret_tag"},
            {"field": "cfg", "before": "5", "after": "7"},
        ],
    )
    got = await trial_store.checked(
        b(comparisons=[two], images={"#1": "L1:a.png", "#2": "L1:a.png"})
    )
    assert [c.after for c in got.comparisons[0].changes] == ["(withheld)", "7"]
    assert "2 changes at once" in brief_text.render_comparisons(got)


@pytest.mark.parametrize(
    ("kw", "want"),
    [
        (
            {
                "level": "recipe",
                "changes": [
                    {"field": "prompt", "after": "a"},
                    {"field": "cfg", "before": "5", "after": "7"},
                ],
                "reasons": ["2 changes at once"],
            },
            "credit no single change",
        ),
        ({"effect": "unchanged"}, "inconclusive, no lesson"),
        (
            {"level": "recipe", "reasons": ["baseline lacks seed"]},
            "not a clean comparison: no firm lesson; lower confidence: baseline lacks seed",
        ),
        (
            {
                "preference": "split",
                "aspects": {"framing": "first", "light": "second"},
                "effect": None,
            },
            "split by aspect: framing from #1, light from #2",
        ),
    ],
)
def test_each_comparison_says_what_it_can_teach(kw, want):
    out = brief_text.render_comparisons(
        brief_mod.Brief(comparisons=[_comparison(**kw)])
    )
    assert want in out


def test_the_latest_observations_go_clipped_with_their_counts():
    def one(i, **kw):
        change = {"field": "prompt", "after": f"tag_{i}"}
        return _comparison(trial=f"t{i}", second=f"#{i + 2}", changes=[change], **kw)

    comparisons = [one(i) for i in range(6)]
    # The first group gets the newest evidence.
    comparisons.append(
        _comparison(
            trial="t9", second="#9", changes=[{"field": "prompt", "after": "tag_0"}]
        )
    )
    out = brief_text.render_comparisons(brief_mod.Brief(comparisons=comparisons))
    seen = out.split("Trial results so far")[1].splitlines()[1:]
    assert [x.split(":")[0] for x in seen] == [
        f"- Prompt +tag_{i}" for i in (3, 4, 5, 0)
    ]
    long = [{"field": "prompt", "after": f"{i}" + "x" * 190} for i in range(6)]
    wide = brief_text.render_comparisons(
        brief_mod.Brief(
            comparisons=[
                _comparison(level="recipe", changes=long, checkpoint="m" * 200)
            ]
        )
    )
    line = wide.split("Trial results so far")[1].splitlines()[1]
    assert len(line) < 400
    assert "and 5 more: made it worse in 1 of 1 on mmm" in line
    assert line.endswith("(recipe-level: not any one change)")


# Going back to the baseline, by the app.


def _tried(changes=None, prompt="rain, umbrella", **kw):
    """A brief whose trial put neon lights in place of the umbrella."""
    changes = changes or [
        {"field": "prompt", "before": "umbrella", "after": "neon_lights"}
    ]
    return brief_mod.Brief(
        baseline="#1",
        baseline_prompt=prompt,
        comparisons=[_comparison(**{"aspect": None, "changes": changes, **kw})],
    )


@pytest.mark.parametrize(
    ("message", "want"),
    [
        ("Both of those went worse. Go back to the baseline.", True),
        ("That's worse, let's go back to #1 and add fog", True),
        ("Can you revert to the baseline prompt?", True),
        ("Restore the original.", True),
        ("That's not working, go back to the baseline.", True),
        ("It was better before, so go back to the baseline.", True),
        ("nah, go back to the first one", True),
        ("Undo that.", True),
        ("revert", True),
        ("Put it back how it was before.", True),
        ("go back to how it was", True),
        ("The old one was better, use that again.", True),
        ("go back to the previous version", True),
        ("If the next one is worse, go back to the baseline.", False),
        ("Should we go back to the baseline?", False),
        ("Is it worth going back to the baseline?", False),
        ("Don't go back to the baseline.", False),
        ("Don't undo that.", False),
        ("Please explain how to go back to the baseline?", False),
        ("How do I go back to the baseline", False),
        ("Go back to the baseline's framing.", False),
        ("Go back to #3.", False),
        ("Undo the fog.", False),
        ("Have her go back to the house.", False),
        ("Put it back on the table.", False),
        ("Use that again.", False),
        ("Try another version.", False),
    ],
)
def test_only_an_instruction_goes_back_to_the_baseline(message, want):
    got = baseline.asks_back(message, _tried(), baseline.Draft("rain, neon_lights"))
    assert bool(got) is want


def test_an_undo_goes_back_only_when_the_trial_is_all_that_changed():
    # The user has edited since: undoing "that" isn't the whole way back.
    edited = baseline.Draft("rain, neon_lights, fog")
    assert not baseline.asks_back("Undo that.", _tried(), edited)
    assert baseline.asks_back("Go back to the baseline.", _tried(), edited)
    swap = [{"field": "character", "before": "alice", "after": "bob"}]
    cast = _tried(swap, prompt="rain").model_copy(
        update={"baseline_characters": ["alice"], "baseline_negative": ""}
    )

    def undo(text="rain", negative="", characters=("bob",)):
        draft = baseline.Draft(text, (), negative, characters)
        return bool(baseline.asks_back("Undo that.", cast, draft))

    assert undo()
    assert not undo("rain, fog") and not undo(negative="text")
    assert not undo(characters=["bob", "eve"])
    # Over an open suggestion it is about that one.
    draft = baseline.Draft("rain, neon_lights", ["rain", "neon_lights"])
    assert baseline.restore(_tried(), "Undo that.", draft)
    assert baseline.restore(_tried(), "Undo that.", draft, pending=True) is None
    # "The first one" is the baseline only when it is.
    later = _tried(first="#4", second="#5").model_copy(update={"baseline": "#4"})
    assert baseline.asks_back("Go back to the first one.", later)
    other = _tried(first="#2").model_copy(update={"baseline": "#4"})
    assert not baseline.asks_back("Go back to the first one.", other)


def _back(
    current,
    tags=None,
    base="rain, umbrella",
    text="Go back to the baseline.",
    locks=(),
    **draft,
):
    b = brief_mod.Brief(baseline="#1", baseline_prompt=base, **draft.pop("brief", {}))
    names = [n for n, k, _ in prompt_pieces(current) if k == "tag"]
    names = names if tags is None else tags
    return baseline.restore(
        b, text, baseline.Draft(current, names, locks=locks, **draft)
    )


def test_the_way_back_is_worked_out_from_both_prompts():
    got = _back("rain, neon lights").prompt
    # One tag for another goes in its place.
    assert got.changes == [{"before": "neon_lights", "after": "umbrella"}]
    assert got.text == "rain, umbrella" and not got.left
    # The request's own words, and what it says of the trial, keep nothing.
    text = "The fog made it worse, go back to the baseline."
    got = _back("rain, on_back, looking_back, fog", base="rain", text=text)
    assert [c["before"] for c in got.prompt.changes] == [
        "on_back",
        "looking_back",
        "fog",
    ]
    assert not got.prompt.kept
    assert _back("rain", text="Try another version.") is None
    same = _back("umbrella, rain")
    assert not same.prompt.changes and "already #1's" in same.said()
    # What the message holds back is not in it, and said.
    got = _back(
        "rain, neon_lights", text="Go back to the baseline but keep the neon lights."
    )
    assert got.prompt.changes == [{"before": "", "after": "umbrella"}]
    assert "I kept neon lights" in got.said() and got.rest == ""
    got = _back(
        "rain, neon_lights", text="Go back to the baseline without the umbrella."
    )
    assert got.prompt.changes == [{"before": "neon_lights", "after": ""}]
    got = _back(
        "rain, fog", base="rain, fog", text="Go back to the baseline without fog."
    )
    assert got.prompt.changes == [{"before": "fog", "after": ""}]
    # A lock holds, and is said.
    got = _back("rain, fog", base="rain", locks=["tag:fog"])
    assert not got.prompt.changes and got.prompt.text == "rain, fog"
    assert (
        "Back to" not in got.said()
        and "Locked, so left as they are: fog." in got.said()
    )
    got = _back("rain, fog", base="rain", locks=["Prompt"])
    assert not got.prompt.changes and "Locked, so left as it is" in got.said()
    # What no edit reaches is said.
    got = _back("rain, umbrella, fog", ["rain", "umbrella"])
    assert got.prompt.left == ["fog"] and "by hand: fog" in got.said()


@pytest.mark.parametrize(
    ("current", "base", "changes"),
    [
        # Twice in one, once in the other, at any weights.
        ("fog, fog", "fog", [("fog, fog", "fog")]),
        ("fog", "fog, (fog:1.2)", [("fog", "fog, (fog:1.2)")]),
        ("rain", "rain, fog, fog", [("", "fog"), ("", "fog")]),
        ("rain, fog, fog", "rain", [("fog", "")]),
        (
            "(fog:1.2), (fog:1.2)",
            "(fog:1.2), (fog:1.5)",
            [("(fog:1.2), (fog:1.2)", "(fog:1.2), (fog:1.5)")],
        ),
        # Weights, symbols and years.
        ("(rain:1.2)", "rain", [("(rain:1.2)", "rain")]),
        ("rain", "rain, (rose_\\(flower\\):1.3)", [("", "(rose_\\(flower\\):1.3)")]),
        (
            "^_^, 2024",
            ":3, 2023",
            [("^_^", ""), ("2024", ""), ("", ":3"), ("", "2023")],
        ),
    ],
)
def test_the_way_back_is_exact(current, base, changes):
    got = _back(current, base=base).prompt
    assert [(c["before"], c["after"]) for c in got.changes] == changes
    assert sorted(prompt_pieces(got.text)) == sorted(prompt_pieces(base))


def test_the_negative_and_the_characters_come_back_too():
    brief = {"baseline_negative": "blurry", "baseline_characters": ["alice"]}

    def back(text="Go back to the baseline.", **kw):
        return _back(
            "rain, fog",
            base="rain",
            text=text,
            brief=brief,
            **{"negative": "blurry, text", "characters": ["bob"], **kw},
        )

    got = back()
    assert got.negative.changes == [{"before": "text", "after": ""}]
    assert got.characters == ["alice"]
    assert got.said().startswith("Back to #1's prompt, negative prompt and characters.")
    assert back("Go back to the baseline but keep bob.").characters == ["alice", "bob"]
    assert back(locks=["Characters"]).characters == ["bob"]
    assert back(locks=["tag:bob"]).characters == ["alice", "bob"]
    assert back(locks=["Negative"]).negative.changes == []


async def test_a_withheld_character_is_unknown_not_gone(monkeypatch, seed):
    seed("L1:a.png", gen={"source": "comfyui", "prompt": "x"})
    allowed = trial_store.sensitivity_filter.text_allowed
    monkeypatch.setattr(
        trial_store.sensitivity_filter,
        "text_allowed",
        lambda x: x != "eve" and allowed(x),
    )
    brief = brief_mod.Brief(
        baseline="#1",
        baseline_prompt="rain",
        baseline_characters=["eve"],
        images={"#1": "L1:a.png"},
    )
    got = await trial_store.checked(brief)
    assert got.baseline_prompt == "rain" and got.baseline_characters is None


@pytest.mark.parametrize(
    ("message", "rest"),
    [
        ("That went worse. Go back to the baseline.", ""),
        ("nah, go back to the baseline please", ""),
        ("Go back to the baseline but keep the umbrella.", ""),
        ("Go back to the baseline and add fog.", "add fog"),
        ("Go back to the baseline. Why did it fail?", "Why did it fail?"),
        ("Go back to the baseline, then make it moodier", "make it moodier"),
    ],
)
def test_what_else_the_message_asks(message, rest):
    m = baseline.asks_back(message, brief_mod.Brief(baseline="#1"))
    assert baseline.rest_of(message, m) == rest


def _edit_setup(monkeypatch, *answers):
    """editor.edit with the model's ``answers``, one per edit call."""
    monkeypatch.setattr(llm_client, "config", Mock(return_value=Mock()))
    g = Mock()
    g.danbooru.tags = {}
    g.boilerplate.return_value = False
    g.status.side_effect = lambda x: {"tag": x, "status": "known"}
    g.section.return_value = "other"
    monkeypatch.setattr(vocab, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(turns, "checkpoint_note", AsyncMock(return_value=("", None)))
    monkeypatch.setattr(editor, "missing_parts", lambda *_: [])
    left = [{"find_images": {}, "changes": [], **a} for a in answers]

    async def chat(cfg, msgs, **kw):
        if kw["name"] == "prompt_clashes":
            return {"remove": []}
        assert kw["name"] == "edit_prompt", kw["name"]
        sent.append(msgs)
        return left.pop(0)

    sent: list = []
    monkeypatch.setattr(llm_client, "chat_json", chat)
    return sent


async def _go_back(text="Go back to the baseline.", brief=None, **kw):
    out = await editor.edit(
        text,
        "rain, neon_lights",
        ["rain", "neon_lights"],
        "",
        1,
        [],
        chat=True,
        brief=brief
        or brief_mod.Brief(baseline="#1", baseline_prompt="rain, umbrella", **kw),
    )
    return out["variants"][0]


BACK = [{"before": "neon_lights", "after": "umbrella"}]


async def test_going_back_needs_no_model_and_is_never_only_claimed(monkeypatch):
    sent = _edit_setup(monkeypatch)
    # What the brief avoided before doesn't hold the way back up.
    v = await _go_back(avoid=[{"text": "umbrella"}], keep=[{"text": "neon lights"}])
    assert v["changes"] == BACK and v["reply"].startswith("Back to #1's prompt.")
    assert not sent


async def test_a_bare_way_back_calls_no_model_at_all(monkeypatch):
    _edit_setup(monkeypatch)
    capture = AsyncMock(return_value={})
    monkeypatch.setattr(brief_capture, "capture", capture)
    await _go_back()
    assert not capture.called
    await _go_back("Go back to the baseline but keep the rain.")
    assert capture.called


async def test_why_it_failed_is_the_apps_to_say_beside_the_way_back(monkeypatch):
    sent = _edit_setup(monkeypatch)
    v = await _go_back("Go back to the baseline. Why did it fail?", _tried())
    assert v["changes"] == BACK and not sent
    assert v["reply"].startswith("Back to #1's prompt.")
    assert "The only change was umbrella swapped for neon lights" in v["reply"]


async def test_going_back_over_an_open_suggestion_starts_from_the_draft(monkeypatch):
    _edit_setup(monkeypatch)
    pending = OpenSuggestion(
        on=[{"field": "Prompt", "before": "", "after": "fog"}],
        draft={"current": "rain", "tags": ["rain"]},
    )

    async def ask(text, brief, current="rain, fog"):
        out = await editor.edit(
            text,
            current,
            ["rain", "fog"],
            "",
            1,
            [],
            chat=True,
            brief=brief,
            open_suggestion=pending,
        )
        return out["variants"][0]

    b = brief_mod.Brief(baseline="#1", baseline_prompt="rain, fog, fog")
    v = await ask("Go back to the baseline.", b)
    assert v["changes"] == [{"before": "", "after": "fog"}] * 2
    assert v["outcome"] == "refined"
    # A question about the trial leaves the suggestion open.
    v = await ask("Did it work?", _tried())
    assert v["outcome"] == "reply" and not v["changes"]


async def test_what_else_is_asked_is_done_on_the_prompt_gone_back(monkeypatch):
    sent = _edit_setup(
        monkeypatch,
        {
            "reply": "I've reverted the prompt to the baseline. Fog adds depth.",
            "changes": [{"before": "", "after": "fog"}],
        },
    )
    v = await _go_back("Go back to the baseline and add fog.")
    assert v["changes"] == [*BACK, {"before": "", "after": "fog"}]
    assert "Prompt: rain, umbrella" in sent[0][1]["content"]
    assert v["reply"].startswith("Back to #1's prompt.")
    assert "reverted" not in v["reply"] and "Fog adds depth." in v["reply"]


async def test_a_promise_without_edits_is_asked_again(monkeypatch):
    claim = {"reply": "I'll put the old look back for you."}
    sent = _edit_setup(monkeypatch, claim, claim)
    v = await _go_back("The look of before, please")
    assert len(sent) == 2 and v["changes"] == []
    assert v["reply"] == "Nothing was changed."


# Mixing the two images compared.


def _split(**aspects):
    changes = [
        {"field": "prompt", "before": "soft_light"},
        {"field": "prompt", "after": "neon_lights"},
        {"field": "prompt", "before": "close-up", "after": "wide_shot"},
        {"field": "prompt", "after": "rain"},
    ]
    return _tried(
        changes, level="recipe", effect=None, preference="split", aspects=aspects
    )


def _mixed(
    brief, text="Mix the two.", current="1girl, neon_lights, wide_shot, rain", **kw
):
    names = [n for n, _, _ in prompt_pieces(current)]
    lit = {"soft_light": "lighting", "neon_lights": "lighting"}
    return baseline.mix(
        brief, text, baseline.Draft(current, names, **kw), lambda t: lit.get(t, "other")
    )


def test_a_mix_takes_each_aspect_from_its_image():
    split = _split(light="first", framing="second")
    got = _mixed(split, "Mix the two: try another version.")
    assert sorted(got.prompt.changes, key=str) == [
        {"before": "", "after": "soft_light"},
        {"before": "neon_lights", "after": ""},
    ]
    assert got.said() == "Light from #1: soft light. Framing from #2: wide shot."
    assert got.rest == ""
    held = _mixed(split, locks=["tag:neon lights"])
    assert held.prompt.changes == [{"before": "", "after": "soft_light"}]
    assert "neon lights" in held.said()
    # Nothing of what was split differs: the model's.
    assert _mixed(_split(pose="first")) is None


def test_a_mix_brings_the_preferred_weight():
    change = {"field": "prompt", "before": "soft_light:1.1", "after": "soft_light:1.5"}
    split = _tried(
        [change], effect=None, preference="split", aspects={"light": "second"}
    )
    got = _mixed(split, current="(soft_light:1.1)")
    assert got.prompt.changes == [
        {"before": "(soft_light:1.1)", "after": "(soft_light:1.5)"}
    ]


@pytest.mark.parametrize(
    ("message", "want", "rest"),
    [
        ("Mix the two.", True, ""),
        ("Combine both images", True, ""),
        ("Mix #1 and #2", True, ""),
        ("Take the best of both.", True, ""),
        ("Mix the two and add fog.", True, "add fog"),
        ("Mix #1 and #3", False, None),
        ("Mix the two colors in her dress", False, None),
        ("Blend them into the background", False, None),
        ("Try again.", False, None),
    ],
)
def test_only_a_wish_to_mix_the_two_images_mixes(message, want, rest):
    got = _mixed(_split(light="first"), message)
    assert bool(got) is want
    assert not want or got.rest == rest


# What the comparisons show, in the app's words.

SWAP = [{"field": "prompt", "before": "motion_blur", "after": "speed_lines"}]


def _said(message, *cs, **kw):
    return results.said(
        brief_mod.Brief(comparisons=[{**c, "aspect": None} for c in cs]), message, **kw
    )


@pytest.mark.parametrize(
    ("kw", "has", "hasnt"),
    [
        (
            {"effect": "better"},
            ["only change was motion blur swapped for speed lines", "one try"],
            [],
        ),
        (
            {"effect": "worse", "preference": "second"},
            [
                "You like #2 more, but you said the change made it worse.",
                "keep #2 if you go by the look",
            ],
            [],
        ),
        ({"effect": "unchanged"}, ["You saw no difference", "a stronger form"], []),
        ({"effect": "mixed"}, ["better in part and worse in part"], ["no difference"]),
        (
            {"effect": None, "preference": "second"},
            ["You like #2 more.", "not proof"],
            ["you said"],
        ),
        (
            {"effect": "better", "level": "recipe", "reasons": ["different seed"]},
            ["there was also a different seed", "Run it again with #1's seed"],
            ["good sign"],
        ),
        (
            {"effect": "better", "level": "none", "changes": []},
            ["says nothing about any tag"],
            [],
        ),
        (
            {
                "effect": "better",
                "level": "recipe",
                "changes": SWAP * 3,
                "reasons": ["3 changes at once"],
            },
            ["3 things changed at once", "no telling which"],
            ["speed lines"],
        ),
    ],
)
def test_one_comparison_is_told_as_it_is(kw, has, hasnt):
    out = _said(
        "What did that teach us?",
        _comparison(**{"changes": SWAP, "preference": None, **kw}),
    )
    assert all(x in out for x in has) and not any(x in out for x in hasnt), out


def test_the_same_seed_counts_for_more_than_the_latest():
    clean = _comparison(changes=SWAP, effect="better", preference=None, trial="a")
    later = _comparison(
        changes=SWAP,
        effect="worse",
        preference=None,
        trial="b",
        second="#3",
        level="recipe",
        reasons=["different seed"],
    )
    out = _said("Is speed lines worth keeping?", clean, later)
    assert "better in #2 (same seed)" in out and "worth keeping for now" in out
    both = _said(
        "What have we learned so far?",
        clean,
        _comparison(
            changes=[{"field": "prompt", "after": "fog"}],
            effect="worse",
            preference=None,
            trial="c",
            second="#4",
        ),
    )
    assert "Adding fog: worse in #4." in both and "not a rule" in both


@pytest.mark.parametrize(
    ("message", "want"),
    [
        ("so did it work?", True),
        ("does that prove anything?", True),
        ("Write a prompt for a proof of concept", False),
        ("What did the latest trial teach us? Don't change anything yet.", True),
        ("Where do we stand with #1 and #2?", True),
        ("did that change actually help", True),
        ("How did that go?", True),
        ("Is it better?", True),
        ("Why is #2 worse?", True),
        ("Is it better to use rain or snow?", False),
        ("What does the hat look like?", False),
        ("Which pose should I use for a dancer?", False),
        ("How would fog work here?", False),
        ("What do you know about chiaroscuro?", False),
        ("Which tags should I use?", False),
        ("What made it better?", True),
        ("Which of the two should I keep?", True),
        ("Which one is better, #1 or #2?", True),
        ("Which one is better, #1 or #3?", False),
        ("Is the umbrella worth keeping?", False),
        ("What should I try next?", False),
        ("Make it sunset.", False),
        ("Does the rain read well?", False),
    ],
)
def test_only_a_question_about_the_trial_is_answered_by_the_app(message, want):
    c = _comparison(changes=SWAP, effect="better", preference=None)
    assert bool(_said(message, c)) is want
    # Not of a newer image, not compared yet.
    if message == "so did it work?":
        assert not _said(message, c, conversation="Now:\nViewing #3.")


def test_outputs_of_one_batch_are_one_try():
    kw = dict(changes=SWAP, preference=None, level="recipe", reasons=["different seed"])
    two = [_comparison(effect="better", second=x, **kw) for x in ("#2", "#3")]
    out = _said("What have we learned so far?", *two)
    assert "times" not in out and "different seed" in out
    split = [two[0], _comparison(effect="worse", second="#3", **kw)]
    assert "better in part" in _said("What have we learned so far?", *split)
    other = [two[0], {**two[1], "trial": "t2"}]
    assert "2 times" in _said("What have we learned so far?", *other)


@pytest.mark.parametrize(
    ("message", "want"),
    [
        ("Did it work?", True),
        ("What did that teach us? Don't change anything yet.", True),
        ("Which of the two should I keep?", True),
        ("Did it work and can you add fog?", False),
        ("Did it work? Make it sunset.", False),
    ],
)
def test_a_question_alone_needs_no_model(message, want):
    assert results.only_asks(message) is want


async def test_the_apps_answer_stands_beside_an_edit(monkeypatch):
    brief = _tried(preference=None, effect="better")
    sent = _edit_setup(
        monkeypatch,
        {"reply": "It was a great move!", "changes": [{"before": "", "after": "fog"}]},
    )
    v = await _go_back("Did it work? Add fog.", brief)
    assert len(sent) == 1 and "great move" not in v["reply"]
    assert "You said the change made it better." in v["reply"] and v["reply"].endswith(
        "I'd add fog."
    )
    v = await _go_back("Did it work?", brief)
    assert len(sent) == 1 and v["changes"] == []


async def test_a_false_claim_beside_a_question_is_corrected(monkeypatch):
    claim = {"reply": "I've updated the prompt. The rain reads well."}
    sent = _edit_setup(monkeypatch, claim, {"reply": "The rain reads well."})
    v = await _go_back("Does the rain read well?")
    assert v["reply"] == "The rain reads well." and len(sent) == 2
    # Claimed again: the reply leads with what happened.
    _edit_setup(monkeypatch, claim, claim)
    v = await _go_back("Does the rain read well?")
    assert v["reply"] == "Nothing was changed. The rain reads well."


def test_the_capture_keeps_no_pointer_and_no_verdict_on_several():
    got = brief_capture.grounded(
        {
            "keep": [
                {"text": "baseline", "said": "Go back to the baseline"},
                {"text": "original pose", "said": "keep the original pose"},
            ],
            "verdict": {
                "image": "#N",
                "verdict": "off",
                "said": "Both of those went worse",
            },
        },
        "Both of those went worse. Go back to the baseline, keep the original pose.",
    )
    assert [n["text"] for n in got["keep"]] == ["original pose"]
    assert "verdict" not in got
    # One image, unnamed: the image being viewed, however many things in it.
    for said in (
        "this one feels off",
        "those hands look wrong",
        "they look too posed",
        "both eyes are off",
    ):
        got = brief_capture.grounded(
            {"verdict": {"verdict": "off", "said": said}}, said
        )
        assert got["verdict"] == {"verdict": "off", "said": said}


def test_an_unchanged_trial_points_to_a_cleaner_one():
    def block(**kw):
        return brief_text.render_comparisons(
            brief_mod.Brief(comparisons=[_comparison(effect="unchanged", **kw)])
        )

    assert "only a stronger form of the same change" in block()
    assert "stronger form" not in block(level="recipe", reasons=["different seed"])


@pytest.mark.parametrize(
    "reply",
    [
        "Should I add rim lighting?",
        "Should I also swap the umbrella for a lantern?",
        "What if I added rim lighting?",
        "How about we add rim lighting?",
        "Shall we remove the fog?",
        "If I replaced the umbrella, the rain would read better.",
        "I'll add rim lighting, if you like?",
        "Would it help if we swapped the light?",
    ],
)
async def test_a_question_or_offer_is_no_claim(monkeypatch, reply):
    sent = _edit_setup(monkeypatch, {"reply": reply})
    v = await _go_back("Does the rain read well?")
    assert v["reply"] == reply and len(sent) == 1


@pytest.mark.parametrize(
    "reply",
    [
        "I've added rim lighting.",
        "I have just added rim lighting, does that work?",
        "As you asked, I added rim lighting.",
        "I replaced the umbrella. Should I add fog?",
        "We're back to the baseline.",
    ],
)
async def test_a_false_claim_is_still_caught(monkeypatch, reply):
    sent = _edit_setup(monkeypatch, {"reply": reply}, {"reply": reply})
    v = await _go_back("Does the rain read well?")
    assert len(sent) == 2 and v["reply"].startswith("Nothing was changed.")
    # Its question is its own.
    assert ("Should I add fog?" in v["reply"]) == ("Should I add fog?" in reply)


async def test_retrying_a_clear_leaves_a_newer_outcome_on_the_same_pair(
    client, scene, history
):
    await history(True)
    await _record(client, scene)
    await _judge(client, scene, "event-0001", branch=0)
    await _judge(client, scene, "event-0002", branch=0, effect="worse")
    pair = {"thread": KEY, "first": "OUT:base.png", "second": "OUT:t1.png", "branch": 0}
    for count in (1, 0):
        response = await client.request(
            "DELETE", "/llm/trials/outcomes", params=pair, json=["event-0001"]
        )
        assert response.json() == {"outcomes": count}
    listed = (await client.get("/llm/trials", params={"thread": KEY})).json()
    assert [e["outcome"]["id"] for e in listed["trials"][0]["outcomes"]] == [
        "event-0002"
    ]
    assert listed["observations"][0]["hurt"] == 1


async def test_verdicts_recheck_each_unnumbered_image_and_filter_their_words(
    seed, monkeypatch
):
    from moire.services.llm import trial_store

    seed("L1:hidden.png", quarantined=True)
    seed("L1:shown.png")
    monkeypatch.setattr(
        trial_store.sensitivity_filter,
        "text_allowed",
        lambda text: text != "hidden words",
    )
    brief = brief_mod.Brief(
        verdicts=[
            {
                "image": "an earlier image",
                "image_id": "L1:hidden.png",
                "verdict": "works",
                "note": "private reason",
            },
            {
                "image": "an earlier image",
                "image_id": "L1:shown.png",
                "verdict": "off",
                "note": "hidden words",
                "said": "hidden words",
            },
        ]
    )
    got = await trial_store.checked(brief)
    assert len(got.verdicts) == 1
    assert got.verdicts[0].image_id is None
    assert "an earlier image is off (reason not given)" in brief_text.render(got)
    assert "hidden words" not in brief_text.render(got)


@pytest.mark.parametrize(
    "text, direct",
    [
        ("Add fog.", True),
        ("Did it work? Also add rain.", True),
        ("Go back, please. Then please add fog.", True),
        ("Should I add rain?", False),
        ("What does it add to the picture?", False),
    ],
)
def test_a_request_after_a_question_is_a_request(text: str, direct: bool):
    assert replies.direct_edit(text) is direct


def test_a_lora_written_in_the_prompt_is_compared_where_the_workflow_reads_it():
    def snap(prompt, gen):
        return recipe_diff.from_batch(
            _inputs(prompt), gen, seed=1, index=0, images=1, generator_id="g"
        )

    reads = {**GEN, "kind": "custom", "slots": {"lora_text": True}}
    one, other = "rain, <lora:ink:0.8>", "rain, <lora:ink:0.3>"
    (change,) = recipe_diff.diff(snap(one, reads), snap(other, reads))
    assert (change["field"], change["before"], change["after"]) == (
        "lora",
        "ink:0.8",
        "ink:0.3",
    )
    # Not read by this one, or its workflow is gone: no claim.
    assert recipe_diff.diff(snap(one, GEN), snap(other, GEN)) == []
    assert recipe_diff.diff(snap(one, reads), snap(other, None)) == []
