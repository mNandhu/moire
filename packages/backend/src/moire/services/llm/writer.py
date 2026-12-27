"""The LLM writes a prompt from a plain description, in the user's style.

Style comes from the library: tags over-represented in images rated 4-5
against the whole library (taste, not habit), the artist tags used there, and
the characters liked, kept apart so a favourite character is only used when
asked for (otherwise every request turns into her). Quality words are left
to the Generator's own base text. Every returned term is grounded
(:mod:`.vocab`) and marked, never silently swapped.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from typing import Any

import httpx

from ..characters import look as character_look
from ..metadata.prompt_parse import without_terms
from ..tags import sensitivity_filter
from ..tags.names import canonical_name, display_tag
from . import (
    brief_text,
    wording,
    brief as brief_mod,
    clash,
    client,
    progress,
    run_words,
    style,
    turns,
    vocab,
)
from .changes import tag_options
from .replies import reconciled
from .style import LOOK_SPARKS, SPARKS
from .tools import SPECS as TOOL_SPECS, Session
from .turns import (
    CHAT,
    as_draft,
    call_list,
    history_text,
    reply_text,
    shown_images,
    some_of,
    with_missing,
)
from ..metadata.prompt_parse import prompt_pieces
from .vocab import Grounding

log = logging.getLogger(__name__)

RULES = """You write Stable Diffusion prompts for anime checkpoints (Illustrious / Anima / Pony family) trained on Danbooru tags.
- Only real Danbooru tags, lowercase with underscores (looking_back, rooftop, rain). Never invent compound tags like hair_shining_like_sun.
- Moods must be things the model can draw: blush, tears, half-closed_eyes, light_smile, looking_to_the_side, backlighting. Not abstract words like melancholy, cozy, dreamlike, ethereal.
- Order: subject count, character (only if asked), appearance, outfit, expression, pose, framing, setting, lighting, style.
- Count: one character (named in the request or already in the Character slot) is one person: 1girl or 1boy, and solo. Never 2girls or multiple_girls unless the request asks for more people.
- 20 to 35 tags. No quality words (masterpiece, best_quality, score_9): they are added separately.
- Be specific: the exact garment pieces, the prop and how it is held, concrete things in the setting (sailor_collar, holding_umbrella, vending_machine) rather than generic tags. Leave out filler that adds nothing (outdoors, nature, scenery, soft_lighting) unless the scene has nothing more specific.
- When a request changes what the picture is about (a new mood, setting or rating), rethink the whole picture: write a fresh prompt for it and drop everything that no longer fits, instead of adding to the old one.
- Adult requests are fine; write them as plainly as any other.
- Characters: use search_characters to find one the request names or hints at, and character_look for their appearance. Select a character (select_characters, optional) ONLY when they should appear in the image; a selected character's name and identity tags then stay out of the prompt.
- "In X's colours / palette / style" means borrowing colours, not drawing X: look X up, then turn their hair and eye colours into scene tags (green_theme, green_background, white_flower, green_light...). Don't select X and don't add X's name."""

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["title", "prompt"],
    "properties": {
        "title": {"type": "string", "maxLength": 60},
        "prompt": {"type": "string", "maxLength": 1400},
    },
}
HINT = '{"title": "...", "prompt": "tag, tag, ..."}'

CHAT_SCHEMA = {
    **SCHEMA,
    "required": ["reply", "title", "prompt"],
    "properties": {
        "reply": {"type": "string", "maxLength": 800},
        **SCHEMA["properties"],
        "show": {"type": "array", "items": {"type": "string"}, "maxItems": 6},
    },
}
CHAT_HINT = '{"reply": "...", "title": "...", "prompt": "tag, tag, ... (empty to just answer)", "show": ["image id", ...]}'


def _output(chat: bool) -> str:
    """The write path's answer, once, for its mode: the model answers in
    text after its tool calls, so the shape is in the system prompt."""
    return "When you are done looking things up, reply with JSON only: " + (
        CHAT_HINT if chat else HINT
    )


