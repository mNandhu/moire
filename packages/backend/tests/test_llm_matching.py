"""An experiment towards reference images: what it is started with, what each
step changes and how an image is held against the references. The real engine
and the chat's own edit, a fake ComfyUI, and a model that answers from a
script."""

from __future__ import annotations

import base64
import io

import pytest
import sqlalchemy as sa
from PIL import Image

from moire.database import schema as t
from moire.database.db import sync_tx
from moire.services.generate.inputs import replay_body
from moire.services.generate.runs import permit, store
from moire.services.library import storage_fs
from moire.services.llm import client as llm, experiment, matching, memory, pictures
from tests.runs_kit import BODY, CKPT, batches
from tests.test_llm_experiment import Model, ai, made, swap, think  # noqa: F401

THREAD = "thread-key-0001"
OTHER = "sdxl/pony_v6.safetensors"
GOAL = "Recreate this character. Get the face right."


def picture(color: str = "gold") -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (40, 60), color).save(buf, "PNG")
    return pictures.prepare(buf.getvalue())


def sent(data: bytes) -> dict:
    return {"picture": base64.b64encode(data).decode()}


TRAITS = ["blonde hair", "a lantern in hand", "round face", "slender"]


def marks(*match: str) -> list[dict]:
    return [{"match": m, "shows": f"{x} {i}"} for i, (m, x) in enumerate(
        zip(match, ("hair", "hands", "face", "build"))
    )]  # fmt: skip


#: An image that has 5 of 8 points; one more and one less.
SO, MORE, LESS = (
    marks("yes", "no", "yes", "partly"),
    marks("yes", "partly", "yes", "partly"),
    marks("yes", "no", "no", "partly"),
)


class Matcher(Model):
    """The same script, held against a reference."""

    def __init__(self) -> None:
        super().__init__()
        self.traits: list = TRAITS
        #: What each image shows, the baseline's first; the last one stays.
        self.checks: list = [SO]
        #: What still differs beside the traits, and which of two images looks
        #: more like it ("new", "old", or a word that doesn't hold in both
        #: orders), or a list with a word for each pair.
        self.differs: list = []
        #: The whole prompts it writes; by default nothing usable.
        self.drafts: list = [{}]
        self.look = "same"

    async def chat_json(self, cfg, messages, *, name="reply", **kw):
        if name == "reference_traits":
            await self._said(name, messages)
            return {"traits": self.traits}
        if name == "check_traits":
            await self._said(name, messages)
            rows = self._take(self.checks)
            return {"traits": [{"n": i, **x} for i, x in enumerate(rows, 1)]}
        if name == "reference_differences":
            await self._said(name, messages)
            return {"differences": self.differs}
        if name == "draft_from_reference":
            await self._said(name, messages)
            return self._take(self.drafts)
        if name == "compare_to_reference":
            await self._said(name, messages)
            self._pairs += 1
            old_first = self._pairs % 2 == 1
            if old_first:
                self.word = (
                    self._take(self.look) if isinstance(self.look, list) else self.look
                )
            new = "second" if old_first else "first"
            old = "first" if old_first else "second"
            return {"closer": {"new": new, "old": old}.get(self.word, self.word)}
        return await super().chat_json(cfg, messages, name=name, **kw)

    async def _said(self, name, messages) -> None:
        parts = messages[-1]["content"]
        self.asked.append((name, "\n".join(p.get("text", "") for p in parts)))
        await llm._check_send()
        self.images.append(sum(p["type"] == "image" for p in parts))


@pytest.fixture
def eye(ai, monkeypatch):  # noqa: F811
    m = Matcher()
    monkeypatch.setattr(llm, "chat_json", m.chat_json)
    monkeypatch.setattr(llm, "sees", lambda cfg: m.sees)

    async def probe(cfg, **_):
        return {"model": cfg.model, "provider": cfg.provider, "vision": m.sees}

    async def none(images):
        return None

    monkeypatch.setattr(llm, "probe", probe)
    monkeypatch.setattr(matching, "read", none)
    return m


async def begin(kit, expect: int = 200, **kw) -> dict:
    run = await kit.start(
        expect=expect,
        **{
            "kind": "experiment", "thread": THREAD, "plan": {}, "goal": GOAL,
            "mode": "auto", "allowed": ["prompt", "weights"],
            "references": [sent(picture())], **kw,
        },
    )  # fmt: skip
    if expect == 200:
        await kit.make()
    return run


