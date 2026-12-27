"""The planner of experiments (docs/dev/llm-memory.md, M5): the model has the
idea for one change at a time towards the user's goal, and says what it sees
in the images; everything else is worked out here.

One pass of :meth:`ExperimentPlanner.next`:

1. The newest image, when nobody said yet how it compares, is held against
   the best so far (:mod:`.compare_images`): twice, in both orders, on the goal
   alone. Only an answer that agrees with itself counts, and one that seems
   to have lost something the user keeps doesn't. Otherwise the user is
   asked; so are they after each step when the model can't be shown images.
2. The next change: the chat's own edit (:func:`.editor.edit`) for the goal
   on the best recipe so far, told what was tried. The first change it has
   that was never tried, isn't locked and is allowed is taken, alone. When
   the goal is about how strongly a tag comes out, that tag's weight is the
   app's own step.

What the model says of an image only decides the next step. It is kept on
the step as the model's, never as a memory, an outcome or a verdict; the
user's own word is recorded like any comparison (:meth:`judged`).

With reference images (:mod:`.matching`) a run goes on towards them by
itself: what makes a match is listed once, every image is checked on that
list, the one that looks more like them is the best, and a step changes a few
tags, or, once tags stop helping, the checkpoint, a setting or the seed, of
those the user allowed
(:func:`.search_steps.levers`).

Nothing is asked of a provider the run didn't start or resume with, and no
image goes to one the user doesn't let see them: both are checked again
before every send.
"""

from __future__ import annotations

import asyncio
import dataclasses
import hashlib
import httpx
import logging
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from typing import Any, TypeVar

from ...database.db import async_conn
from ..generate.batches import private_image
from ..generate.errors import Invalid
from ..generate.generator_graph import seeds_for, slot_value
from ..generate.generators_store import load_generator
from ..generate.inputs import characters_of, replay_body
from ..generate.runs import engine as run_engine, experiments, model, permit, sweeps
from ..generate.runs.experiments import CLOSER, SAME, UNSURE, WORSE
from ..generate.runs.model import Again, End, Move, Next, Pause, Run, Step, Wait
from ..tags import sensitivity_filter
from ..tags.names import display_tag
from . import (
    brief as brief_mod,
    client,
    compare_images,
    edit_loop,
    editor,
    matching,
    memory,
    pictures,
    trial_store,
    vocab,
    weights,
)
from .search_steps import (
    Change,
    Match,
    Search,
    kept_ideas,
    levers,
    settings_to_try,
    tags_of,
    tried_steps,
    turns_back,
    untried,
)

log = logging.getLogger(__name__)

T = TypeVar("T")

#: How often the model is asked for a change before the app makes do.
ASKS = 3


#: So many changes proposed beside the one taken are kept for later.
MAX_IDEAS = 8


_NO_MODEL = "No model is set up"


def _who(cfg: client.LlmConfig) -> str:
    """Which model is asked, so a run notices another: never its key."""
    said = "\n".join((cfg.provider, cfg.base_url, cfg.model))
    return hashlib.sha256(said.encode()).hexdigest()[:16]


async def _shares(cfg: client.LlmConfig) -> bool:
    """Whether the user lets this provider be sent images."""
    settings = await memory.get_settings()
    return memory.shows_pictures(settings, client.hosted(cfg.provider))


def _stops(e: client.LlmError) -> bool:
    """Whether the run can't go on after ``e``: no answer came, or it may not be
    asked any more. Otherwise the answer was just no use."""
    gone = isinstance(e, client.NotSetUp | client.ContextChanged)
    return gone or client.transient(e) or client.refused(e)


async def _answer(asked: Awaitable[T], instead: T) -> T:
    """What the model says, ``instead`` when that was no use."""
    try:
        return await asked
    except client.LlmError as e:
        if _stops(e):
            raise
        log.info("No usable answer from the model: %s", client.plain(e))
        return instead


def _guard(cfg: client.LlmConfig, images: list[str]) -> Callable[[], Awaitable[None]]:
    """What must still hold when a request is sent: the same connection, still
    let see images, and those of the library with it (``images``) still there
    and shown."""
    ctx = memory.Context(hosted=client.hosted(cfg.provider))

    async def check() -> None:
        if images and await memory.attachable(images, ctx) != images:
            raise client.ContextChanged("An image may not be sent any more")
        generation = memory.generation()
        if not await _shares(cfg) or memory.generation() != generation:
            raise client.ContextChanged("An image may not be sent any more")
        # Last, with nothing awaited after it.
        if client.config() != cfg:
            raise client.ContextChanged("The model changed")

    return check


