"""An edit of a prompt, in the prompt assistant and the conversation: what is
sent, the shortcuts that need no draft of the model's, and the proposals
(:mod:`.edit_loop`) made into an answer.
"""

from __future__ import annotations

import json
from dataclasses import replace
from typing import Any

from ..tags.names import canonical_name
from . import (
    baseline,
    brief_capture,
    brief_text,
    brief as brief_mod,
    client,
    results,
    run_words,
    style,
    turns,
    vocab,
    weights,
)
from .changes import EditGrounding
from .creative import alternatives, open_facet, open_request, scene_request
from .edit_loop import Edit, RunStep
from .edit_prompts import BUILD, COMPARE, SCENE_PARTS, edit_messages, missing_parts
from .open_suggestion import OpenSuggestion, REFINED, REPLY, START_OVER, weights_of
from .recommend import recommend
from .replies import suggested, varied
from .style import SPARKS
from .turns import call_list, history_text, proposals_of, with_missing
from ..metadata.prompt_parse import prompt_pieces
from .vocab import Grounding


def _by_app(
    reply: str,
    characters: list[str],
    changes: list[dict[str, str]] | None = None,
    negative: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    """An answer worked out and worded here, with no draft of the model's."""
    return {
        "reply": reply,
        "images": [],
        "calls": [],
        "changes": changes or [],
        "negative": negative or [],
        "characters": characters,
        "reason": "",
        "dropped": [],
        "diagnostics": ["Edits and reply by the app"],
    }


async def _gone_back(
    cfg,
    text: str,
    brief: brief_mod.Brief | None,
    restore: baseline.Restore | baseline.Mix,
    open_suggestion: OpenSuggestion | None,
    capture: bool,
) -> dict[str, Any]:
    """The answer to a message that asks for nothing but going back (or
    mixing the two images compared): the app's own edits and words, no draft of the model's."""
    v = _by_app(
        " ".join(x for x in (restore.said(), restore.also) if x),
        restore.characters,
        restore.prompt.changes,
        restore.negative.changes if restore.negative else [],
    )
    if open_suggestion:
        v["outcome"] = REFINED
    if capture and not restore.bare:
        cap = brief_capture.Capture(cfg, text, brief)
        try:
            update = await cap.update()
        finally:
            cap.cancel()
        if update:
            v["brief"] = update
    return {"variants": [v]}


async def edit(
    text: str,
    current: str,
    tags: list[str],
    layers: str,
    variants: int,
    characters: list[str],
    *,
    negative_tags: list[str] | None = None,
    open_suggestion: OpenSuggestion | None = None,
    negative: str = "",
    locks: tuple[str, ...] = (),
    step: RunStep | None = None,
    **sent: Any,
) -> dict[str, Any]:
    """Proposed edits of a prompt. ``open_suggestion``: the last suggestion,
    not applied yet, that this message is sent over. ``current``, ``tags``,
    ``negative_tags`` and ``characters`` are then as it would make them, and
    the whole suggestion comes back, as changes of the user's own draft, each
    answer saying what it made of it (``outcome``);
    never a facet-only shortcut built from the prompt alone. ``negative``: the
    user's own negative prompt, without a preset's text. ``sent``: the rest of
    the message (:class:`.turns.Message`)."""
    message = turns.Message(text, **sent)
    chat, brief = message.chat, message.brief
    cfg = client.config()
    if cfg is None:
        raise client.NotSetUp()
    negative_tags = negative_tags or []
    lists = await vocab.grounding()
    restore = shown = None
    if chat and not step:
        # Over an open suggestion, from the user's own draft: nothing of the
        # suggestion is left once gone back.
        own = open_suggestion.draft if open_suggestion else None
        draft = (
            baseline.Draft(own.current, own.tags, own.negative, own.characters, locks)
            if own
            else baseline.Draft(current, tags, negative, characters, locks)
        )
        restore = baseline.restore(brief, text, draft, pending=bool(own))
        if not restore and not own:
            restore = baseline.mix(brief, text, draft, lists.section)
    if restore and results.only_asks(restore.rest):
        # What the trial showed is the app's to say here too.
        also = results.said(brief, restore.rest)
        if also:
            restore = replace(restore, rest="", also=also)
    if restore and not restore.rest:
        noted = message.capture and not message.private
        return await _gone_back(cfg, text, brief, restore, open_suggestion, noted)
    if chat and not restore and not step:
        shown = results.said(brief, text, message.conversation)
        only = bool(shown) and results.only_asks(text)
        if not shown:
            shown = run_words.said(text)
            only = bool(shown) and run_words.only_asks(text)
        if only:
            v = _by_app(shown, characters)
            if open_suggestion:
                v |= {"characters": own.characters, "outcome": REPLY}
            return {"variants": [v]}
    if restore:
        # The model edits the prompt already put back, for the rest of it.
        text, current, characters = (
            restore.rest,
            restore.prompt.text,
            restore.characters,
        )
        tags = [n for n, kind, _ in prompt_pieces(current) if kind == "tag"]
        if restore.negative:
            gone = weights_of(negative)
            negative = restore.negative.text
            negative_tags = [t for t in negative_tags if canonical_name(t) not in gone]
            negative_tags += weights_of(negative)
    g = EditGrounding(lists, text, characters)
    note, _ = await turns.checkpoint_note(message.checkpoint)
    looks = bool(message.images or message.reference_id)
    vision = (await client.probe(cfg))["vision"] if looks else False
    turn = await turns.opened(
        cfg,
        message,
        text=text,
        prompt=current,
        characters=characters,
        vision=vision,
        check=step.check if step else None,
    )
    slots = dict(enumerate(characters, 1))
    # In the recipe, which the facet and cast shortcuts read too.
    block = brief_text.render(brief) if chat else ""
    recipe = (
        (turn.memories + "\n\n" if turn.memories else "")
        + history_text(message.conversation, block)
        + f"Replaceable Character slots: {slots}\nRead-only layer details:\n{layers}\n"
        f"Prompt: {current}\nEditable tags: {', '.join(tags)}\n"
        f"Existing negative tags: {negative_tags}"
    )
    asked = [f"Request: {text}"]
    if open_suggestion and not restore:
        asked.insert(0, open_suggestion.note())
    gist = brief_text.steer(brief) if chat else ""
    if gist:
        asked.append(gist)
    if restore:
        asked.append(restore.note())
    strength = weights.about(
        text,
        current,
        tags,
        negative,
        negative_tags,
        layers,
        locks,
        None if restore else open_suggestion,
    )
    scale = None
    if step and step.weigh:
        scale = weights.WeightAsk(
            text, current, tags, negative, negative_tags, layers, locks,
            unread=await weights.support(message.workflow, message.checkpoint),
        )  # fmt: skip
    if step and step.weigh and not step.words:
        # Nothing but a weight can answer it, however the goal is put.
        strength = strength or weights.WeightAsk(
            text, current, tags, negative, negative_tags, layers, locks
        )
    if strength:
        unread = (
            await weights.support(message.workflow, message.checkpoint)
            if step is None or step.weigh
            else dict.fromkeys(weights.SIDES, "this experiment leaves weights alone")
        )
        strength = replace(strength, unread=unread)
        asked.append(strength.note(chat))
    missing = missing_parts(g, tags, layers)
    # Not beside a way back: the baseline is the prompt they want.
    if missing and not restore:
        asked.append(
            "The prompt doesn't say yet (a note, not a list to fill): "
            + ", ".join(SCENE_PARTS[k] for k in missing)
        )
    if turn.reference_id:
        if not chat:
            turn.visual = await turns.visual_context(cfg, turn.reference_id, vision)
        asked.append(COMPARE)
    messages = edit_messages(recipe, asked, turn.visual, note, chat)
    with turn.sending():
        result = await _edit_answer(
            cfg,
            g,
            text,
            tags,
            layers,
            variants,
            characters,
            "attached" if message.images else turn.reference_id,
            negative_tags,
            message.conversation,
            chat,
            # Gone back, nothing of the suggestion is left to refine.
            None if restore else open_suggestion,
            brief,
            block,
            missing,
            messages,
            turn.capture,
            strength=strength,
            step=step,
            scale=scale,
        )
        for v in result["variants"]:
            scratch = v.pop(START_OVER, None)
            if open_suggestion and scratch:
                v["outcome"] = scratch
            elif restore:
                v |= restore.variant(v)
                if open_suggestion:
                    v["outcome"] = REFINED
            elif open_suggestion:
                v |= open_suggestion.with_edit(
                    v, current, characters, section=g.section, taken_negative=negative
                )
        if turn.capture:
            update = await turn.capture.update()
            if update:
                for v in result["variants"]:
                    v["brief"] = update
        if shown and not turn.said:
            for v in result["variants"]:
                # What the trials show is the app's to say; an edit asked for
                # beside it is said as it stands.
                edits = suggested(v.get("changes") or [], v.get("negative") or [])
                v["reply"] = " ".join(x for x in (shown, edits) if x)
        return turn.add_to(result)


async def _edit_answer(
    cfg,
    g: Grounding,
    text: str,
    tags: list[str],
    layers: str,
    variants: int,
    characters: list[str],
    reference_id: str | None,
    negative_tags: list[str],
    conversation: str,
    chat: bool,
    open_suggestion: OpenSuggestion | None,
    brief: brief_mod.Brief | None,
    block: str,
    missing: list[str],
    messages: list[dict[str, Any]],
    cap: brief_capture.Capture | None,
    *,
    strength: weights.WeightAsk | None = None,
    step: RunStep | None = None,
    scale: weights.WeightAsk | None = None,
) -> dict[str, Any]:
    """:func:`edit`'s variants, once its request is built. A request for one
    facet can be answered with alternatives for it, but not a ``step``."""
    base_rules = brief_mod.Rules(brief, None, text) if chat else None

    async def existing_rules() -> brief_mod.Rules | None:
        return base_rules

    facet = open_facet(text)
    # An open request gets random settings, as a fresh write does; a
    # specific one, or one about another facet, keeps its scene. So does
    # one that asks for scene content while the prompt has no setting.
    scene = scene_request(text)
    places = (
        style.sparks(g)
        if facet in (None, "background")
        and (open_request(text) or ("background" in missing and scene))
        else []
    )
    # Over an open suggestion the model reads what is wanted of it, never a
    # facet-only edit built from the prompt alone.
    if step is None and facet and not open_suggestion and not strength:
        options = await alternatives(
            cfg,
            g,
            facet,
            tags,
            negative_tags,
            characters,
            variants,
            messages[1]["content"],
            places,
            # The menu leaves out what the brief avoids.
            base_rules,
        )
        if options and chat:
            # And each option is held to it with what the message adds.
            rules = await cap.rules() if cap else base_rules
            for option in options:
                option["changes"], held = brief_mod.check(option["changes"], rules)
                if held:
                    option["diagnostics"] = [
                        f"Rejected ({why}) · {json.dumps(c)}" for c, why in held
                    ]
            options = [o for o in options if o["changes"]]
        if options:
            if chat:
                for option in options:
                    option["reply"] = varied(facet, option["changes"])
            return {"variants": options}
    if scene:
        messages[1]["content"] = client.with_text(messages[1]["content"], BUILD)
    if places:
        messages[1]["content"] = client.with_text(
            messages[1]["content"], SPARKS + ", ".join(places)
        )

    run = Edit(
        cfg=cfg,
        g=g,
        text=text,
        tags=tags,
        characters=characters,
        negative_tags=negative_tags,
        reference_id=reference_id,
        chat=chat,
        messages=messages,
        temperature=0.2 if variants == 1 else 0.7,
        rules=cap.rules if cap else existing_rules if chat else None,
        open=open_suggestion,
        strength=strength,
        step=step,
        scale=scale,
    )
    proposals, tried = await proposals_of(run.proposal, variants)
    if chat:
        history = conversation.rsplit("Now:", 1)[0]
        for proposal in proposals:
            proposal.setdefault("diagnostics", []).insert(
                0, f"History sent · {len(history)} characters before current state"
            )
            if block:
                proposal["diagnostics"].insert(
                    1, f"Brief sent · {len(block)} characters"
                )
    request = next((p for p in proposals if "slot" in p), None)
    if request:
        scratch = request.get(START_OVER) and open_suggestion
        proposals = await recommend(
            cfg,
            messages[1]["content"],
            open_suggestion.draft.tags if scratch else tags,
            open_suggestion.draft.characters if scratch else characters,
            request["slot"],
            variants,
            request["changes"],
        )
        for p in proposals:
            if chat:
                p["diagnostics"] = request["diagnostics"]
            p["images"] = request["images"]
            p[START_OVER] = request.get(START_OVER)
            p["calls"] = call_list(
                [
                    *request["calls"],
                    (
                        "Looked through your characters",
                        ", ".join(c for c in p.get("characters", []) if c),
                    ),
                ]
            )
        if request["reply"]:
            for p in proposals:
                p["reply"] = " ".join(
                    x for x in (request["reply"], p.get("reason") or "") if x
                )
        # The recommender's picks are the answer, however many it found.
        return {"variants": proposals}
    return with_missing(proposals, tried, chat)