async def step(kit) -> dict:
    """The next step queued, made and in the library."""
    run = await think(kit)
    assert run["state"] == "running", (run["reason"], run["detail"])
    return await made(kit)


def did(run: dict) -> list[str]:
    return [s["data"].get("lever") for s in run["steps"][1:]]


async def test_a_step_changes_a_few_tags_for_what_differs(kit, eye):
    eye.edits = [
        {"changes": [swap(after="lantern"), swap("fog", "mist"), swap("solo")]}
    ]
    eye.checks = [SO, LESS]
    eye.look = "new"
    run = await begin(kit, references=[sent(picture()), sent(picture("red"))])
    assert [set(r) for r in run["references"]] == [{"picture"}, {"picture"}]
    run = await step(kit)
    assert sorted(c["text"] for c in run["steps"][1]["change"]) == [
        "Prompt +lantern", "Prompt -solo", "Prompt fog → mist"
    ]  # fmt: skip
    # The model saw both references, then both with the image, and the edit
    # was asked for in words.
    assert eye.images[:2] == [2, 3]
    assert run["traits"] == TRAITS and run["steps"][0]["checks"] == SO
    asked = next(x for n, x in eye.asked if n == "edit_prompt")
    assert 'the reference has "a lantern in hand", the image has "hands 1"' in asked
    assert "Return up to 6 changes" in asked and "exactly one change" not in asked
    run = await think(kit)
    # The list is made once, and each image is checked once.
    assert eye.count("reference_traits") == 1 and eye.count("check_traits") == 2
    assert run["best"] == 1
    assert run["steps"][1]["reading"]["remark"] == "hands 1; face 2; build 3"


async def test_the_whole_prompt_is_written_first(kit, eye):
    eye.drafts = [{
        "face": ["1girl", "Lantern", "nosuchtagatall"], "clothes": ["umbrella"],
        "scene": ["fog"], "shading": "flat_color", "medium": "anime style",
        "details": ["thin brass ring on one ear"], "avoid": ["blurry", "umbrella"],
    }, {"face": ["1girl", "rain"]}]  # fmt: skip
    eye.edits = [{"changes": [swap(after="snow")]}]
    eye.look = ["new", "old", "same"]
    await begin(
        kit, allowed=["prompt", "checkpoint"], plan={"checkpoints": [OTHER]},
        body={**BODY, "base": "masterpiece, safe, 1girl, solo, night, fog"},
        locks=["tag:night"],
    )  # fmt: skip
    run = await step(kit)
    first = run["steps"][1]
    assert first["data"]["label"] == "Prompt from the reference"
    # Quality, the rating and what is locked stay; an unknown tag isn't used,
    # words for a detail are.
    text = (await batches())[-1]["inputs"]["positive_text"]
    assert text == (
        "masterpiece, safe, 1girl, night, fog, flat color, "
        "lantern, thin brass ring on one ear, umbrella"
    )
    against = (await batches())[-1]["inputs"]["negative_text"]
    assert "blurry" in against and "umbrella" not in against
    asked = next(x for n, x in eye.asked if n == "draft_from_reference")
    assert '- "a lantern in hand"' in asked and GOAL in asked
    # A second follows, then the other checkpoint is judged on the better.
    await step(kit)
    run = await step(kit)
    assert did(run) == ["draft", "draft", "checkpoint"]
    assert run["steps"][3]["parent"] == 1
    run = await step(kit)
    assert did(run)[3] == "prompt" and eye.count("draft_from_reference") == 2


async def test_a_locked_prompt_is_never_written_anew(kit, eye):
    eye.drafts = [{"face": ["1girl", "lantern"]}]
    await begin(kit, allowed=["prompt", "seed"], locks=["Prompt"])
    assert did(await step(kit)) == ["seed"]
    assert eye.count("draft_from_reference") == 0


async def test_the_checkpoints_first_then_the_prompt_where_it_does_best(kit, eye):
    eye.edits = [{"changes": [swap(after="lantern")]}]
    eye.look = "new"
    await begin(
        kit, allowed=["prompt", "checkpoint"], plan={"checkpoints": [CKPT, OTHER]}
    )
    run = await step(kit)
    # The one it runs on already isn't made again.
    assert did(run) == ["checkpoint"]
    assert (await batches())[-1]["inputs"]["checkpoint"] == OTHER
    run = await step(kit)
    assert did(run) == ["checkpoint", "prompt"] and run["steps"][2]["parent"] == 1
    assert (await batches())[-1]["inputs"]["checkpoint"] == OTHER