async def _identity(session: Session, keys: list[str]) -> set[str]:
    """Names and identity tags the Character layer adds for ``keys``."""
    out: set[str] = set()
    for k in keys:
        look = session.looks.get(k) or await session.look(k)
        out.add(k)
        out.update(look.get("identity", []))
    return out


#: Under the picked characters' own lines ("Name: tags", "Name outfit: tags").
CAST = (
    "What the Character slot already puts in the prompt (their look, and the outfit "
    "the user picked):\n{layers}\n"
    "Write a scene for this person in these clothes. Leave all of it out of the prompt, "
    "and add no other hair, eyes, body or clothes beside it, unless the request itself "
    "asks for something else on them, or for less."
)


def _layer_tags(layers: str) -> set[str]:
    """The tags of read-only layers (``"Label: tag, tag"`` lines)."""
    return {
        canonical_name(n)
        for line in layers.splitlines()
        for n, kind, _ in prompt_pieces(line.partition(":")[2])
        if kind == "tag"
    }


async def _one(
    cfg,
    g: Grounding,
    system: str,
    user: list[dict[str, Any]],
    temperature: float,
    picked: list[str],
    render=None,
    weights: dict[str, float] | None = None,
    chat: bool = False,
    intent: str = "",
    layers: str = "",
) -> dict[str, Any]:
    """One variant. ``layers``: what the ``picked`` characters bring, never
    written again. ``intent`` is the request, for the count and clash
    checks. ``render(tag)`` is the target checkpoint's record for a tag
    (:meth:`.strengths.DrawRates.rate`), when there is one. ``weights`` are
    the starting prompt's: a tag the model kept without its weight gets it
    back (a small local model writes ``(umbrella:0.7)`` as plain
    ``umbrella``)."""
    session = Session(selected=[*picked])
    msgs = [{"role": "system", "content": system}, {"role": "user", "content": user}]
    msgs, text, took_tools = await client.run_tools(
        cfg, msgs, tools=TOOL_SPECS, call=session.call, temperature=temperature
    )
    if not took_tools:
        # Refused, maybe partway: the rounds are dropped, and with them
        # what was looked up and picked in them.
        session = Session(selected=[*picked])
    out = None
    if text:
        try:
            out = client.parse_json(text)
        except client.LlmError:
            out = None
    if out is None or "prompt" not in out or (out["prompt"] is None and not chat):
        follow = [*msgs]
        if text:
            follow.append({"role": "assistant", "content": text})
        follow.append({"role": "user", "content": "Now the final answer."})
        out = await client.chat_json(
            cfg,
            follow,
            schema=CHAT_SCHEMA if chat else SCHEMA,
            hint=CHAT_HINT if chat else HINT,
            name="prompt",
            max_tokens=900,
            temperature=temperature,
        )
    if not isinstance(out.get("prompt"), str):  # null: nothing to propose
        out = {**out, "prompt": ""}
    wrote = bool(out["prompt"].strip())
    shown = shown_images(out, session.found, wrote) if chat else []
    out = await _real_tags(cfg, g, msgs, out, temperature)
    drop = await _identity(session, session.selected)
    brought = _layer_tags(layers)
    drop |= brought
    # One person has one hair colour, one hair length: theirs, unless asked.
    settled = (
        {character_look.slot_of(x) for x in brought} - {None}
        if len(session.selected) == 1
        else set()
    )
    look = session.looks.get(session.selected[0], {}) if session.selected else {}
    prompt = one_person(
        str(out.get("prompt", "")), session.selected, look.get("gender"), intent, g
    )
    written = [n for n, kind, _ in prompt_pieces(prompt) if kind == "tag"]
    clashed = await clash.clashes(cfg, written, intent)
    if clashed:
        prompt = without_terms(prompt, set(clashed), canonical_name)
    new = [k for k in session.selected if k not in picked]
    terms, dropped, seen, hidden = [], [], set(), 0
    for name, kind, weight in prompt_pieces(prompt):
        if g.boilerplate(name):
            dropped.append(name)
            continue
        # A sentence is never a tag: shown struck out, as an unknown term.
        st = g.status(name) if kind == "tag" else {"tag": name, "status": "unknown"}
        # Above the sensitivity filter: never shown, never sent on.
        if not sensitivity_filter.text_allowed(name) or not all(
            sensitivity_filter.allowed(x) for x in st["tag"].split(", ")
        ):
            hidden += 1
            continue
        # The Character layer adds a selected character's name and look.
        if st["tag"] in drop or (
            character_look.slot_of(st["tag"]) in settled
            and not wording.named_in(intent, st["tag"])
        ):
            continue
        if st["tag"] in seen:
            continue
        seen.add(st["tag"])
        if weight == 1 and weights:
            weight = weights.get(st["tag"], weights.get(name, 1))
        if weight != 1:
            st = {**st, "weight": weight}
        r = render(st["tag"]) if render else None
        if r:
            st = {
                **st,
                "render": {
                    "rate": r["drawn"] if r["drawn"] is not None else r["rate"],
                    "n": r["n"],
                },
            }
        terms.append(st)
    title = str(out.get("title") or "")[:60]
    calls = session.said()
    if clashed:
        calls.append(("Removed clashing tags", ", ".join(clashed)))
        progress.done(*calls[-1])
    return {
        # The rewrite of invented tags keeps the first answer's reply.
        **(
            {"reply": reply_text(out), "images": shown, "calls": call_list(calls)}
            if chat
            else {}
        ),
        "title": title if sensitivity_filter.text_allowed(title) else "",
        "terms": terms,
        "dropped": dropped,
        "hidden": hidden,
        "characters": new,
    }