@contextmanager
def _guarded(cfg: client.LlmConfig, images: list[str]) -> Iterator[None]:
    """Every request sent inside is checked first (:func:`_guard`)."""
    token = client.before_send.set(_guard(cfg, list(dict.fromkeys(images))))
    try:
        yield
    finally:
        client.before_send.reset(token)


class ExperimentPlanner:
    async def ready(self) -> dict[str, Any]:
        cfg = client.config()
        if cfg is None:
            return {"why": _NO_MODEL, "vision": "no_vision"}
        if not await _shares(cfg):
            return {"why": "", "vision": "no_sharing"}
        # Not known yet reads as yes: the run finds out when it has an image.
        return {
            "why": "",
            "vision": "no_vision" if client.sees(cfg) is False else "ok",
        }

    async def approve(self, asked: model.Asked) -> model.Approved:
        if not asked.goal.strip():
            raise Invalid("Say what the experiment is for")
        references, own = await asyncio.to_thread(
            matching.take, asked.thread, asked.references
        )
        known = permit.MATCH_CHANGES if references else permit.CHANGES
        allowed = [x for x in known if x in asked.allowed]
        if not allowed or len(allowed) != len(set(asked.allowed)):
            raise Invalid("Say what may change: the prompt, weights or both")
        cfg = client.config()
        if cfg is None:
            raise Invalid(_NO_MODEL)
        if allowed == ["weights"]:
            unread = await _unread(asked.generator, asked.inputs)
            if all(unread.values()):
                raise Invalid("This workflow doesn't read tag weights")
        keep = [k for x in asked.keep if (k := " ".join(x.split()))]
        plan: dict[str, Any] = {"keep": keep}
        if references:
            plan |= await self._towards(cfg, asked, references, allowed)
        for data in own:
            await pictures.hold(asked.thread or "", data)
        return model.Approved(
            plan=plan,
            allowed=allowed,
            progress={"best": 0, "asking": None, "who": _who(cfg), "sees": None},
        )

    async def _towards(
        self,
        cfg: client.LlmConfig,
        asked: model.Asked,
        references: list[matching.Reference],
        allowed: list[str],
    ) -> dict[str, Any]:
        """What a run with references may try. Without a model that is shown
        images there is nothing to go by."""
        if client.sees(cfg) is False:
            raise Invalid("This model can't see images")
        if not await _shares(cfg):
            raise Invalid("Images aren't shared with this provider")
        ctx = memory.Context(hosted=client.hosted(cfg.provider))
        ids = matching.library_ids(references)
        if await memory.attachable(ids, ctx) != ids:
            raise Invalid("An image to match can't be shown to the model")
        async with async_conn() as conn:
            private = [await private_image(conn, i) for i in ids]
        if any(private):
            raise Invalid("An image from a private turn can't be matched")
        plan: dict[str, Any] = {"references": references}
        if "checkpoint" in allowed:
            files = asked.plan.get("checkpoints") or []
            if not files:
                raise Invalid("Choose a checkpoint to try")
            stages = [{"setting": "checkpoint", "values": files}]
            checked = await sweeps.checked(asked.generator, asked.inputs, stages, [])
            plan["checkpoints"] = checked[0]["values"]
        if "settings" in allowed:
            plan["settings"] = await settings_to_try(asked.generator, asked.inputs)
        return plan

    async def next(self, run: Run, steps: list[Step]) -> Move:
        cfg = client.config()
        if cfg is None:
            return Pause("provider", _NO_MODEL)
        if run.progress.get("who") != _who(cfg):
            # Resuming is the user's word that this one will do.
            return Pause(
                "provider",
                "The model changed",
                progress={**run.progress, "who": _who(cfg)},
            )
        # The user's own chat goes first.
        with client.background():
            try:
                return await self._next(cfg, run, steps)
            except client.ContextChanged:
                # Found again, and said why, by the checks of the next pass.
                return Again()
            except (client.LlmError, httpx.HTTPError) as e:
                return Pause("provider", client.plain(e))

    async def _next(self, cfg: client.LlmConfig, run: Run, steps: list[Step]) -> Move:
        best = experiments.step_of(steps, experiments.best(run))
        if best is None or not await self._shown(best):
            return Pause(
                "stalled",
                "The best image can't be seen any more. Make another the best",
            )
        matched = bool(run.plan.get("references"))
        step = experiments.unread(run, steps)
        if step is not None:
            if not await self._shown(step):
                # Nobody can compare it: tried, and left aside.
                return Again(notes={step.n: {"passed": True}})
            if not matched:
                return await self._read(cfg, run, best, step)
        if matched:
            look = await self._look(cfg, run, steps, best, step)
            if look is not None:
                return look
        if why := model.over(run, steps):
            return End(why)
        if matched:
            return await self._approach(cfg, run, steps, best)
        if experiments.unhelpful(run, steps) >= experiments.MAX_UNHELPFUL:
            return Pause("stalled", "Two changes in a row didn't help")
        return await self._propose(cfg, run, steps, best)

    async def _shown(self, step: Step) -> bool:
        if step.image_id is None:
            return False
        async with async_conn() as conn:
            return await trial_store.image_state(conn, step.image_id) == "ok"

    async def _told(self, step: Step) -> Step:
        """``step`` without the remark on an image that isn't shown now."""
        reading = step.data.get("reading") or {}
        if not reading.get("remark") or await self._shown(step):
            return step
        data = {**step.data, "reading": {**reading, "remark": ""}}
        return dataclasses.replace(step, data=data)

    # -- reading ---------------------------------------------------------------

    async def _read(
        self, cfg: client.LlmConfig, run: Run, best: Step, step: Step
    ) -> Move:
        why = None
        if not await _shares(cfg):
            why = "no_sharing"
        elif not (await client.probe(cfg))["vision"]:
            why = "no_vision"
        progress = {**run.progress, "sees": why is None}
        ask = {**progress, "asking": {"step": step.n, "against": best.n}}
        if why is not None:
            if run.progress.get("sees"):
                said = {
                    "no_sharing": "Images may not be sent to the model any more",
                    "no_vision": "The model can't see images any more",
                }[why]
                return Pause("provider", said, progress=progress)
            return Wait(why, progress=ask)
        assert best.image_id and step.image_id
        ids = [best.image_id, step.image_id]
        old, new = (
            await compare_images.picture(ids[0]),
            await compare_images.picture(ids[1]),
        )
        if old is None or new is None:
            return Wait("unsure", "An image couldn't be read", progress=ask)
        keep = run.plan.get("keep") or []
        try:
            with _guarded(cfg, ids):
                verdict, remark, detail = await compare_images.compare(
                    cfg, run.goal, keep, old, new
                )
        except client.LlmError as e:
            if _stops(e):
                raise
            verdict, remark, detail = UNSURE, "", client.plain(e)
        notes, after = experiments.read(run, step.n, best.n, "model", verdict, remark)
        if verdict == UNSURE:
            return Wait("unsure", detail, notes=notes, progress=ask)
        return Again(notes=notes, progress={**after, "sees": True})

    # -- towards references ----------------------------------------------------

    async def _look(
        self,
        cfg: client.LlmConfig,
        run: Run,
        steps: list[Step],
        best: Step,
        step: Step | None,
    ) -> Move | None:
        """What has to be seen before the next step, one look at a time: what
        makes a match, how much of it the best has, then ``step``, the newest
        image, against it. After the user changed what makes a match, every
        image is looked at again first. None when all is known."""
        references = run.plan["references"]
        ids = matching.library_ids(references)
        ctx = memory.Context(hosted=client.hosted(cfg.provider))
        if not await _shares(cfg):
            return Pause("provider", "Images may not be sent to the model any more")
        if not (await client.probe(cfg))["vision"]:
            return Pause("provider", "The model can't see images")
        if await memory.attachable(ids, ctx) != ids:
            return _gone()
        shown = await matching.load(run.thread, references)
        if shown is None:
            return _gone()
        wanted = run.progress.get("traits")
        again = [best]
        if run.progress.get("recheck"):
            seen = [s for s in steps if s.parent is None or s.data.get("reading")]
            again += [s for s in seen if s.n != best.n]
        # An image whose check came to nothing has an empty one.
        on = next((s for s in again if s.data.get("checks") is None), None)
        if on is not None and on is not best and not await self._shown(on):
            return Again(notes={on.n: {"checks": []}})
        if on is None and run.progress.get("recheck"):
            return Again(progress={**run.progress, "recheck": False})
        on = on or step
        if wanted and on is None:
            return None
        attempt = await pictures.thumbnail(on.image_id) if on and on.image_id else None
        if wanted and attempt is None:
            return Pause("stalled", "An image couldn't be read")
        if wanted and on and on.image_id:
            ids = [on.image_id, *ids]
        with _guarded(cfg, ids):
            if not wanted:
                wanted = await matching.traits(cfg, run.goal, shown)
                return Again(progress={**run.progress, "traits": wanted})
            assert on is not None and attempt is not None
            checks = await _answer(matching.check(cfg, shown, wanted, attempt), [])
        if on is not step:
            return Again(notes={on.n: {"checks": checks}})
        verdict = await self._closer(cfg, run, shown, best, on, attempt)
        missing = "; ".join(shows for _, shows in matching.misses(wanted, checks))
        notes, after = experiments.read(
            run, on.n, best.n, "model", verdict, compare_images.as_remark(missing)
        )
        notes[on.n]["checks"] = checks
        return Again(notes=notes, progress=after)

    async def _closer(
        self,
        cfg: client.LlmConfig,
        run: Run,
        shown: list[bytes],
        best: Step,
        step: Step,
        attempt: bytes,
    ) -> str:
        """The one that looks more like the references as a whole is closer, by
        the model, then by the likeness model, or the tagger without it; with
        no clear word they are as close. The traits don't decide: images of somebody else had as many
        (docs/dev/llm-memory.md). The run goes on by itself, the user is
        never asked."""
        old = await pictures.thumbnail(best.image_id or "")
        if old is None:
            return SAME
        ids = [i for i in (best.image_id, step.image_id) if i]
        ids += matching.library_ids(run.plan["references"])
        with _guarded(cfg, ids):
            way = await _answer(matching.alike(cfg, run.goal, shown, old, attempt), 0)
        if not way:
            near = await matching.nearer(shown, old, attempt)
            way = (
                near
                if near is not None
                else await matching.leaning(shown, old, attempt)
            )
        return {1: CLOSER, -1: WORSE, 0: SAME}[way]

    async def _approach(
        self, cfg: client.LlmConfig, run: Run, steps: list[Step], best: Step
    ) -> Move:
        """The next step towards the references: the first of
        :func:`.search_steps.levers` that has one. An image with every trait is no end:
        what makes it look like somebody else is worked on then."""
        gen = await load_generator(run.baseline["generator_id"])
        if gen is None:
            return Pause("outside", "Its workflow was deleted")
        for lever in levers(run, steps):
            if lever in ("draft", "prompt"):
                write = self._draft if lever == "draft" else self._retag
                move = await write(cfg, run, steps, best, gen)
                if move is not None:
                    return move
            elif lever == "seed":
                body = replay_body(best.inputs)
                data = {"lever": lever, "seed": seeds_for(1)[0]}
                return Next(body=body, parent=best.n, label="New seed", data=data)
            elif left := untried(run, steps, best, lever):
                body = permit.with_value(replay_body(best.inputs), **left[0])
                label = sweeps.label(**left[0])
                data = {"lever": lever, **left[0]}
                return Next(body=body, parent=best.n, label=label, data=data)
        return Pause("stalled", "Nothing it tried last came closer")

    async def _draft(
        self,
        cfg: client.LlmConfig,
        run: Run,
        steps: list[Step],
        best: Step,
        gen: dict[str, Any],
    ) -> Move | None:
        """The whole prompt written from the references; None when nothing
        new came of it."""
        shown = await matching.load(run.thread, run.plan["references"])
        if shown is None:
            return _gone()
        hunt = Match(run, steps, best, gen, await _unread(gen, best.inputs))
        if "positive_text" in hunt.sides:
            return None
        ids = matching.library_ids(run.plan["references"])
        draft = matching.draft(
            cfg,
            run.goal,
            shown,
            run.progress["traits"],
            hunt.prompt,
            again=any(s.data.get("lever") == "draft" for s in steps),
        )
        with _guarded(cfg, ids):
            wants, avoid = await _answer(draft, ([], []))
        made = hunt.anew(wants, avoid, (await vocab.grounding()).boilerplate)
        if made is None:
            return None
        fit, body = made
        return Next(
            body=body,
            parent=best.n,
            label="Prompt from the reference",
            data={"lever": "draft", "proposed": [c.kept() for c in fit]},
        )

    async def _retag(
        self,
        cfg: client.LlmConfig,
        run: Run,
        steps: list[Step],
        best: Step,
        gen: dict[str, Any],
    ) -> Move | None:
        """A few tags changed for what still differs; None when there is
        nothing left to say of it."""
        shown = await matching.load(run.thread, run.plan["references"])
        attempt = await pictures.thumbnail(best.image_id or "")
        if shown is None or attempt is None:
            return _gone()
        found = matching.misses(run.progress["traits"], best.data["checks"])
        ids = [best.image_id or "", *matching.library_ids(run.plan["references"])]
        with _guarded(cfg, ids):
            finer = await _answer(matching.differences(cfg, shown, attempt), [])
        unread = await _unread(gen, best.inputs)
        steps = [await self._told(s) for s in steps]
        hunt = Match(run, steps, best, gen, unread)
        names = {n for n, _ in tags_of(best.inputs.get("positive_text") or "")}
        tags = [n for n in await matching.unseen(shown, attempt) if n not in names]
        tags = [display_tag(n) for n in tags if sensitivity_filter.text_allowed(n)]
        if not found and not finer and not tags:
            return None
        text = matching.request(run.goal, found, finer, tags)
        for _ in range(ASKS):
            variant = await _answer(self._ask(cfg, run, hunt, text=text), {})
            changes = hunt.of(variant)
            hunt.empty = not changes
            made = hunt.bundle(changes)
            if made is not None:
                fit, body = made
                return Next(
                    body=body,
                    parent=best.n,
                    label=", ".join(c.said() for c in fit),
                    data={"lever": "prompt", "proposed": [c.kept() for c in fit]},
                )
        return None

    # -- proposing -------------------------------------------------------------

    async def _propose(
        self, cfg: client.LlmConfig, run: Run, steps: list[Step], best: Step
    ) -> Move:
        gen = await load_generator(run.baseline["generator_id"])
        if gen is None:
            return Pause("outside", "Its workflow was deleted")
        unread = await _unread(gen, best.inputs)
        steps = [await self._told(s) for s in steps]
        hunt = Search(run, steps, best, gen, unread)
        ideas = kept_ideas(run)
        own = hunt.own()
        fallback = own and hunt.fits(own)
        hunt.refused.clear()

        def take(change: Change, body: dict[str, Any]) -> Next:
            return Next(
                body=body,
                parent=best.n,
                label=change.said(),
                data={"proposed": [change.kept()]},
                progress={**run.progress, "ideas": [c.kept() for c in ideas]},
            )

        for _ in range(ASKS):
            variant = await _answer(self._ask(cfg, run, hunt), {})
            turned = variant.get(edit_loop.TURNED_DOWN) or []
            hunt.refused += [(said, why) for said, why in turned]
            changes = [
                c
                for c in hunt.of(variant)
                if not (own and c.weighs and turns_back(own, c))
            ]
            hunt.empty = not changes and not turned
            found = None
            for change in changes:
                if own and fallback and not own.names & change.names:
                    # The goal is about that tag: its weight tells more.
                    continue
                if (found := hunt.fits(change)) is not None:
                    changes.remove(change)
                    break
            # What else it had in mind is for when it has nothing new.
            for change in changes:
                if (
                    len(ideas) < MAX_IDEAS
                    and change not in ideas
                    and hunt.could(change)
                ):
                    ideas.append(change)
            found = found or fallback or None
            while found is None and ideas:
                found = await self._again(cfg, run, hunt, ideas.pop(0))
            if found is not None:
                return take(*found)
        progress = {**run.progress, "ideas": []}
        if hunt.outside and not hunt.spent:
            return Pause("outside", hunt.outside[0], progress=progress)
        return Pause("stalled", "The model has nothing new to try", progress=progress)

    async def _again(
        self, cfg: client.LlmConfig, run: Run, hunt: Search, idea: Change
    ) -> tuple[Change, dict[str, Any]] | None:
        """An idea of an earlier answer as the next step: held to the recipe
        and to every check of an answer that had just come."""
        answer = hunt.answer(idea)
        if answer is None:
            return None
        noted = len(hunt.refused), len(hunt.outside), hunt.spent
        try:
            variant = await _answer(self._ask(cfg, run, hunt, answer), {})
            for change in hunt.of(variant):
                same = change.names == idea.names and change.side == idea.side
                if same and (found := hunt.fits(change)) is not None:
                    return found
            return None
        finally:
            # Nobody returned it just now.
            del hunt.refused[noted[0] :], hunt.outside[noted[1] :]
            hunt.spent = noted[2]

    async def _ask(
        self,
        cfg: client.LlmConfig,
        run: Run,
        hunt: Search,
        idea: dict[str, Any] | None = None,
        text: str | None = None,
    ) -> dict[str, Any]:
        """The chat's edit for the goal, or for ``text``."""
        weighs = (idea.pop("weigh"),) if idea and "weigh" in idea else ()
        inputs = hunt.parent.inputs
        keep = [brief_mod.Item(text=k) for k in run.plan.get("keep") or []]
        remarks = []
        for step in tried_steps(run, hunt.steps):
            remark = (step.data.get("reading") or {}).get("remark")
            if remark and sensitivity_filter.text_allowed(remark):
                remarks.append((step, remark))

        async def check() -> None:
            for step, _ in remarks:
                if await self._told(step) is not step:
                    raise client.ContextChanged(
                        "An image remark may not be sent any more"
                    )
            if any(
                not sensitivity_filter.text_allowed(remark) for _, remark in remarks
            ):
                raise client.ContextChanged("An image remark may not be sent any more")
            if client.config() != cfg:
                raise client.ContextChanged("The model changed")

        out = await editor.edit(
            text or run.goal,
            hunt.prompt,
            hunt.tags,
            hunt.layers,
            1,
            [c["tag"] for c in characters_of(inputs)],
            negative_tags=hunt.negative_tags,
            conversation=hunt.told(),
            checkpoint=_checkpoint(hunt.gen, inputs),
            chat=True,
            brief=brief_mod.Brief(keep=keep) if keep else None,
            capture=False,
            workflow=hunt.gen["_id"],
            negative=hunt.negative,
            step=edit_loop.RunStep(
                check=check,
                weigh=hunt.may_weigh,
                words=hunt.may_edit,
                idea=idea,
                weighs=weighs,
            ),
        )
        return next(iter(out["variants"]), {})

    # -- the user's word -------------------------------------------------------

    async def judged(
        self, conn: Any, run: Run, step: Step, against: Step, verdict: str
    ) -> None:
        """Recorded like any comparison of a trial with its baseline, under
        the same conditions. A word they changed replaces the one before."""
        if run.thread is None or step.batch_id is None:
            return
        first, second = against.image_id, step.image_id
        if not first or not second:
            return
        said = f"{run.id}\n{step.n}\n{against.n}"
        event = {
            "id": "run-" + hashlib.sha256(said.encode()).hexdigest()[:40],
            "first": first,
            "second": second,
            "effect": {CLOSER: "better", SAME: "unchanged", WORSE: "worse"}[verdict],
        }
        try:
            if not await trial_store.enabled():
                return
            async with conn.begin_nested():
                await trial_store.record_trial(
                    run.thread,
                    first,
                    step.batch_id,
                    proposed=step.data.get("proposed"),
                    connection=conn,
                )
                await trial_store.clear_pair(
                    run.thread, first, second, [event["id"]], connection=conn
                )
                await trial_store.record_outcome(
                    run.thread, event, batch=step.batch_id, connection=conn
                )
        except (trial_store.Invalid, trial_store.NotFound):
            log.warning("A verdict on run %s wasn't recorded", run.id, exc_info=True)


def _gone() -> Pause:
    return Pause("stalled", "An image to match can't be read any more")


def _checkpoint(gen: dict[str, Any], inputs: dict[str, Any]) -> str | None:
    own = slot_value(gen["graph"], gen["slots"].get("checkpoint"))
    return inputs.get("checkpoint") or (own if isinstance(own, str) else None)


async def _unread(gen: dict[str, Any], inputs: dict[str, Any]) -> dict[str, str | None]:
    return await weights.support(gen["_id"], _checkpoint(gen, inputs))


def register() -> None:
    run_engine.register(model.EXPERIMENT, ExperimentPlanner())