async def test_when_tags_stop_helping_the_rest_is_tried_and_then_it_pauses(kit, eye):
    eye.edits = [
        {"changes": [swap(after=x)]} for x in ("lantern", "mist", "haze", "snow")
    ]
    eye.drafts = [
        {"face": ["1girl", "umbrella"]},
        {"face": ["1girl", "crowd"]},
        {"face": ["1girl", "dusk"]},
    ]
    await begin(kit, allowed=["prompt", "settings", "seed"], max_images=30)
    for _ in range(10):
        run = await step(kit)
    assert did(run) == ["draft", "draft", *experiment.LEVERS]
    seeds = [b["inputs"]["seed"]["value"] for b in await batches()]
    assert len({seeds[6], seeds[10], 100}) == 3 and seeds.count(100) == 9
    assert run["steps"][5]["data"]["value"] != run["steps"][9]["data"]["value"]
    run = await think(kit)
    assert (run["state"], run["reason"]) == ("paused", "stalled")
    assert run["best"] == 0
    # Going on is another round.
    await kit.do("resume")
    assert (await think(kit))["state"] == "running"


async def test_a_seed_that_came_closer_is_kept(kit, eye, monkeypatch):
    async def leaning(references, old, new):
        return 1

    monkeypatch.setattr(matching, "leaning", leaning)
    eye.checks = [[], MORE]
    eye.edits = [{"changes": [swap(after="rain")]}]
    await begin(kit, allowed=["prompt", "seed"])
    run = await step(kit)
    # Nothing is known that a tag could mend: its turn goes to the seed.
    assert did(run) == ["seed"]
    run = await step(kit)
    assert did(run) == ["seed", "prompt"]
    base, new, after = [b["inputs"]["seed"]["value"] for b in await batches()]
    assert base != new == after


async def test_as_many_traits_is_the_taggers_to_say_never_the_users(
    kit, eye, monkeypatch
):
    eye.edits = [{"changes": [swap(after=x)]} for x in ("lantern", "mist", "haze")]
    ways = [1, 0]

    async def leaning(references, old, new):
        return ways.pop(0)

    monkeypatch.setattr(matching, "leaning", leaning)
    await begin(kit)
    await step(kit)
    run = await step(kit)
    assert run["steps"][1]["reading"]["verdict"] == "closer" and run["best"] == 1
    run = await think(kit)
    assert run["steps"][2]["reading"]["verdict"] == "same"
    assert run["state"] == "running"


async def test_supervised_holds_a_step_and_a_skipped_seed_stops_nothing(kit, eye):
    eye.checks = [[]]
    await begin(kit, mode="supervised", allowed=["prompt", "seed"])
    for n in (1, 2):
        run = await think(kit)
        assert (run["state"], run["reason"]) == ("waiting", "approve"), run["detail"]
        assert run["steps"][n]["data"]["label"] == "New seed"
        await kit.do(f"steps/{n}/skip")


async def test_the_likeness_is_worked_on_once_the_traits_are_there(kit, eye):
    eye.edits = [{"changes": [swap(after=x)]} for x in ("lantern", "mist", "haze")]
    eye.checks = [marks(*["yes"] * 4)]
    eye.differs = [{"reference": "ash blonde", "attempt": "golden blonde"}]
    eye.look = "new"
    await begin(kit)
    await step(kit)
    asked = next(x for n, x in eye.asked if n == "edit_prompt")
    assert 'the reference has "ash blonde", the image has "golden blonde"' in asked
    assert "What still differs" not in asked
    # The whole look decides, asked in both orders.
    run = await step(kit)
    assert run["best"] == 1 and eye.count("compare_to_reference") == 2
    eye.look = "first"
    run = await think(kit)
    assert run["best"] == 1 and run["steps"][2]["reading"]["verdict"] == "same"
    assert run["state"] == "running"