#: Count tags for more than one person, and the one-person count each means.
_GROUP = {
    "2girls": "1girl",
    "3girls": "1girl",
    "multiple_girls": "1girl",
    "2boys": "1boy",
    "3boys": "1boy",
    "multiple_boys": "1boy",
}
#: Words of a request that asks for more than one person.
_MANY = re.compile(
    r"\b(?:two|three|four|several|[2-9]|pair|couple|duo|trio|group|crowd|friends?"
    r"|sisters|brothers|twins|both|together|others|multiple|girls|boys|people)\b",
    re.I,
)


def one_person(
    prompt: str, selected: list[str], gender: str | None, request: str, g: Grounding
) -> str:
    """``prompt`` counting one person when one character is selected, of a
    known ``gender`` (girl, boy), and the request asks for no more: a small
    model wrote ``2girls`` for one named character. Left as it is otherwise,
    and when the prompt counts the other gender or names another character."""
    target = {"girl": "1girl", "boy": "1boy"}.get(gender or "")
    names = [n for n, kind, _ in prompt_pieces(prompt) if kind == "tag"]
    group = [n for n in names if n in _GROUP]
    if len(selected) != 1 or not target or not group or _MANY.search(request):
        return prompt

    def character(n: str) -> bool:
        hit = g.danbooru.tags.get(n)
        return n in g.characters or bool(hit and hit[0] == 4)

    counts = {_GROUP[n] for n in group} | {n for n in names if n in ("1girl", "1boy")}
    if counts != {target} or any(character(n) for n in names if n not in selected):
        return prompt
    rest = without_terms(prompt, set(group), canonical_name)
    add = [t for t in (target, "solo") if t not in names]
    return ", ".join([*add, *([rest] if rest else [])])


