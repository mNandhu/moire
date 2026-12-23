"""Learning what a checkpoint draws (services/llm/strengths.py) and keeping
the LLM's checks (services/llm/feedback.py)."""

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from moire.services.llm import feedback, strengths as st

VOCAB = {"tag_a", "tag_b", "tag_x", "tag_y", "tag_z", "tag_t"}


def test_ckpt_key_ignores_folder_extension_and_case():
    assert st.ckpt_key("SDXL/Model_V1.safetensors") == "model_v1"
    assert st.ckpt_key("C:\\models\\model_v1.ckpt") == "model_v1"
    assert st.ckpt_key("model_v1") == "model_v1"
    assert st.ckpt_key("model.v1") == "model.v1"
    # As a trial's snapshot names it (model_stem).
    assert st.ckpt_key("dir/model_v1.pth") == "model_v1"
    # Keying a key changes nothing.
    assert (
        st.ckpt_key("foo.ckpt.safetensors")
        == st.ckpt_key(st.ckpt_key("foo.ckpt.safetensors"))
        == "foo"
    )
    assert st.ckpt_key(None) == ""


def test_ckpt_key_reads_as_the_browser_does():
    """modelNames.ts `ckptKey` reads the same cases."""
    path = Path(__file__).parent / "fixtures" / "mirrored" / "checkpoint_keys.json"
    for case in json.loads(path.read_text(encoding="utf-8")):
        assert st.ckpt_key(case["name"]) == case["key"], case


def test_rate_is_shrunk_toward_a_halfway_prior():
    s = st.from_rows(
        [("a.safetensors", "tag_x", 10, 9), ("b.safetensors", "tag_x", 10, 1)],
        [("a.safetensors", 10)],
        [],
        VOCAB,
    )
    # Pooled 10 of 20 (plus two prior trials at the 0.5 base): 0.5; the
    # prior halfway to a coin flip is 0.5 too.
    assert s.pooled("tag_x") == pytest.approx(0.5)
    r = s.rate("A.safetensors", "tag_x")
    assert r["rate"] == pytest.approx((9 + st.PRIOR * 0.5) / (10 + st.PRIOR), abs=1e-3)
    assert r["others"] == pytest.approx(0.1)
    assert r["drawn"] is None
    assert s.rate("a", "tag_untried") is None
    assert s.images == {"a": 10}


def test_tags_outside_the_tagger_vocab_are_not_counted():
    s = st.from_rows([("a", "not_taggable", 30, 0)], [], [], VOCAB)
    assert s.by_ckpt == {}


def _two_checkpoints(verdicts=()):
    rows = [
        # Drawn elsewhere, rarely here: the checkpoint's doing.
        ("a", "tag_y", 20, 2),
        ("b", "tag_y", 20, 18),
        # Rare everywhere: the tagger may just not see it.
        ("a", "tag_z", 20, 2),
        ("b", "tag_z", 20, 2),
        # Drawn on every image everywhere: says nothing.
        ("a", "tag_t", 100, 100),
        ("b", "tag_t", 100, 100),
        ("a", "tag_a", 20, 19),
        ("b", "tag_a", 5, 1),
    ]
    return st.from_rows(rows, [("a", 120), ("b", 120)], verdicts, VOCAB)


def _tags(rows):
    return [r["tag"] for r in rows]


def test_profile_blames_the_checkpoint_only_with_evidence():
    prof = _two_checkpoints().profile("a")
    assert _tags(prof["dropped"]) == ["tag_y"]
    assert _tags(prof["reliable"]) == ["tag_a"]  # tag_t is trivial
    assert prof["images"] == 120


def test_llm_checks_settle_a_tag_the_tagger_rarely_sees():
    absent = [("a", {"missed": [{"tag": "tag_z", "verdict": "absent"}]})] * 3
    prof = _two_checkpoints(absent).profile("a")
    assert "tag_z" in _tags(prof["dropped"])
    there = [("a", {"missed": [{"tag": "tag_z", "verdict": "tagger_missed"}]})] * 3
    s = _two_checkpoints(there)
    assert s.rate("a", "tag_z")["drawn"] == pytest.approx(1.0)
    assert "tag_z" in _tags(s.profile("a")["reliable"])
    # Too few checks: no correction yet.
    few = _two_checkpoints(there[:2])
    assert few.rate("a", "tag_z")["drawn"] is None