async def test_the_user_puts_right_what_makes_a_match(kit, eye):
    eye.edits = [{"changes": [swap(after=x)]} for x in ("lantern", "mist", "haze")]
    eye.look = "new"
    eye.checks = [SO, MORE, marks("yes", "no"), marks("yes", "yes"), SO[:2]]
    await begin(kit, mode="supervised", allowed=["prompt"])
    assert "yet" in (await kit.do("traits", expect=400, traits=["red hair"]))["detail"]
    await think(kit)
    await kit.do("steps/1/approve")
    await kit.make()
    run = await think(kit)
    assert (run["best"], run["reason"]) == (1, "approve")
    # Every image is looked at again on the new list; what was held goes,
    # the best stays.
    run = await kit.do("traits", traits=[" blonde  hair", "a circlet", "a circlet"])
    assert run["traits"] == ["blonde hair", "a circlet"] and run["held"] is None
    assert all(s["checks"] == [] for s in run["steps"])
    run = await think(kit)
    assert [len(s["checks"]) for s in run["steps"][:2]] == [2, 2]
    asked = next(x for n, x in reversed(eye.asked) if n == "check_traits")
    assert "2. a circlet" in asked and "lantern" not in asked
    assert run["reason"] == "approve" and eye.count("reference_traits") == 1
    await kit.do("traits", expect=400, traits=[" "])


async def test_images_not_shared_any_more_pause_it(kit, eye):
    await begin(kit)
    await memory.put_settings({"pixels_local": False})
    run = await think(kit)
    assert (run["state"], run["reason"]) == ("paused", "provider")
    assert "sent" in run["detail"] and eye.images == []


async def test_sharing_turned_off_as_a_look_is_sent_stops_it(kit, eye, monkeypatch):
    # The reference is the user's own: no library image to ask about.
    await begin(kit)
    send, seen = llm._check_send, []

    async def late():
        if not seen:
            seen.append(1)
            await memory.put_settings({"pixels_local": False})
        await send()

    monkeypatch.setattr(llm, "_check_send", late)
    run = await think(kit)
    assert (run["state"], run["reason"]) == ("paused", "provider")
    assert seen and eye.images == []


async def test_the_new_image_is_asked_about_too_before_it_is_compared(
    kit, eye, monkeypatch
):
    eye.edits = [{"changes": [swap(after="lantern")]}]
    await begin(kit, allowed=["prompt"])
    guarded, guard = [], experiment._guard
    monkeypatch.setattr(
        experiment, "_guard", lambda cfg, ids: guarded.append(ids) or guard(cfg, ids)
    )
    await step(kit)
    run = await think(kit)
    images = {s["image_id"] for s in run["steps"][:2]}
    assert None not in images and any(images <= set(ids) for ids in guarded)


@pytest.mark.parametrize("word", [[], {}, None, 3, "neither"])
async def test_a_comparison_that_makes_no_sense_is_a_tie(eye, word):
    eye.look = "same"
    eye.word = word

    async def chat(*_a, **_kw):
        return {"closer": word}

    llm.chat_json = chat  # the fixture's own patch puts it back
    assert await matching.alike(None, GOAL, [b""], b"", b"") == 0


async def test_a_reference_not_shown_any_more_is_marked(kit, eye, seed):
    seed("L1:ref.png")
    run = await begin(kit, references=[{"library": "L1:ref.png"}, sent(picture())])
    assert "gone" not in run["references"][0]
    with sync_tx() as conn:
        conn.execute(
            sa.update(t.images)
            .where(t.images.c._id == "L1:ref.png")
            .values(quarantined=True)
        )
    now = (await kit.client.get(f"/generate/runs/{run['id']}")).json()["references"]
    assert now[0] == {"library": "L1:ref.png", "gone": True}
    assert "gone" not in now[1]


async def test_a_refused_start_keeps_no_image(kit, eye):
    await begin(kit, 400, allowed=["checkpoint"])
    assert not storage_fs.chat_images(THREAD) and not pictures._held.get(THREAD)


async def test_a_list_changed_elsewhere_is_not_written_over(kit, eye):
    eye.checks = [[], SO]
    await begin(kit, mode="supervised")
    run = await think(kit)
    was = run["traits"]
    await kit.do("traits", traits=["red hair"], was=was)
    no = await kit.do("traits", expect=400, traits=["a hat"], was=was)
    assert "changed meanwhile" in no["detail"]