async def _real_tags(
    cfg, g: Grounding, msgs: list, out: dict[str, Any], temperature: float
) -> dict[str, Any]:
    """``out`` with the tags no list knows (``lifting_leg``) swapped for real
    ones: their words are looked up and the model rewrites its prompt once
    from what was found. Kept as it was when nothing is invented or the
    second answer fails; what is still unknown after it is shown struck."""
    invented = list(
        dict.fromkeys(
            name
            for name, kind, _ in prompt_pieces(str(out.get("prompt", "")))
            if kind == "tag"
            and not g.boilerplate(name)
            and g.status(name)["status"] == "unknown"
        )
    )
    if not invented:
        return out
    lookup = await asyncio.to_thread(tag_options, g, invented)
    follow = [
        *msgs,
        {"role": "assistant", "content": json.dumps(out)},
        {
            "role": "user",
            "content": (
                f"These are not Danbooru tags: {', '.join(invented)}. "
                f"Local tag lookup (post counts): {lookup or 'no matches'}. "
                "Replace each with the real tag from the lookup that shows the same thing, "
                "or leave it out when none does. Keep every other tag and weight as it is. "
                "Reply with the whole prompt."
            ),
        },
    ]
    try:
        again = await client.chat_json(
            cfg,
            follow,
            schema=SCHEMA,
            hint=HINT,
            name="prompt",
            max_tokens=900,
            temperature=temperature,
        )
    except (client.LlmError, httpx.HTTPError):
        log.warning("Couldn't replace invented tags", exc_info=True)
        return out
    if not isinstance(again, dict) or not str(again.get("prompt") or "").strip():
        return out
    return {**out, "prompt": again["prompt"]}


def _weights(prompt: str) -> dict[str, float]:
    """``tag -> weight`` for each weighted tag of a prompt, as grounded."""
    out: dict[str, float] = {}
    for name, kind, weight in prompt_pieces(prompt):
        if kind == "tag" and weight != 1:
            out.setdefault(name, weight)
    return out


async def write(
    text: str,
    *,
    current: str | None = None,
    variants: int = 1,
    use_taste: bool = True,
    characters: list[str] | None = None,
    layers: str = "",
    open_suggestion: bool = False,
    **sent: Any,
) -> dict[str, Any]:
    """A prompt written from ``text``. In a chat, the brief is sent and what
    the message adds to it read beside the drafts.
    ``open_suggestion``: ``current`` is the last prompt written, not taken yet
    (nothing of it, when all was turned down), and ``text`` refines it, so
    nothing random is offered. In a chat that is an edit. ``layers``: what
    ``characters`` bring, their look and outfit. ``sent``: the rest of the
    message (:class:`.turns.Message`)."""
    message = turns.Message(text, **sent)
    chat = message.chat
    cfg = client.config()
    if cfg is None:
        raise client.NotSetUp()
    shown = run_words.said(text) if chat else ""
    if shown and run_words.only_asks(text):
        return {
            "model": cfg.model,
            "secs": 0,
            "variants": [
                {
                    "reply": shown,
                    "images": [],
                    "calls": [],
                    "title": "",
                    "terms": [],
                    "dropped": [],
                    "hidden": 0,
                    "characters": [],
                }
            ],
        }
    g = await vocab.grounding()
    cap = await client.probe(cfg)
    # What stays across turns first, so a provider can reuse the prefix:
    # the rules and the chat, the answer's shape, then taste (a setting)
    # and the checkpoint's note.
    system = "\n\n".join(
        [RULES, *([CHAT, brief_text.INSTRUCTIONS] if chat else []), _output(chat)]
    )
    if use_taste:
        system += "\n\n" + style.profile_text(style.taste(g))
    note, render = await turns.checkpoint_note(message.checkpoint)
    if note:
        system += "\n\n" + note
    picked = list(characters or [])
    turn = await turns.opened(
        cfg, message, prompt=current or "", characters=picked, vision=cap["vision"]
    )
    attached = bool(message.images or turn.reference_id)

    weights = _weights(current or "")
    # The same in the message: the history, the recipe, the image, then
    # the request and what is drawn at random for it.
    lines = [turn.memories] if turn.memories else []
    block = brief_text.render(message.brief) if chat else ""
    if message.conversation or block:
        lines.append(history_text(message.conversation, block))
    if picked:
        lines.append(
            "Already in the Character slot (they stay, unless the request swaps them): "
            + ", ".join(picked)
            + ". Leave their names and identity tags out."
        )
    if layers.strip():
        lines.append(CAST.format(layers=layers.strip()))
    if current and (open_suggestion or not attached):
        lines.append(
            f"Current prompt:\n{current}\nChange it as asked and return the whole revised prompt."
        )
    elif current:
        lines.append(f"The prompt as it is now:\n{current}")
    content: list[dict[str, Any]] = []
    if lines:
        content.append({"type": "text", "text": "\n\n".join(lines)})
    if attached:
        content.extend(
            turn.visual
            if chat or message.images
            else await turns.visual_context(cfg, turn.reference_id, cap["vision"])
        )
    asked = [f"Request: {text}"]
    if open_suggestion and current:
        asked.insert(0, REFINE_WRITTEN)
    gist = brief_text.steer(message.brief) if chat else ""
    if gist:
        asked.append(gist)
    if not current and not attached and not open_suggestion:
        places = style.sparks(g)
        if places:
            asked.append(SPARKS + ", ".join(places))
        look = [] if picked else style.look_sparks(g)
        if look:
            asked.append(LOOK_SPARKS + ", ".join(look))
    content.append({"type": "text", "text": "\n\n".join(asked)})
    started = time.time()
    n = max(1, min(4, variants))
    temps = [0.7] if n == 1 else [0.9] * n
    with turn.sending():
        results = await some_of(
            [
                as_draft(
                    i,
                    _one(
                        cfg,
                        g,
                        system,
                        content,
                        t,
                        picked,
                        render,
                        weights,
                        chat,
                        text,
                        layers,
                    ),
                )
                for i, t in enumerate(temps)
            ]
        )
        if turn.capture:
            update = await turn.capture.update()
            rules = brief_mod.Rules(message.brief, update, text)
            for v in results:
                _held_to(v, rules, g, [n["text"] for n in update.get("keep") or []])
                if update:
                    v["brief"] = update
    if shown:
        # A model asked for tests says it ran them: the app's words instead.
        for v in results:
            v["reply"] = shown
    result = {
        "model": cap["model"],
        "secs": round(time.time() - started, 1),
        **with_missing(results, n, chat),
    }
    return turn.add_to(result)