def test_framing_verdicts_are_not_counted():
    rows = [("a", "upper_body", 20, 2), ("b", "upper_body", 20, 2)]
    there = [("a", {"missed": [{"tag": "upper_body", "verdict": "tagger_missed"}]})] * 5
    s = st.from_rows(rows, [], there, VOCAB | {"upper_body"})
    assert s.by_ckpt["a"]["upper_body"].checks == 0


def test_partial_counts_half():
    partial = [("a", {"missed": [{"tag": "tag_z", "verdict": "partial"}]})] * 4
    r = _two_checkpoints(partial).rate("a", "tag_z")
    assert r["drawn"] == pytest.approx(r["rate"] + (1 - r["rate"]) * 0.5, abs=1e-3)


def test_profile_text():
    s = _two_checkpoints()
    text = st.profile_text(s.profile("a"), "a")
    assert '"a"' in text and "tag_a" in text and "tag_y (" in text
    assert st.profile_text({"reliable": [], "dropped": [], "images": 0}, "a") == ""


@pytest.mark.asyncio
async def test_build_counts_unweighted_trials_and_saved_checks(seed, monkeypatch):
    monkeypatch.setattr(
        st.tag_categories,
        "load",
        AsyncMock(
            return_value=SimpleNamespace(general=frozenset(VOCAB), names=frozenset())
        ),
    )
    gen = {
        "model": "dir/ck.safetensors",
        "prompt": "tag_a, (tag_b:1.3), tag_x",
        "prompt_terms": ["tag_a", "tag_b", "tag_x"],
        "prompt_weights": {"tag_b": 1.3},
    }
    for i in range(3):
        seen = ("tag_a",) if i else ("tag_a", "tag_x")
        seed(
            f"L1:img{i}.png",
            tags=("prompt:tag_a", "prompt:tag_b", "prompt:tag_x", *seen),
            gen=gen,
        )
    s = await st.build()
    ck = s.by_ckpt["ck"]
    assert (ck["tag_a"].n, ck["tag_a"].seen) == (3, 3)
    assert (ck["tag_x"].n, ck["tag_x"].seen) == (3, 1)
    assert "tag_b" not in ck  # weighted: the user already pushing it
    assert s.images == {"ck": 3}
    # A run's image was made off its usual settings on purpose.
    seed("L1:run.png", tags=("prompt:tag_a", "tag_a"), gen=gen)
    async with st.async_conn() as conn:
        await conn.execute(st.sa.insert(st.t.run_images).values(image_id="L1:run.png"))
        await conn.commit()
    assert (await st.build()).images == {"ck": 3}

    doc = await feedback.find_image("L1:img1.png", feedback._FIELDS)
    result = {
        "image_id": "L1:img1.png",
        "input": feedback.fingerprint(doc),
        "model": "llm",
        "at": 1.0,
        "missed": [{"tag": "tag_x", "verdict": "tagger_missed", "note": ""}],
    }
    await feedback._save(result)
    assert await feedback.cached("L1:img1.png") == result
    await feedback._save({**result, "at": 2.0})
    assert (await feedback.cached("L1:img1.png"))["at"] == 2.0
    assert await feedback.cached("L1:none.png") is None
    # A verdict on a weighted occurrence isn't counted: neither is the trial.
    await feedback._save(
        {
            **result,
            "image_id": "L1:img2.png",
            "missed": [{"tag": "tag_b", "verdict": "tagger_missed"}],
        }
    )
    # img0's tagger sees tag_x now (a re-tag since the check): not a miss.
    await feedback._save({**result, "image_id": "L1:img0.png"})
    s = await st.build()
    assert (s.by_ckpt["ck"]["tag_x"].checks, s.by_ckpt["ck"]["tag_x"].present) == (
        1,
        1.0,
    )
    # The image went while the model looked: nothing kept, no error.
    await feedback._save({**result, "image_id": "L1:gone.png"})
    async with feedback.async_conn() as conn:
        ids = (
            (await conn.execute(feedback.sa.select(feedback.t.llm_feedback.c.image_id)))
            .scalars()
            .all()
        )
    assert sorted(ids) == ["L1:img0.png", "L1:img1.png", "L1:img2.png"]


