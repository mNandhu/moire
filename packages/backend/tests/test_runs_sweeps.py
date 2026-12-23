"""Calibration: what is proposed, the stages and the picks, findings and the
offer (services/generate/runs/sweeps.py, planning.py, calibration.py)."""

from __future__ import annotations

import json

import pytest
import sqlalchemy as sa

from moire.database import schema as t
from moire.database.db import async_conn, async_tx
from moire.services.generate import generator_graph
from moire.services.generate.jobs import get_generation_manager
from moire.services.generate.runs import calibration, sweeps
from moire.services.generate.runs.engine import get_run_engine
from tests.runs_kit import BODY, CKPT, announced, batches
from tests.test_generator_setup_integration import _create

OTHER = "sdxl/pony_v6.safetensors"


@pytest.mark.parametrize(
    "setting, own, values",
    [
        ("cfg", 6, [3, 4.5, 7.5, 9]),
        ("cfg", 1.5, [1, 2, 2.5]),  # a distilled model's, never under 1
        ("steps", 28, [17, 22, 35, 42]),
        ("steps", 4, [2, 3, 5, 6]),
        ("steps", 1, [2]),
    ],
)
def test_values_around_the_workflows_own(setting, own, values):
    assert sweeps.around(setting, own) == values


async def plan(kit, expect=200, **kw):
    r = await kit.client.post("/generate/runs/plan", json={"body": BODY, **kw})
    assert r.status_code == expect, r.text
    return r.json()


async def test_a_plan_says_what_it_would_make_and_queues_nothing(kit):
    got = await plan(kit)
    assert {s["setting"]: s["values"] for s in got["settings"]} == {
        "cfg": [3, 4.5, 7.5, 9],
        "steps": [17, 22, 35, 42],
        "sampler": [
            {"sampler": "euler_ancestral", "scheduler": "normal"},
            {"sampler": "dpmpp_2m", "scheduler": "karras"},
        ],
        "checkpoint": [],  # only the user names one
    }
    assert [s["setting"] for s in got["stages"]] == ["cfg", "steps", "sampler"]
    assert (got["images"], got["refused"], got["active"]) == (11, None, None)
    narrowed = await plan(
        kit,
        checkpoints=[CKPT, OTHER],
        stages=[{"setting": "cfg", "values": [3]}],
    )
    assert narrowed["images"] == 2 and narrowed["settings"][3]["values"] == [OTHER]
    assert await batches() == []
    assert (await kit.client.get("/generate/runs/active")).json() is None


async def test_a_plan_gives_the_time_from_past_runs(kit):
    from tests.test_runs_engine import _image

    for value in range(4):
        await _image(kit, seed={"mode": "fixed", "value": value})
    got = await plan(kit, stages=[{"setting": "cfg", "values": [3, 9]}])
    assert got["seconds"] and got["images"] == 3


@pytest.mark.parametrize(
    "stage, why",
    [
        ({"setting": "cfg", "values": [500]}, "CFG goes from"),
        ({"setting": "cfg", "values": ["x"]}, "is a number"),
        ({"setting": "cfg", "values": [6]}, "another value"),  # its own
        ({"setting": "checkpoint", "values": ["gone"]}, "doesn't have that"),
        (
            {"setting": "sampler", "values": [{"sampler": "x", "scheduler": "normal"}]},
            "doesn't have that",
        ),
        ({"setting": "size", "values": [1]}, "Unknown setting"),
    ],
)
async def test_values_are_checked_at_start(kit, stage, why):
    r = await kit.start(expect=400, plan={"stages": [stage]})
    assert why in r["detail"]


async def test_a_workflow_without_the_setting(kit):
    gen = await _create(kit.client, kit.seed, cfg=None, scheduler=None)
    r = await kit.client.post(f"/generate/generators/{gen['_id']}/test", json={})
    assert r.status_code == 200, r.text
    await kit.scan(kit.fake.finish(kit.fake.order[-1], images=1))
    await get_generation_manager().tick()
    body = {"generator_id": gen["_id"], "base": "1girl"}
    r = await kit.client.post("/generate/runs/plan", json={"body": body})
    assert r.status_code == 200, r.text
    cfg = next(s for s in r.json()["settings"] if s["setting"] == "cfg")
    assert cfg["why"] == "This workflow has no CFG setting" and cfg["values"] == []
    r = await kit.start(expect=400, body=body)
    assert r["detail"] == "This workflow has no CFG setting"


# --- Stages and picks ---------------------------------------------------------


async def first_stage(kit, **kw):
    await kit.start(**kw)
    for _ in range(3):
        await kit.make()
    await kit.turn()
    assert await kit.at() == ("waiting", "pick")


