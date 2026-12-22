"""Trials and comparisons (services/llm/trials.py, trial_store.py,
api/llm_trials.py, M3): snapshots, the server's diff, what an outcome can
teach, observations derived on read, opt-in storage keyed by thread, and the
comparisons a chat request carries."""

from __future__ import annotations

from unittest.mock import AsyncMock, Mock

import pytest
import sqlalchemy as sa

from moire.database import db, schema as t
from moire.services.llm import brief as brief_mod, client as llm_client, trials, writer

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
    assert trials.terms("1girl, (fog:1.1), Fog, rain") == ["1girl", "fog:1.1", "rain"]


#: A Generator as load_generator reads it: no slot left to fill.
GEN = {"kind": "builtin", "graph": {}, "slots": {}}


def _snap(prompt: str, **kw) -> dict:
    return trials.from_batch(
        _inputs(prompt, **kw), GEN, seed=7, index=0, images=1, generator_id="builtin"
    )


def test_a_proposal_swap_is_one_change_and_an_extra_edit_is_the_users():
    base, run = _snap("rain, soft_lighting"), _snap("rain, rim_lighting, fog")
    proposed = [{"field": "Prompt", "before": "soft lighting", "after": "rim lighting"}]
    got = trials.diff(base, run, proposed)
    assert [(e["before"], e["after"], e["by"]) for e in got] == [
        ("soft_lighting", "rim_lighting", "proposal"),
        (None, "fog", "user"),
    ]


def test_without_the_proposal_each_term_counts_and_none_is_attributed():
    got = trials.diff(_snap("rain, soft_lighting"), _snap("rain, rim_lighting"))
    assert len(got) == 2 and all("by" not in e for e in got)


def test_a_stale_proposal_never_writes_the_diff():
    # Proposed against an older recipe (umbrella), applied after it moved:
    # the diff is what actually ran, and nothing it changed is explained.
    proposed = [{"field": "Prompt", "before": "umbrella", "after": "lantern"}]
    got = trials.diff(
        _snap("rain, soft_lighting"), _snap("rain, soft_lighting, fog"), proposed
    )
    assert [(e["after"], e["by"]) for e in got] == [("fog", "user")]


def test_weights_and_settings_are_changes_seed_is_not():
    base = _snap("rain, fog")
    run = trials.from_batch(
        _inputs("rain, (fog:1.2)", sampling={"steps": 28, "cfg": 7}),
        GEN,
        seed=99,
        index=None,
        images=1,
        generator_id="builtin",
    )
    got = {
        (e["field"], str(e["before"]), str(e["after"])) for e in trials.diff(base, run)
    }
    assert got == {("prompt", "fog", "fog:1.2"), ("cfg", "5", "7")}


def test_a_metadata_baseline_leaves_unknown_fields_out():
    base = trials.from_metadata({"prompt": "rain, soft_lighting", "model": "modelA"})
    assert {"seed", "steps", "cfg"} <= set(base["missing"])
    got = trials.diff(base, _snap("rain, rim_lighting"))
    assert {e["field"] for e in got} == {"prompt"}


def test_generator_defaults_fill_in_unless_the_workflow_changed_since():
    gen = {
        "graph": {"3": {"inputs": {"steps": 20, "cfg": 6}}},
        "slots": {"steps": ["3", "steps"], "cfg": ["3", "cfg"]},
        "kind": "custom",
        "updated_at": 50.0,
    }
    inputs = _inputs("rain", sampling={})
    fresh = trials.from_batch(
        inputs, gen, seed=1, index=0, images=1, generator_id="g", created_at=100.0
    )
    assert (fresh["steps"], fresh["cfg"]) == (20, 6) and not fresh["missing"]
    stale = trials.from_batch(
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
    r = trials.from_batch(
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
        "diff": trials.diff(
            b,
            r,
            [{"field": "prompt", "before": "soft_lighting", "after": "rim_lighting"}],
        ),
    }


BASE = {"image": "B", "batch": 1, "seed": 7, "index": 0}


def test_a_deleted_workflow_lowers_confidence():
    base = trials.from_batch(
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
    base = trials.from_metadata({"prompt": "rain, soft_lighting"})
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
    resp = await client.delete("/llm/trials", params={"thread": KEY})
    assert resp.json() == {"trials": 1, "outcomes": 1}
    left = (await client.get("/llm/trials")).json()
    assert len(left["trials"]) == 1 and left["trials"][0]["thread_key"] == OTHER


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
        await client.delete("/llm/trials", params={"thread": "../all"})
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


def test_a_character_swap_is_not_term_by_term():
    a = {"tag": "alice", "tags": ["alice_(x)", "red_hair"]}
    b = {"tag": "bea", "tags": ["bea_(y)", "blue_hair"]}
    base = trials.from_batch(
        _inputs("alice_(x), red_hair, rain", characters=[a]),
        GEN,
        seed=7,
        index=0,
        images=1,
        generator_id="builtin",
    )
    run = trials.from_batch(
        _inputs("bea_(y), blue_hair, rain", characters=[b]),
        GEN,
        seed=7,
        index=0,
        images=1,
        generator_id="builtin",
    )
    got = trials.diff(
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
    monkeypatch.setattr(writer, "grounding", AsyncMock(return_value=g))
    monkeypatch.setattr(writer, "checkpoint_note", AsyncMock(return_value=("", None)))
    monkeypatch.setattr(writer, "open_facet", lambda _t: None)
    monkeypatch.setattr(writer, "missing_parts", lambda *_: [])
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
            "text": "go back to the baseline",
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
    out = brief_mod.render_comparisons(brief_mod.Brief(comparisons=many))
    assert len(out) <= brief_mod.MAX_COMPARISON_CHARS
    lines = [x for x in out.splitlines() if x.startswith("- #")]
    assert lines and all(
        "evidence: one change, same seed and output: a lead to check, not a rule" in x
        for x in lines
    )


def test_a_long_line_loses_its_changes_never_its_caveat():
    many = [{"field": "prompt", "after": f"tag_{i}_" + "x" * 60} for i in range(40)]
    out = brief_mod.render_comparisons(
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
    out = brief_mod.render_comparisons(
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
    assert "2 changes at once" in brief_mod.render_comparisons(got)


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
    out = brief_mod.render_comparisons(brief_mod.Brief(comparisons=[_comparison(**kw)]))
    assert want in out