@pytest.mark.asyncio
async def test_a_check_goes_stale_when_the_image_changes(seed):
    gen = {"model": "ck.safetensors", "prompt": "tag_a"}
    seed("L1:a.png", tags=("prompt:tag_a", "tag_a"), gen=gen)
    doc = await feedback.find_image("L1:a.png", feedback._FIELDS)
    result = {
        "image_id": "L1:a.png",
        "input": feedback.fingerprint(doc),
        "model": "llm",
        "at": 1.0,
        "missed": [],
    }
    await feedback._save(result)
    assert await feedback.cached("L1:a.png") == result
    assert (
        feedback.fingerprint({**doc, "ai": {"general_tags": [["tag_b", 0.9]]}})
        != result["input"]
    )
    assert feedback.fingerprint({**doc, "gen": {"prompt": "tag_b"}}) != result["input"]
    await feedback._save({**result, "input": "old"})
    assert await feedback.cached("L1:a.png") is None


@pytest.mark.asyncio
async def test_target_is_the_pick_the_default_or_the_workflows_own(monkeypatch):
    from moire.services.generate import generators_store

    graph = {
        "1": {
            "class_type": "CheckpointLoaderSimple",
            "inputs": {"ckpt_name": "own.ckpt"},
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

    def workflow(gen):
        monkeypatch.setattr(
            generators_store, "load_generator", AsyncMock(return_value=gen)
        )

    assert await st.resolve(None, None) == (None, False)
    assert await st.target("mine.safetensors", None) == "mine.safetensors"
    workflow({"graph": graph, "slots": {"checkpoint": ["1", "ckpt_name"]}})
    assert await st.resolve("mine.safetensors", "g1") == ("mine.safetensors", False)
    assert await st.resolve(None, "g1") == ("own.ckpt", False)
    # Without a slot the workflow loads its own, whatever the draft picked.
    workflow({"graph": graph, "slots": {}})
    assert await st.resolve("mine.safetensors", "g1") == ("own.ckpt", True)
    workflow(None)
    assert await st.resolve(None, "gone") == (None, False)


async def test_a_check_keeps_what_it_found_drawn_for_search(seed, monkeypatch):
    """ "There after all" verdicts (not partly, not framing) land in
    llm_seen; a new check replaces them; the backfill finds them too."""
    monkeypatch.setattr(
        feedback.attire,
        "facet_of",
        lambda tag: "framing" if tag == "close-up" else "looks",
    )
    seed("L1:a.png", tags=("prompt:hat", "prompt:scarf", "prompt:close-up"))
    result = {
        "image_id": "L1:a.png",
        "input": "x",
        "model": "llm",
        "at": 1.0,
        "missed": [
            {"tag": "hat", "verdict": "tagger_missed"},
            {"tag": "scarf", "verdict": "partial"},
            {"tag": "close-up", "verdict": "tagger_missed"},
        ],
    }

    async def found():
        async with feedback.async_conn() as conn:
            q = feedback.sa.select(feedback.t.llm_seen.c.tag)
            return sorted((await conn.execute(q)).scalars().all())

    await feedback._save(result)
    assert await found() == ["hat"]
    await feedback._save(
        {**result, "missed": [{"tag": "scarf", "verdict": "tagger_missed"}]}
    )
    assert await found() == ["scarf"]
    async with feedback.async_tx() as conn:
        await conn.execute(feedback.sa.delete(feedback.t.llm_seen))
    await asyncio.to_thread(feedback.fill_seen)
    assert await found() == ["scarf"]