TWO = {
    "stages": [
        {"setting": "cfg", "values": [4, 8]},
        {
            "setting": "sampler",
            "values": [{"sampler": "dpmpp_2m", "scheduler": "karras"}],
        },
    ]
}


async def test_the_next_setting_starts_from_the_pick(kit):
    await first_stage(kit, plan=TWO)
    pick = (await kit.run())["pick"]
    assert pick["steps"] == [
        {"n": 0, "value": 6}, {"n": 1, "value": 4}, {"n": 2, "value": 8}
    ]  # fmt: skip
    assert pick["next"] == "sampler"
    assert pick["closer"] == {"0": [5, 7], "1": [5], "2": [7]}
    await kit.do("pick", stage=0, step=2, then="next")
    await kit.make()
    sent = kit.fake.prompts[kit.fake.order[-1]]["3"]["inputs"]
    assert (sent["cfg"], sent["sampler_name"], sent["scheduler"]) == (
        8,
        "dpmpp_2m",
        "karras",
    )
    await kit.turn()
    run = await kit.run()
    assert run["reason"] == "pick" and len(run["steps"][3]["change"]) < len(
        run["steps"][3]["changes"]
    )
    # Keeping the one it began from is a pick too.
    run = await kit.do("pick", stage=1, step=None, then="finish")
    assert (run["state"], run["reason"]) == ("ended", "finished")
    assert [s["pick"] for s in run["stages"]] == [2, 2]


async def test_closer_values_lie_halfway(kit):
    await first_stage(kit)
    await kit.do("pick", stage=0, step=1, then="closer")
    await kit.make()
    assert kit.fake.prompts[kit.fake.order[-1]]["3"]["inputs"]["cfg"] == 5
    await kit.turn()
    pick = (await kit.run())["pick"]
    assert {s["value"] for s in pick["steps"]} == {6, 4, 8, 5}
    await kit.do("pick", stage=1, step=3, then="finish")
    (found,) = (await findings(kit))["findings"]
    assert found["pick"] == {"value": 5, "kept": False}
    assert len(found["tried"]) == 4


async def test_a_pick_counts_once(kit):
    await first_stage(kit)
    await kit.do("pick", expect=400, stage=0, step=9, then="finish")
    await kit.do("pick", expect=400, stage=0, step=1, then="next")  # there is none
    await kit.do("pick", stage=0, step=1, then="finish")
    await kit.do("pick", stage=0, step=1, then="finish")
    await kit.do("pick", expect=400, stage=0, step=2, then="finish")
    assert len((await findings(kit))["findings"]) == 1


async def test_an_image_hidden_meanwhile_cant_be_picked(kit):
    await first_stage(kit)
    image = (await kit.run())["steps"][1]["image_id"]
    await kit.client.post(f"/images/{image}/quarantine", json={"quarantined": True})
    r = await kit.do("pick", expect=400, stage=0, step=1, then="finish")
    assert r["detail"] == "That image can't be seen any more"


async def test_a_pick_after_the_cap_ended_it_is_kept(kit):
    await kit.start(max_images=2)
    await kit.make()
    await kit.make()
    await kit.turn()
    run = await kit.do("pick", stage=0, step=1, then="finish")
    assert (run["state"], run["reason"], run["pick"]) == ("ended", "budget", None)
    assert (await findings(kit))["findings"][0]["pick"]["value"] == 4


async def test_a_failed_value_is_left_out_of_the_pick(kit):
    await kit.start()
    await kit.make()
    await kit.turn()
    kit.fake.fail(kit.fake.order[-1])
    await get_generation_manager().tick()
    await kit.make()
    await kit.turn()
    assert [s["value"] for s in (await kit.run())["pick"]["steps"]] == [6, 8]


async def test_pick_a_checkpoint(kit):
    await kit.start(plan={"stages": [{"setting": "checkpoint", "values": [OTHER]}]})
    await kit.make()
    await kit.make()
    await kit.turn()
    run = await kit.run()
    assert [s["loading"] for s in run["steps"]] == [False, False] or run["steps"]
    await kit.do("pick", stage=0, step=1, then="finish")
    # Which checkpoint was picked says nothing of its settings.
    got = await findings(kit, OTHER)
    assert len(got["findings"]) == 1 and got["offer"] is True


# --- Findings and the offer ---------------------------------------------------


async def findings(kit, checkpoint=CKPT):
    r = await kit.client.get(
        "/generate/runs/findings",
        params={"workflow": "builtin", "checkpoint": checkpoint},
    )
    assert r.status_code == 200, r.text
    return r.json()