async def test_what_it_cant_start_with(kit, eye, seed):
    async def why(**kw) -> str:
        return (await begin(kit, 400, **kw))["detail"]

    assert await why(allowed=["checkpoint"]) == "Choose a checkpoint to try"
    assert "ComfyUI doesn't have" in await why(
        allowed=["checkpoint"], plan={"checkpoints": ["x.safetensors"]}
    )
    assert "needs a conversation" in await why(thread=None)
    assert "Say what may change" in await why(references=[], allowed=["seed"])
    seed("L1:hid.png", quarantined=True)
    assert "can't be shown" in await why(references=[{"library": "L1:hid.png"}])
    seed("L1:own.png")

    async def private(_conn, _id):
        return {"inputs": {"private": True}}

    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(experiment, "batch_of_image", private)
        assert "private turn" in await why(references=[{"library": "L1:own.png"}])
    eye.sees = False
    assert await why() == "This model can't see images"
    eye.sees = True
    await memory.put_settings({"pixels_local": False})
    assert "aren't shared" in await why()
    assert await batches() == []


async def test_a_reference_stays_while_its_run_does(kit, eye):
    await begin(kit)
    pid = pictures.id_of(picture())
    pictures._held.clear()
    await pictures.sweep()
    assert storage_fs.chat_images(THREAD) == {pid}
    r = await kit.client.get(f"/llm/conversations/{THREAD}/images/{pid}")
    assert r.status_code == 200 and r.content == picture()
    # Gone, the run says so instead of guessing.
    storage_fs.drop_chat_images(THREAD, {pid})
    run = await think(kit)
    assert (run["state"], run["detail"]) == (
        "paused", "An image to match can't be read any more",
    )  # fmt: skip


async def test_a_reference_goes_with_its_conversation(kit, eye):
    await begin(kit)
    assert storage_fs.chat_images(THREAD)
    r = await kit.client.delete(f"/llm/conversations/{THREAD}")
    assert r.status_code == 200
    assert not storage_fs.chat_images(THREAD)


async def test_a_whole_prompt_keeps_what_the_brief_does(kit, eye):
    eye.drafts = [{"face": ["1girl", "lantern"]}]
    body = {**BODY, "base": "1girl, solo, night, blue coat, fog"}
    await begin(kit, allowed=["prompt"], body=body, keep=["the coat"])
    run = await step(kit)
    assert did(run) == ["draft"]
    # "coat" keeps the blue one; the rest is written anew.
    text = (await batches())[-1]["inputs"]["positive_text"]
    assert text == "1girl, blue coat, lantern"


def test_likeness_is_what_two_share():
    want = {"blonde_hair": 1.0, "ahoge": 0.8}
    assert matching.likeness(want, want) == 1
    assert matching.likeness(want, {"blonde_hair": 1.0}) == pytest.approx(1 / 1.8)
    assert matching.likeness(want, {"black_hair": 1.0}) == 0
    assert matching.likeness({}, {}) == 1


async def test_the_tagger_offers_the_look_but_no_body_parts(monkeypatch):
    sections = {"blonde_hair": "hair", "blue_eyes": "eyes", "freckles": "body"}

    class Vocab:
        section = staticmethod(sections.get)

    async def grounding():
        return Vocab()

    async def read(images):
        return [{**dict.fromkeys(sections, 0.9), "tree": 0.9}, {"blue_eyes": 0.8}]

    monkeypatch.setattr(matching.vocab, "grounding", grounding)
    monkeypatch.setattr(matching, "read", read)
    assert await matching.unseen([b""], b"") == ["blonde_hair"]


async def test_only_what_was_allowed_is_queued(kit, eye):
    await begin(kit, allowed=["prompt", "settings"])
    run = await store.get("run-00001")
    base = run.baseline["inputs"]
    ok = run.plan["settings"][0]

    def fits(**kw) -> str | None:
        try:
            permit.check(run, base, {**base, **kw})
        except permit.Refused as e:
            return str(e)
        return None

    good = permit.with_value(replay_body(base), **ok)["sampling"]
    assert fits(sampling=good) is None
    assert "wasn't approved" in fits(sampling={**good, "cfg": 29})
    assert "wasn't approved" in fits(checkpoint=OTHER)
    assert "seed may not" in fits(seed={"mode": "fixed", "value": 7})
    assert "width" in fits(width=512)
    assert "few tags" in fits()


def test_a_trait_only_said_again_is_nothing_to_work_on():
    wanted = ["a thin silver band", "blue eyes", "long hair"]
    checks = [
        {"match": "no", "shows": "thin silver band"},
        {"match": "no", "shows": ""},
        {"match": "partly", "shows": "short hair"},
    ]
    assert matching.misses(wanted, checks) == [
        ("blue eyes", "something else"), ("long hair", "short hair"),
    ]  # fmt: skip