def _held_to(
    variant: dict[str, Any],
    rules: brief_mod.Rules,
    g: Grounding,
    keep: list[str] | None = None,
) -> None:
    """A written ``variant`` held to the brief: without the terms it avoids
    (the message not asking for them), with what the message says to
    ``keep`` that names a known tag the draft left out (an older keep may
    not fit a new picture), its reply made to agree."""
    held: dict[str, str] = {}
    terms = []
    for term in variant.get("terms", []):
        why = rules.avoided(term["tag"]) if rules else None
        if why:
            held[term["tag"]] = f"the brief avoids {why}"
        else:
            terms.append(term)
    kept = []
    for text in keep or []:
        want = set(wording.content(text))
        if any(want <= wording.tag_words(t["tag"]) for t in terms):
            continue
        st = g.status(canonical_name(text))
        tag = st["tag"]
        if (
            st["status"] in ("known", "fixed")
            and "," not in tag
            and not rules.avoided(tag)
            and sensitivity_filter.allowed(tag)
            and not g.boilerplate(tag)
        ):
            terms.append({"tag": tag, "status": "known"})
            kept.append(tag)
    if kept:
        variant["calls"] = [
            *variant.get("calls", []),
            {"did": "Kept from the brief", "got": ", ".join(map(display_tag, kept))},
        ]
    if not held and not kept:
        return
    variant["terms"] = terms
    if held and "reply" in variant:
        variant["reply"] = reconciled(
            variant["reply"],
            list(held),
            [{"before": "", "after": t["tag"]} for t in terms],
            [],
            held,
        )


#: A written prompt refined outside a chat (Generate's Write new), sent back
#: whole: RULES has a new setting or mood rethink the picture, which is not
#: what refining one asks for. Any other refinement is an edit: see
#: :mod:`.open_suggestion`.
REFINE_WRITTEN = (
    "The request below refines your last suggestion, not taken yet. A new setting or "
    "mood is no reason to rethink it here: copy the current prompt, take out only the "
    "tags the request replaces or contradicts, and add what it needs. What the user "
    "turned down stays out, however well it would fit, unless the request names it."
)