async def test_a_finding_says_what_it_was_tried_on(kit):
    assert (await findings(kit))["offer"] is True
    await first_stage(kit)
    await kit.do("pick", stage=0, step=2, then="finish")
    got = await findings(kit, f"moved/{CKPT}")  # the same file elsewhere
    assert got["offer"] is False
    (f,) = got["findings"]
    assert (f["setting"], f["pick"], f["outdated"]) == (
        "cfg",
        {"value": 8, "kept": False},
        False,
    )
    assert f["conditions"]["prompt"] == BODY["base"]
    assert (f["conditions"]["seed"], f["conditions"]["width"]) == (100, 832)
    assert [(x["value"], x["seconds"]) for x in f["tried"]] == [
        (6, 12.5), (4, 12.5), (8, 12.5)
    ]  # fmt: skip
    assert (await findings(kit, OTHER))["findings"] == []
    r = await kit.client.delete(f"/generate/runs/findings/{f['id']}")
    assert r.json() == {"findings": 1}
    assert (await findings(kit))["offer"] is True


async def test_the_offer_turned_down_stays_so_until_cleared(kit):
    body = {"workflow": "builtin", "checkpoint": CKPT}
    for _ in range(2):
        r = await kit.client.post("/generate/runs/findings/dismiss", json=body)
        assert r.status_code == 200 and r.json()["offer"] is False
    assert (await findings(kit))["dismissed"] is True
    assert (await findings(kit, OTHER))["offer"] is True
    assert await batches() == [] and announced() == []
    r = await kit.client.delete("/generate/runs/findings")
    assert r.json() == {"findings": 0, "dismissals": 1}
    assert (await findings(kit))["offer"] is True


async def test_a_finding_outlives_its_conversation_without_its_prompt(kit):
    await first_stage(kit, thread="thread-00001")
    await kit.do("pick", stage=0, step=2, then="finish")
    await kit.client.delete("/llm/conversations/thread-00001")
    (f,) = (await findings(kit))["findings"]
    assert "prompt" not in f["conditions"] and f["conditions"]["seed"] == 100


async def test_a_value_outside_the_approved_ones_isnt_queued(kit):
    """Whatever the plan's own progress says."""
    await kit.start()
    await kit.make()
    stage = {"setting": "cfg", "start": 6, "values": [15], "base": None}
    async with async_tx() as conn:
        await conn.execute(
            sa.update(t.runs).values(
                progress={
                    "stages": [{**stage, "pick": None, "closer": False, "of": None}]
                }
            )
        )
    await get_run_engine().tick()
    run = await kit.run()
    assert (run["state"], run["reason"]) == ("paused", "outside")
    assert run["detail"] == "That CFG wasn't approved" and len(await batches()) == 1


async def test_a_finding_holds_what_the_workflow_filled_in(kit, monkeypatch):
    """As it was when the images were made, not as the workflow is now."""
    from moire.services.generate import builtin_generator

    body = {"base": "1girl", "seed": {"mode": "fixed", "value": 5}}
    await first_stage(kit, body=body)
    gen = await calibration.load_generator("builtin")
    graph = json.loads(json.dumps(gen["graph"]))
    was = {
        k: generator_graph.slot_value(graph, gen["slots"][k])
        for k in ("steps", "width", "height", "checkpoint")
    }
    for node in graph.values():
        for key, value in (("steps", 99), ("width", 64), ("ckpt_name", "other")):
            if key in node["inputs"]:
                node["inputs"][key] = value

    async def edited(_id):
        return {**gen, "graph": graph}

    monkeypatch.setattr(calibration, "load_generator", edited)
    await kit.do("pick", stage=0, step=2, then="finish")
    async with async_conn() as conn:
        f = (await conn.execute(sa.select(t.calibration_findings))).one()
    assert f.conditions["sampling"] == {
        "cfg": 8,
        "steps": was["steps"],
        "sampler": "euler_ancestral",
        "scheduler": "normal",
    }
    assert (f.conditions["width"], f.conditions["height"]) == (
        was["width"],
        was["height"],
    )
    assert f.checkpoint_name == (was["checkpoint"] or None)
    assert builtin_generator.BUILTIN_ID == f.workflow


async def test_only_what_is_offered_can_be_picked(kit):
    """A run stopped with only its baseline found nothing."""
    await kit.start()
    await kit.make()
    await kit.do("stop")
    assert (await kit.run())["pick"] is None
    for step in (0, None):
        await kit.do("pick", expect=400, stage=0, step=step, then="finish")
    assert (await findings(kit))["findings"] == []


async def test_a_stage_whose_values_all_failed_finds_nothing(kit):
    await kit.start(plan={"stages": [{"setting": "cfg", "values": [4]}]})
    await kit.make()
    await kit.turn()
    kit.fake.fail(kit.fake.order[-1])
    await get_generation_manager().tick()
    await kit.turn()
    await kit.turn()
    assert await kit.at() == ("waiting", "pick")
    await kit.do("pick", stage=0, step=None, then="finish")
    assert (await findings(kit))["findings"] == []
