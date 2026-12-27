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
import math
import random
import re
import time
from dataclasses import dataclass, field, replace
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

import httpx

from . import (
    advice,
    baseline,
    brief as brief_mod,
    client,
    library,
    memory,
    pictures,
    progress,
    results,
    run_words,
    strengths,
    weights,
)
from .open_suggestion import (
    REFINED,
    REPLY,
    RESTARTED,
    START_OVER,
    VAGUE,
    OpenSuggestion,
    weights_of,
)
from .recommend import recommend
from .creative import alternatives, open_facet, open_request, scene_request
from .tools import SPECS as TOOL_SPECS, Session
from ...database.db import async_conn
from ..characters import attire, look as character_look, pages
from ..generate.batches import private_image
from ..library import storage_fs
from ..metadata.model_names import ckpt_key
from ..metadata.prompt_parse import without_terms
from ..tags.image_tags import find_image
from ..tags.kinds import is_manual, is_prompt
from ..tags.names import canonical_name, display_tag
from ..tags import sensitivity as tag_sensitivity, sensitivity_filter
from .vocab import MIN_POSTS, Grounding, grounding, prompt_pieces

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

# Conversation talks back: the model's own words beside what it proposes.
CHAT = (
    "You are also talking with the user, in a chat about the picture they are making. "
    "Fill reply with what you would say back: plain, natural sentences (at most four), "
    "no markdown, no lists of tags. If the message asks a question or wants advice "
    "(how to improve it, why something looks off, what to try), answer it, using the "
    "image and its check when given, and propose changes only where they are the clear "
    "next step; to just answer, leave the changes empty. For edits, explain the rationale only, "
    "as you would say it to them, never as a caption of the finished picture. "
    "The app lists validated changes separately. Never claim an edit was made or "
    "promise what the proposal contains. The image generator drew the picture, not "
    "you: don't apologise for how it came out, say what is off in it and the likely "
    "cause. A message can "
    "ask for a change and ask a question at once: do both, and answer every question "
    "in it. Never claim to see an image when none is attached. For the user's own "
    "images (their best, their latest, one to remake) search their library and put "
    "the ids of the ones you mean in show; nothing else needs changing for that."
)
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


def _calls(items) -> list[dict[str, str]]:
    """What the model looked up and what came back, for the chat: once
    each, nothing over the sensitivity filter (a result's items one by one)."""
    out: dict[str, str] = {}
    for did, got in items:
        if not did or did in out or not sensitivity_filter.text_allowed(did):
            continue
        out[did] = ", ".join(
            x for x in str(got or "").split(", ") if sensitivity_filter.text_allowed(x)
        )
    return [{"did": d, "got": g} for d, g in list(out.items())[:12]]


def _shown(out: dict[str, Any], found: dict[str, Any], wrote: bool) -> list[str]:
    """The found images the answer means: those it lists in show, else,
    when it ``wrote`` nothing (a search was the answer), the first few
    found."""
    show = out.get("show")
    ids = (
        [i for i in show if isinstance(i, str) and i in found]
        if isinstance(show, list)
        else []
    )
    if not ids and found and not wrote:
        ids = list(found)[:3]
    return list(dict.fromkeys(ids))[:6]


def _reply(out: dict[str, Any]) -> str:
    """The model's words to the user, unless they name a hidden tag."""
    reply = str(out.get("reply") or "").strip()[:800]
    return reply if sensitivity_filter.text_allowed(reply) else ""


def _taste(g: Grounding) -> dict[str, list[str]]:
    """What sets the user's liked images apart, by facet: how they are shot
    (framing, scene, light) is safe to apply to any request; who and what is
    in them (look, outfit, pose) only fills in what a request leaves open;
    adult tags only when the request is adult."""

    def cat(tag: str) -> int | None:
        hit = g.danbooru.tags.get(tag)
        return hit[0] if hit else None

    chars = [
        t for t, _ in g.liked.most_common(400) if t in g.characters or cat(t) == 4
    ][:12]
    artists = [
        t for t, _ in g.liked.most_common(800) if t.startswith("artist:") or cat(t) == 1
    ][:8]
    skip = set(chars) | set(artists)
    n_l, n_a = max(1, g.liked_images), max(1, g.all_images)
    lift = {
        t: (c / n_l) / ((g.library[t] + 1) / n_a)
        for t, c in g.liked.items()
        if c >= 4
        and t not in skip
        and not g.boilerplate(t)
        and ":" not in t
        and "(" not in t
    }
    # A tag every image carries (1girl, solo) says nothing about taste.
    ranked = sorted(
        (t for t in lift if lift[t] >= 1.2),
        key=lambda t: -math.log(g.liked[t]) * min(lift[t], 5),
    )
    out: dict[str, list[str]] = {
        "shot": [],
        "subject": [],
        "adult": [],
        "characters": chars,
        "artists": artists,
    }
    for t in ranked:
        if tag_sensitivity.level_of(t) >= 2:
            out["adult"].append(t)
        elif (facet := attire.facet_of(t)) in ("look", "outfit", "pose"):
            out["subject"].append(t)
        elif facet in ("framing", "scene") and tag_sensitivity.level_of(t) == 0:
            out["shot"].append(t)
    for k in out:
        out[k] = [t for t in out[k] if sensitivity_filter.allowed(t)][:30]
    return out


def profile_text(taste: dict[str, list[str]]) -> str:
    """Taste as a tie-breaker. Told to fill what a request leaves open, the
    model filled a vague one ("get creative") with the whole list."""
    return (
        "The user's taste, from images they rated 4-5 stars. It is a tie-breaker, not a source of content: "
        "decide the picture from the request first, then use AT MOST TWO of these where the picture already "
        'has a gap they fit. A vague request ("get creative", "something else") asks for a fresh idea, '
        "not for their usual tags.\n"
        f"- how they like images shot: {', '.join(taste['shot'][:15])}\n"
        f"- subjects they favour: {', '.join(taste['subject'][:15])}\n"
        + (
            f"- adult themes they like (ONLY when the request is sexual or suggestive; at most two): {', '.join(taste['adult'][:10])}\n"
            if taste["adult"]
            else ""
        )
        + f"- artist tags they use: {', '.join(taste['artists'])}\n"
        f"- characters they like (ONLY when the request names a character or asks for a favourite): {', '.join(taste['characters'])}"
    )


async def _reference(
    image_id: str, vision: bool
) -> tuple[list[dict[str, Any]], str] | None:
    """An attached image: its picture (for a model that sees),
    its prompt, else its tags."""
    doc = await find_image(image_id, ["tags", "gen", "thumb_key"])
    if doc is None:
        return None
    gen = doc.get("gen") or {}
    tags = doc.get("tags") or []
    prompt = gen.get("prompt") or ", ".join(
        t for t in tags if not is_prompt(t) and not is_manual(t)
    )
    parts: list[dict[str, Any]] = []
    path = (
        storage_fs.thumb_path(doc["thumb_key"])
        if vision and doc.get("thumb_key")
        else None
    )
    if path is not None and path.exists():
        data = await asyncio.to_thread(path.read_bytes)
        parts.append(client.image_part(data, "image/webp"))
    return parts, prompt


async def visual_context(
    cfg: client.LlmConfig, image_id: str, vision: bool
) -> list[dict[str, Any]]:
    """The image Describe works from, with its prompt. Raises where it may
    not go."""
    if not vision:
        raise client.LlmError("The selected model cannot see images.")
    hosted = client.hosted(cfg.provider)
    if not memory.shows_pictures(await memory.get_settings(), hosted):
        raise client.CannotAttach(memory.PICTURES_OFF)
    if hosted:
        async with async_conn() as conn:
            if await private_image(conn, image_id):
                raise client.CannotAttach(memory.PRIVATE_IMAGE)
    ref = await _reference(image_id, True)
    if not ref or not ref[0]:
        raise client.LlmError(
            "The attached image is unavailable or still being scanned."
        )
    parts, original = ref
    return [
        *parts,
        {
            "type": "text",
            "text": (
                "Attached output for visual context only. Follow the user's request and current draft. "
                "Do not copy the original prompt or change unrelated tags. Original generation prompt:\n"
                + original
            ),
        },
    ]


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
    (:meth:`.strengths.Strengths.rate`), when there is one. ``weights`` are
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
    shown = _shown(out, session.found, wrote) if chat else []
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
    clashed = await clashes(cfg, written, intent)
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
            and not _named_in(intent, st["tag"])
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
            {"reply": _reply(out), "images": shown, "calls": _calls(calls)}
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


async def checkpoint_note(checkpoint: str | None):
    """What the target checkpoint is known to draw, for the system prompt,
    and its per-tag lookup; ``("", None)`` without a checkpoint or data."""
    if not checkpoint:
        return "", None
    try:
        s = await strengths.strengths()
    except Exception:  # an optional note never stops the writer
        log.warning("Couldn't read checkpoint strengths", exc_info=True)
        return "", None
    key = ckpt_key(checkpoint)
    note = strengths.profile_text(s.profile(key), key)
    return note, (lambda tag: s.rate(key, tag))


#: Common general tags by pool, built once per Danbooru list:
#: ``pool -> (the list, its tags)``.
_pools: dict[str, tuple[Any, list[str]]] = {}
#: Scene-facet tags that are no setting (a background style, an occasion).
_NOT_A_PLACE = re.compile(
    r"background|^dark$|^light$|milestone|celebration|anniversary|border|frame|^no_|theme$"
)
_HAIR_COLOUR = re.compile(
    r"^(?:black|blonde|brown|blue|pink|white|grey|purple|red|green|orange|aqua"
    r"|silver|light_[a-z]+|dark_[a-z]+|multicolored|two-tone|gradient|streaked)_hair$"
)
_HAIRSTYLE = re.compile(
    r"ponytail|twintails|braid|hair_bun|double_bun|bob_cut|hime_cut|drill_hair"
    r"|side_up|half_updo|wavy_hair|curly_hair|messy_hair|short_hair|medium_hair"
)
_GARMENT = re.compile(
    r"(?:^|_)(?:dress|sundress|kimono|yukata|uniform|serafuku|sweater|hoodie|coat"
    r"|jacket|cardigan|overalls|blazer|robe|cloak|cape|apron|vest)$"
)


def _pool(g: Grounding, name: str, keep, min_posts: int) -> list[str]:
    """The general tags with ``min_posts`` posts that ``keep`` takes, from
    the Danbooru list in use: built again only when the list is reloaded."""
    hit = _pools.get(name)
    if hit is None or hit[0] is not g.danbooru:
        tags = [
            t
            for t, (category, count) in g.danbooru.tags.items()
            if category == 0 and count >= min_posts and keep(t)
        ]
        hit = _pools[name] = (g.danbooru, tags)
    return hit[1]


def _draw(pool: list[str], k: int) -> list[str]:
    """``k`` of ``pool`` at random, general ones inside the sensitivity
    filter only (a library's own levels change at run time: checked here)."""
    allowed = [
        t
        for t in pool
        if tag_sensitivity.level_of(t) == 0 and sensitivity_filter.allowed(t)
    ]
    return random.sample(allowed, min(k, len(allowed)))


def sparks(g: Grounding, k: int = 3) -> list[str]:
    """``k`` random common settings, for a fresh picture: without them every
    vague request ("get creative") came back as the model's one favourite."""
    place = _pool(
        g,
        "place",
        lambda t: attire.facet_of(t) == "scene" and not _NOT_A_PLACE.search(t),
        1500,
    )
    return _draw(place, k)


def look_sparks(g: Grounding) -> list[str]:
    """A random look for a fresh picture with no character: a hair colour,
    a hairstyle and an outfit. With settings alone, vague requests still
    drew the same hair every time."""
    out: list[str] = []
    for name, pattern, facet in (
        ("hair_colour", _HAIR_COLOUR, "look"),
        ("hairstyle", _HAIRSTYLE, "look"),
        ("outfit", _GARMENT, "outfit"),
    ):
        pool = _pool(
            g,
            name,
            lambda t, p=pattern, f=facet: bool(p.search(t)) and attire.facet_of(t) == f,
            5000,
        )
        out.extend(_draw(pool, 1))
    return out


SPARKS = (
    "For a fresh idea, one of these settings may help; use one, or ignore them all if the "
    "request already says where: "
)
LOOK_SPARKS = (
    "For a fresh look, this random one may help; use any of it, or ignore it if the "
    "request already says how they look or names a character: "
)

CLASH_CHECK = (
    "You read Stable Diffusion prompts for anime checkpoints trained on Danbooru tags. First, from the "
    "tags alone, say in one sentence what image they would produce (picture), then list contradictions "
    "(conflicts): tags that cannot both be true in one image (a garment worn while nude, two hair colours "
    "for one person, indoors and outdoors at once, day and night, two different places). Only real "
    "contradictions, not stylistic choices. Only then read the intent: for each contradiction, keep the "
    "tag that fits it and list the other in remove, exactly as written in the prompt. No contradictions, "
    "nothing to remove."
)
CLASH_SCHEMA = {
    "type": "object",
    "required": ["picture", "conflicts", "remove"],
    "properties": {
        "picture": {"type": "string"},
        "conflicts": {"type": "array", "items": {"type": "string"}},
        "remove": {"type": "array", "items": {"type": "string"}},
    },
}


def _stem(word: str) -> str:
    """``word`` without its ending, to tell its other forms by: standing and
    stands, rainy and raining."""
    stem = re.sub(r"(?:ing|ed|es|s|y|e)$", "", word)
    if len(stem) > 3 and stem[-1] == stem[-2] and stem[-1] not in "ls":
        stem = stem[:-1]
    return stem if len(stem) >= 3 else word


def _named_in(text: str, tag: str) -> bool:
    """Whether ``text`` speaks of ``tag``, in any form and in compounds of it:
    nighttime and midnight of night, "a black and a white dress" of
    black_dress."""
    said = re.findall(r"[a-z0-9]+", text.lower())
    return all(
        any(
            w == part
            or (len(part) > 2 and w.startswith(_stem(part)))
            or (len(part) > 4 and w.endswith(part))
            for w in said
        )
        for part in re.findall(r"[a-z0-9]+", tag.lower())
    )


def _rivals(g: Grounding, a: str, b: str) -> bool:
    """Whether two tags are of one kind, so one could stand in for the other:
    two lights or two hair colours, not hair and eyes."""
    part = g.section(a)
    return (
        part not in VAGUE
        and part == g.section(b)
        and bool(_HAIR_COLOUR.search(a)) == bool(_HAIR_COLOUR.search(b))
    )


async def clashes(
    cfg,
    tags: list[str],
    intent: str,
    against: Callable[[str, str], bool] | None = None,
) -> list[str]:
    """The tags to drop so ``tags`` describe one possible picture, in one
    call: the tags read back first, blind to ``intent``, then on a
    contradiction which side doesn't fit it. Empty when there is none or
    the check fails. ``against(tag, other)``: drop ``tag`` only for a
    contradiction naming an ``other`` this holds for."""
    if len(tags) < 2:
        return []
    try:
        out = await client.chat_json(
            cfg,
            [
                {"role": "system", "content": CLASH_CHECK},
                {
                    "role": "user",
                    "content": f"Tags: {', '.join(tags)}\n\nIntent (for remove only): {intent}",
                },
            ],
            schema=CLASH_SCHEMA,
            hint='{"picture": "...", "conflicts": ["..."], "remove": ["..."]}',
            name="read_back",
            max_tokens=500,
            temperature=0.1,
        )
    except (client.LlmError, httpx.HTTPError):
        log.warning("Couldn't check the prompt for contradictions", exc_info=True)
        return []
    # A removal with no contradiction behind it is the intent talking.
    if not any(isinstance(c, str) and c.strip() for c in out.get("conflicts") or []):
        return []
    have = set(tags)
    # As spelled in the prompt: "black dress" or "(black_dress:1.2)" is black_dress.
    named = (
        next((n for n, kind, _ in prompt_pieces(t) if kind == "tag"), "")
        for t in out.get("remove") or []
        if isinstance(t, str)
    )
    drop = [t for t in named if t in have]
    if against:
        said = [c for c in out["conflicts"] if isinstance(c, str)]
        drop = [
            t
            for t in drop
            if any(
                _named_in(c, t) and _named_in(c, o)
                for o in tags
                if o != t and against(t, o)
                for c in said
            )
        ]
    # Never everything: a reply that empties the prompt is a bad answer.
    return list(dict.fromkeys(drop)) if len(drop) < len(tags) else []


def _history(conversation: str, brief: str = "") -> str:
    """The conversation for the request, the rendered ``brief`` between
    its history and its closing Now: block: what grows first, then what
    changes now and then, then what changes each turn. The brief alone
    without a conversation."""
    if not conversation:
        return brief + "\n" if brief else ""
    return (
        "The conversation so far, to resolve references. Do not repeat unrelated "
        "requests or carry over a past one-off unless the latest request renews it. "
        "When the latest message refers back (like ‘add the tags’), use "
        "every item in the most recent relevant user request, even if the assistant "
        "only mentioned some. "
        "Its closing Now: block is the current state (locks, settings, the selected "
        "image). The current recipe and latest request take precedence. Leave "
        "locked tags and sections unchanged.\n"
        + brief_mod.with_brief(conversation, brief)
        + "\n"
    )


async def _turn_memory(
    cfg,
    text,
    checkpoint,
    characters,
    private,
    ignore,
    reference_id,
    vision,
    attachment=False,
):
    """What memory adds to a turn, and the image shown with it. One that may
    not be shown is left out, unless the user added it to the message
    (``attachment``)."""
    ctx = memory.turn_context(
        text,
        checkpoint,
        characters,
        private=private,
        ignore=tuple(ignore),
        hosted=client.hosted(cfg.provider),
    )
    while True:
        retrieved = await memory.retrieve(ctx)
        allowed = await memory.attachable([reference_id] if reference_id else [], ctx)
        visual = []
        if allowed and vision:
            # Pixel sharing does not also authorize the original prompt.
            ref = await _reference(allowed[0], vision=True)
            if ref:
                visual = ref[0]
            allowed = await memory.attachable(allowed, ctx)
        if retrieved.generation == memory.generation():
            break

    attached = allowed[0] if allowed and visual else None
    if attachment and reference_id and not attached:
        if not vision:
            raise client.CannotAttach("The selected model cannot see images.")
        if not memory.shows_pictures(await memory.get_settings(), ctx.hosted):
            raise client.CannotAttach(memory.PICTURES_OFF)
        raise client.CannotAttach(
            "The attached image is still being scanned. Try again in a moment."
            if allowed
            else "The attached image is no longer here. Remove it, or add it again."
        )
    block = memory.render(retrieved)

    async def check():
        # Called inside the provider slot, including for tool rounds and
        # structured-output fallbacks. Drop the turn rather than replaying
        # assistant/tool messages influenced by context that has changed.
        fresh = await memory.retrieve(ctx)
        reference_ok = not attached or await memory.attachable([attached], ctx)
        if (
            client.config() != cfg
            or fresh.fingerprint != retrieved.fingerprint
            or fresh.generation != memory.generation()
            or not reference_ok
        ):
            raise client.ContextChanged(
                "Memory sharing or the selected reference changed. Send the turn again."
            )

    return (
        retrieved,
        attached,
        visual if attached else [],
        block,
        check if block or attached else None,
    )


async def write(
    text: str,
    *,
    current: str | None = None,
    variants: int = 1,
    use_taste: bool = True,
    reference_id: str | None = None,
    characters: list[str] | None = None,
    layers: str = "",
    conversation: str = "",
    checkpoint: str | None = None,
    chat: bool = False,
    brief: brief_mod.Brief | None = None,
    capture: bool = True,
    private: bool = False,
    ignore_memories: tuple[str, ...] = (),
    open_suggestion: bool = False,
    images: Sequence[bytes | str] = (),
    attachment: bool = False,
    workflow: str | None = None,
    thread: str = "",
    checkpoint_locked: bool = False,
) -> dict[str, Any]:
    """A prompt written from ``text``. In a chat, the ``brief`` is sent and
    (``capture``) what the message adds to it read beside the drafts.
    ``open_suggestion``: ``current`` is the last prompt written, not taken yet
    (nothing of it, when all was turned down), and ``text`` refines it, so
    nothing random is offered. In a chat that is an edit. ``layers``: what
    ``characters`` bring, their look and outfit. ``images``: what the user added to
    the message (:func:`.pictures.attach`), in place of ``reference_id``. ``attachment``: the
    user added ``reference_id`` to the message, so it is never left out.
    ``workflow``, ``thread`` (the conversation's key) and
    ``checkpoint_locked``: for :func:`.advice.turn`, in a chat."""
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
    g = await grounding()
    cap = await client.probe(cfg)
    # What stays across turns first, so a provider can reuse the prefix:
    # the rules and the chat, the answer's shape, then taste (a setting)
    # and the checkpoint's note.
    system = "\n\n".join(
        [RULES, *([CHAT, brief_mod.INSTRUCTIONS] if chat else []), _output(chat)]
    )
    if use_taste:
        system += "\n\n" + profile_text(_taste(g))
    note, render = await checkpoint_note(checkpoint)
    if note:
        system += "\n\n" + note
    picked = list(characters or [])
    recalled = check = turn = None
    visual = []
    memories = ""
    if chat:
        recalled, reference_id, visual, memories, check = await _turn_memory(
            cfg,
            text,
            checkpoint,
            picked,
            private,
            ignore_memories,
            None if images else reference_id,
            cap["vision"],
            attachment,
        )
        turn = await advice.turn(
            text,
            cfg=cfg,
            prompt=current or "",
            checkpoint=checkpoint,
            workflow=workflow,
            thread=thread,
            locked=checkpoint_locked,
            private=private,
            ignore=ignore_memories,
            also=check,
        )
        memories = "\n\n".join(x for x in (memories, turn.text) if x)
        check = turn.check
    if images:
        visual, check = await pictures.attach(cfg, images, cap["vision"], check)
    attached = bool(images or reference_id)

    weights = _weights(current or "")
    # The same in the message: the history, the recipe, the image, then
    # the request and what is drawn at random for it.
    lines = [memories] if memories else []
    block = brief_mod.render(brief) if chat else ""
    if conversation or block:
        lines.append(_history(conversation, block))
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
            visual
            if chat or images
            else await visual_context(cfg, reference_id, cap["vision"])
        )
    asked = [f"Request: {text}"]
    if open_suggestion and current:
        asked.insert(0, REFINE_WRITTEN)
    gist = brief_mod.steer(brief) if chat else ""
    if gist:
        asked.append(gist)
    if not current and not attached and not open_suggestion:
        places = sparks(g)
        if places:
            asked.append(SPARKS + ", ".join(places))
        look = [] if picked else look_sparks(g)
        if look:
            asked.append(LOOK_SPARKS + ", ".join(look))
    content.append({"type": "text", "text": "\n\n".join(asked)})
    started = time.time()
    n = max(1, min(4, variants))
    temps = [0.7] if n == 1 else [0.9] * n
    # What the message adds to the brief, read beside the drafts.
    capturing = (
        brief_mod.Capture(cfg, text, brief)
        if chat and capture and not private
        else None
    )
    guard = client.before_send.set(check)
    try:
        results = await _some(
            [
                _drafted(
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
        if capturing:
            update = await capturing.update()
            rules = brief_mod.Rules(brief, update, text)
            for v in results:
                _held_to(v, rules, g, [n["text"] for n in update.get("keep") or []])
                if update:
                    v["brief"] = update
    finally:
        client.before_send.reset(guard)
        if capturing:
            capturing.cancel()
    if shown:
        # A model asked for tests says it ran them: the app's words instead.
        for v in results:
            v["reply"] = shown
    result = {
        "model": cap["model"],
        "secs": round(time.time() - started, 1),
        **_short(results, n, chat),
        **({"used_memories": memory.used_ids(recalled)} if recalled else {}),
    }
    return turn.add_to(result) if turn else result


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
        want = set(brief_mod.content(text))
        if any(want <= brief_mod.tag_words(t["tag"]) for t in terms):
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


async def _drafted(index: int, call):
    """``call`` as draft ``index`` (0-based): its lookups say which."""
    progress.draft(index)
    return await call


async def _some(calls: list) -> list:
    """Each variant that came back, a failed one left out; the first
    failure when none did."""
    return _kept(await asyncio.gather(*calls, return_exceptions=True))


def _short(variants: list[dict[str, Any]], asked: int, chat: bool) -> dict[str, Any]:
    """The answer's variants, saying how many of the ``asked`` failed
    (``failed``), and in a chat beside what each looked up."""
    failed = asked - len(variants)
    if failed <= 0:
        return {"variants": variants}
    if chat:
        did = f"Only {len(variants)} of {asked} options came back"
        for v in variants:
            v["calls"] = [*v.get("calls", []), {"did": did, "got": ""}]
    return {"variants": variants, "failed": failed}


async def _proposals(run, n: int) -> tuple[list, int]:
    """``n`` edit proposals, the first on its own: one that asks for a
    character slot is the answer (the recommender ranks the picks), which
    the others would only repeat. With how many were asked for."""
    (head,) = await asyncio.gather(_drafted(0, run()), return_exceptions=True)
    if n == 1 or (isinstance(head, dict) and "slot" in head):
        return _kept([head]), 1
    rest = await asyncio.gather(
        *(_drafted(i, run()) for i in range(1, n)), return_exceptions=True
    )
    return _kept([head, *rest]), n


def _kept(got: list) -> list:
    """The results of :func:`asyncio.gather` that came back, a failed one
    left out; the first failure when none did."""
    for r in got:
        if isinstance(r, BaseException) and not isinstance(r, Exception):
            raise r  # cancelled: never swallowed
    ok = [r for r in got if not isinstance(r, BaseException)]
    if not ok:
        raise got[0]
    if len(ok) < len(got):
        log.warning("%d of %d variants failed", len(got) - len(ok), len(got))
    return ok


#: Tags for how many people are in the image, filed with framing.
_COUNT = re.compile(r"(?:\d\+?|multiple_)(?:girl|boy|other)s?|solo")
_ONE = re.compile(r"1(?:girl|boy|other)")


def _same_kind(before: str, after: str, tags: Sequence[str]) -> bool:
    """Whether ``after`` may replace ``before`` in a prompt of ``tags``: a
    count of people only by another, and the only person not by ``solo``; a
    framing tag only by another; otherwise unless both have a facet and they
    differ."""
    old, new = canonical_name(before), canonical_name(after)
    if _COUNT.fullmatch(old) or _COUNT.fullmatch(new):
        if not (_COUNT.fullmatch(old) and _COUNT.fullmatch(new)):
            return False
        others = {canonical_name(t) for t in tags} - {old, "solo"}
        return not (
            new == "solo"
            and _ONE.fullmatch(old)
            and not any(_COUNT.fullmatch(t) for t in others)
        )
    a, b = attire.facet_of(before), attire.facet_of(after)
    if a == "framing":
        return b == "framing"
    return a is None or b is None or a == b


def unknown_tags(changes: Any, g: Grounding) -> list[str]:
    """The tags in proposed changes the grounding can't place, in order."""
    out: list[str] = []
    for change in changes if isinstance(changes, list) else []:
        after = change.get("after") if isinstance(change, dict) else change
        if not isinstance(after, str):
            continue
        for name, kind, _ in prompt_pieces(after):
            if (
                kind == "tag"
                and name not in out
                and g.status(name)["status"] == "unknown"
            ):
                out.append(name)
    return out


def _asked(out: dict[str, Any]) -> list:
    """Every tag change and negative tag one edit answer proposes."""
    changes, negative = out.get("changes"), out.get("negative_add")
    return [
        *(changes if isinstance(changes, list) else []),
        *(negative if isinstance(negative, list) else []),
    ]


def _words(text: str) -> set[str]:
    """Lowercase words with their singular too, so ``ribbons`` finds
    ``hair_ribbon``."""
    words = set(re.findall(r"[a-z0-9]+", text.lower()))
    for w in list(words):
        if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
            words.add(w[:-1])
            if w.endswith("es"):
                words.add(w[:-2])
    return words


def tag_options(g: Grounding, queries: list[str]) -> str:
    """Find usable alternatives, prioritizing shared words then post count."""
    words = _words(" ".join(queries[:8]))
    if not words:
        return ""
    hits = []
    for tag, (category, count) in g.danbooru.tags.items():
        if category != 0 or (count < MIN_POSTS and tag not in g.tagger):
            continue
        overlap = words.intersection(re.split(r"[_-]", tag))
        if overlap and sensitivity_filter.allowed(tag) and not g.boilerplate(tag):
            hits.append((len(overlap), count, tag, overlap))
    hits.sort(key=lambda h: (-h[0], -h[1], h[2]))
    # Keep a common noun from crowding out less frequent modifiers.
    result = {}
    for word in sorted(words)[:16]:
        matching = [h for h in hits if word in h[3]]
        for _, count, tag, _ in matching[:8]:
            result[tag] = count
    return ", ".join(f"{tag} ({count})" for tag, count in result.items())


# Visual directions whose usual wording has little overlap with tag names.
_RECOVERY_TERMS = {
    "candid": ("walking", "mid_step", "looking_to_the_side", "looking_back"),
    "looking_away": ("looking_to_the_side", "looking_back", "looking_down"),
}


def _recovery_options(g: Grounding, tag: str) -> list[str]:
    if "people" in _words(tag):
        # A background or blur tag alone cannot carry the requested subject.
        candidates = ("people", "crowd")
    else:
        related = _RECOVERY_TERMS.get(tag, ())
        lexical = (item.split(" (", 1)[0] for item in tag_options(g, [tag]).split(", "))
        candidates = (*related, *lexical)
    return [
        name
        for name in dict.fromkeys(candidates)
        if name
        and g.status(name)["status"] == "known"
        and sensitivity_filter.allowed(name)
        and not g.boilerplate(name)
    ][:12]


EDIT_SCHEMA = {
    "type": "object",
    "properties": {
        "changes": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "before": {"type": "string"},
                    "after": {"type": "string"},
                },
                "required": ["before", "after"],
                "additionalProperties": False,
            },
        },
        "search": {"type": "array", "items": {"type": "string"}},
        "reason": {"type": "string"},
        "negative_add": {"type": "array", "items": {"type": "string"}},
        "recommend_slot": {"type": "integer"},
        "cast_changes": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"slot": {"type": "integer"}, "name": {"type": "string"}},
                "required": ["slot", "name"],
                "additionalProperties": False,
            },
        },
    },
    "required": [
        "changes",
        "cast_changes",
        "recommend_slot",
        "search",
        "reason",
        "negative_add",
    ],
    "additionalProperties": False,
}


#: The standing edit rules: priorities, the operations (one per answer
#: field), grounding. What only some requests need (an attached image, a
#: scene to build, a lookup's results) is said beside the request.
EDIT_RULES = (
    "You edit a Stable Diffusion prompt of Danbooru tags for anime checkpoints.\n"
    "Priorities: do what the request asks, every part of it; keep everything else. "
    "Read-only layers and locked tags stay as they are.\n"
    "Answer fields (empty when unused):\n"
    "- changes: before is one exact editable tag, or empty to add; after is one real "
    "Danbooru tag, lowercase with underscores, or empty to remove. A swap is one "
    "change; each added tag is its own change; leave unchanged tags out.\n"
    "- negative_add: tags for specific unwanted things that showed up or were named, "
    "never the intended subject. When something a read-only layer asks for came out "
    "wrong (the Character layer's hair came out red), the wrong result goes here (red_hair).\n"
    "- cast_changes: named characters only. {slot, name} puts the name, as the user "
    "wrote it, in that 1-based slot (with one character, 'change to NAME' is slot 1); "
    "slot 0 adds one; an empty name removes the slot. A style or colour reference is "
    "no cast change.\n"
    "- recommend_slot: when asked to suggest, choose or find a character, the 1-based "
    "slot to fill (1 for an empty cast); changes and cast_changes then stay empty unless "
    "scene edits are asked too. 0 otherwise, a named character included.\n"
    "- search: words to look up when unsure of a tag (a complaint about a result, a "
    "misread tag): the problem tag and concrete garment, shape or object words.\n"
    "- reason: one short sentence, assumptions stated: for a complaint, the likely "
    "cause and the fix; for a part you can't do, which and why. Empty for a plain edit.\n"
    "Requests: a specific change is minimal. An open one (a different pose, a new "
    "background) picks one concrete option that suits the scene and replaces the tags "
    "it conflicts with. A complaint is a request to diagnose and fix it, with familiar "
    "visual tags in place of ambiguous ones. BG means background.\n"
    "Grounding: only real Danbooru tags. Character names never go in changes, and "
    "identity or outfit tags never change to fake a cast change. Speak of an image "
    "only when one is attached."
)
#: Beside a request to build out the scene (or parts of it).
BUILD = (
    "If the request builds out the scene (or parts of it), that is not a minimal edit: "
    "first picture one image that suits the character and the request, a place and a "
    "moment where what they do, the shot and the light follow from each other, then "
    "write the tags that show it. A part the picture doesn't need stays empty; never "
    "add a tag only because a part has none."
)
#: Beside a request with an image attached.
COMPARE = (
    "Compare the attached image with the request. A literal symbol that shows but "
    "wasn't meant goes in negative_add."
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
#: The edit path has no tools: a library search is asked for in the answer,
#: run, and its results given back for the next one.
EDIT_LIBRARY = (
    "To search their library, set find_images to the search and leave reply empty: it "
    "runs and you answer again with what it found. find_images is {} when you don't "
    "search. A character, their images or what does well in the library is a "
    "find_images search (character:name); search only looks up tag names. Never say "
    "you found or show images before a search has run."
)
#: After a library search: what came back and what to do with it.
LIBRARY_FOLLOW = (
    "Library search results: {result}. Put the ids you mean in show and say in reply "
    "what you found. Asked what works or scores best, read patterns: name the concrete "
    "things their top-rated images show more often (a setting, a pose, an outfit, "
    "framing) and less often, then suggest one scene built on them, as changes when "
    "there is a prompt to change. Say so when too few are rated to tell."
)
LIBRARY_FAILED = (
    "Library search failed: {error}. Fix the query and set find_images again, or "
    "answer without it."
)
#: After a tag lookup.
LOOKUP_FOLLOW = (
    "Existing tags and their local post counts: {counts}. "
    "Rare or unlisted does not mean nonexistent. "
    "Local tag lookup (post counts, not model guarantees): {lookup}. "
    "Now propose a concrete fix using these tags. Prefer widely used components over "
    "obscure compounds. Preserve the core object or garment when replacing a compound "
    "with a modifier. Keep unrelated tags. Explain the fix or what needs clarification "
    "in reason{also}."
)
REPEATED = "You already ran that {what}; its results are above."
#: Tool rounds (library searches and tag lookups) one edit answer may take.
ROUNDS = 3
#: A term in the gallery's query language ("character:hu_tao_(genshin_impact)").
_LIBRARY_TERM = re.compile(r"^[a-z-]+:\S")


def _library_terms(out: dict[str, Any]) -> dict[str, Any] | None:
    """A library search the answer put in ``search`` (a tag lookup) by
    mistake, taken out of it: its query-language terms, best first."""
    search = out.get("search")
    if not isinstance(search, list):
        return None
    terms = [q for q in search if isinstance(q, str) and _LIBRARY_TERM.match(q.strip())]
    if not terms:
        return None
    out["search"] = [q for q in search if q not in terms]
    return {"query": " OR ".join(q.strip() for q in terms), "sort": "best"}


CHAT_EDIT_SCHEMA = {
    **EDIT_SCHEMA,
    # find_images first and required: the search is decided before a reply
    # is written, so a reply can't speak of images no search found.
    "properties": {
        "find_images": library.FIELD,
        "reply": {"type": "string"},
        **EDIT_SCHEMA["properties"],
        "show": {"type": "array", "items": {"type": "string"}, "maxItems": 6},
    },
    "required": ["find_images", "reply", *EDIT_SCHEMA["required"]],
}


def _opened(schema: dict[str, Any]) -> dict[str, Any]:
    """An edit's ``schema`` over an open suggestion: whether to keep it is
    decided before the changes are written."""
    return {
        **schema,
        "properties": {START_OVER: {"type": "boolean"}, **schema["properties"]},
        "required": [START_OVER, *schema["required"]],
    }


EDIT_HINT = (
    '"changes":[{"before":"...","after":"..."}],"cast_changes":[],'
    '"recommend_slot":0,"search":[],"negative_add":[],"reason":""}'
)


#: The scene's parts an edit is told are missing, as "Tags by part" names them.
SCENE_PARTS = {
    "pose": "pose & action",
    "framing": "framing",
    "background": "background",
    "lighting": "lighting",
}


def missing_parts(g: Grounding, tags: list[str], layers: str) -> list[str]:
    """The scene parts (:data:`SCENE_PARTS`) neither the editable tags nor
    the read-only layers (``"Label: tag, tag"`` lines) have a tag for."""
    named = [*tags]
    for line in layers.splitlines():
        named.extend(x.strip() for x in line.partition(":")[2].split(","))
    have = {g.section(t) for t in named if t}
    return [k for k in SCENE_PARTS if k not in have]


def _edit_messages(
    recipe: str,
    asked: list[str],
    visual: list[dict[str, Any]],
    note: str,
    chat: bool,
) -> list[dict[str, Any]]:
    """The system rules and the request, for an edit's first answer. In the
    message what changes least comes first (a provider reuses the prefix):
    the history and recipe, then the attached image, then the request and
    its notes (``asked``)."""
    system = "\n\n".join(
        [
            EDIT_RULES,
            *([CHAT, EDIT_LIBRARY, brief_mod.INSTRUCTIONS] if chat else []),
            *([note] if note else []),
        ]
    )
    request = "\n".join(asked)
    content: str | list[dict[str, Any]] = (
        [{"type": "text", "text": recipe}, *visual, {"type": "text", "text": request}]
        if visual
        else recipe + "\n" + request
    )
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": content},
    ]


def _varied(facet: str, changes: list[dict[str, str]]) -> str:
    """What an open-ended edit's option changes, for the chat: "A different
    pose: sitting, hands on lap."."""
    new = [display_tag(c["after"]) for c in changes if c["after"]]
    reply = f"A different {facet}: {', '.join(new)}." if new else ""
    return reply if sensitivity_filter.text_allowed(reply) else ""


def _direct_edit(text: str) -> bool:
    """Commands, including corrections following a sentence. Advice is not a command."""
    return bool(
        re.search(
            r"(?:^|[.!;?]\s+)(?:(?:and|also|then|now|please|let['’]s|can you|could you),? )*"
            r"(?:add|remove|replace|swap|change|set|include|drop|apply)\s+",
            text.strip(),
            re.I,
        )
    )


def _trace(lines: list[str], label: str, value: Any) -> None:
    """Bound the client-side diagnostic and never include messages or images."""
    if len(lines) >= 40:
        return
    raw = json.dumps(value, ensure_ascii=False) if not isinstance(value, str) else value
    lines.append(
        label
        + " · "
        + (raw[:500] if sensitivity_filter.text_allowed(raw) else "[hidden]")
    )


def _pending(asked: list, tags: list[str]) -> set[str]:
    """The tags an answer's changes add that the prompt doesn't have yet."""
    return {
        name
        for c in asked
        if isinstance(c, dict) and isinstance(c.get("after"), str)
        for name, kind, _ in prompt_pieces(c["after"])
        if kind == "tag" and name not in tags
    }


def _rebased(out: dict[str, Any], earlier: set[str], tags: list[str]) -> set[str]:
    """``out``'s changes that edit a tag an earlier round only proposed
    (in ``earlier``, not in ``tags``) made additions, in place: the tags
    they named. So is a weight set on one: it isn't there to come out weak."""
    changes = out.get("changes")
    hit: set[str] = set()
    ops = out.get(weights.KEY)
    for op in [*ops] if isinstance(ops, list) else []:
        tag = str(op.get("tag") or "").strip() if isinstance(op, dict) else ""
        if tag in earlier and tag not in tags:
            ops.remove(op)
            if isinstance(changes, list) and tag not in _pending(changes, tags):
                changes.append({"before": "", "after": tag})
    for c in changes if isinstance(changes, list) else []:
        before = c.get("before") if isinstance(c, dict) else None
        if (
            isinstance(before, str)
            and before.strip() in earlier
            and before.strip() not in tags
        ):
            hit.add(before.strip())
            c["before"] = ""
    return hit


#: Wording that promises what an edit does ("this should", "it'll").
_EFFECT = re.compile(
    r"\b(?:should|will|would|help\w*|make[sd]?|making)\b|['’]ll\b", re.I
)

#: A sentence that says an edit was made or is on its way.
_CLAIM = re.compile(
    r"\b(?:i|we)(?:'ve|’ve| have|'ll|’ll| will)?\s+(?:also\s+|just\s+|now\s+)?"
    r"(?:add|remov|replac|swap|chang|includ|introduc|put|set|switch|brought|bring|"
    r"incorporat|insert|drop|exclud|us(?:e|ed|ing)\b)\w*"
    r"|^(?:added|removed|replaced|swapped|changed|included|introduced|excluded)\b",
    re.I,
)


#: A sentence that says the change is done, a return to an earlier recipe
#: included ("I've reverted the prompt", "we're back to the baseline"): the
#: past or perfect only, never what could be done ("I add").
_DONE = re.compile(
    r"\bI(?:['’]ve| have)?\s+(?:also\s+|just\s+|now\s+|already\s+)?"
    r"(?:reverted|restored|rolled|went back|gone back|returned|added|removed|replaced|"
    r"swapped|switched|updated|adjusted|undid|undone|reset)\b"
    r"|\b(?:we['’]re|we are|it['’]s|you['’]re)\s+(?:now\s+)?back\s+(?:to|at|on)\b"
    r"|^(?:reverted|restored|rolled back)\b",
    re.I,
)


#: One that promises it: true only beside the edits that do it.
_PROMISED = re.compile(
    r"\bI(?:['’]ll| will|['’]m going to| am going to)\s+(?:also\s+|just\s+|now\s+)?"
    r"(?:revert|restore|undo|roll back|go back|bring|put|return|reset|add|remove|"
    r"replace|swap|change|switch|update|adjust)\b",
    re.I,
)


#: What just before the subject makes it a question, an offer or a
#: condition: "should I add", "what if I swapped", "how about we add".
_OPEN = re.compile(
    r"\b(?:should|shall|can|could|would|will|may|might|must|do|does|did|have|had|"
    r"if|whether|unless|until|once|when|before|after|about|suppose)\s+$",
    re.I,
)
#: A claim of what is already done, or only of what could be.
_PRESENT = re.compile(
    r"(?:i|we)(?:['’]ll| will)?\s+(?:also\s+|just\s+|now\s+)?"
    r"(?:add|remove|replace|swap|change|include|introduce|put|set|switch|bring|"
    r"incorporate|insert|drop|exclude|use)$",
    re.I,
)


def _states(pattern: re.Pattern[str], sentence: str) -> bool:
    """Whether ``sentence`` states what ``pattern`` finds, rather than asks,
    offers or supposes it. A question still states what its own words say
    is done ("I've added fog, does that work?")."""
    asks = sentence.rstrip(" \"')*").endswith("?")
    return any(
        not _OPEN.search(sentence[: m.start()])
        and not (asks and _PRESENT.fullmatch(m[0]))
        for m in pattern.finditer(sentence)
    )


#: One that says so of a tag's weight, or that it is on its way.
_WEIGHED = re.compile(
    r"\bI(?:['’]ve| have|['’]ll| will)?\s+(?:also\s+|just\s+|now\s+)?(?:increas|rais|"
    r"boost|strengthen|lower|reduc|decreas|weaken|set|put|turn|bump|ton(?:e|ing)|push|"
    r"dial|crank|reset|brought|bring)\w*"
    r"|^(?:increased|raised|boosted|lowered|reduced|reset)\b",
    re.I,
)


def _says_done(reply: str, pattern: re.Pattern[str] = _DONE) -> bool:
    return any(_states(pattern, x) for x in re.split(r"(?<=[.!?])\s+", reply.strip()))


class _EditGrounding:
    """The tag lists, a character found only by leaving out its ``_(series)``
    not taken from a plain word: ``misty`` weather isn't ``misty_(pokemon)``.
    It is when the message names it in full or as a character, or it is in the
    cast. An adjective no list has is the tag the message used: ``rainy``
    after "add rain" is ``rain``."""

    def __init__(self, g: Grounding, text: str, cast: list[str]):
        self._g, self._text, self._cast = g, text, set(cast)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._g, name)

    def status(self, name: str) -> dict[str, Any]:
        status = self._g.status(name)
        tag = status["tag"]
        if status["status"] == "unknown" and (noun := self._said(tag)):
            return {**noun, "from": tag}
        bare, qualifier, _ = tag.partition("_(")
        if not qualifier or tag == canonical_name(name):
            return status
        info = self._g.danbooru.tags.get(tag)
        if tag not in self._g.characters and (not info or info[0] != 4):
            return status
        named = re.escape(bare).replace("_", r"[ _]+")
        role = r"(?:characters?|cast|protagonist|hero(?:ine)?)"
        cast_request = re.search(
            rf"\b(?:{role}\s+(?:(?:named|called)\s+)?{named}"
            rf"|{named}\s+(?:as|to|in|from)\s+(?:the\s+)?{role})\b",
            self._text,
            re.I,
        )
        if tag in self._cast or _mentions(self._text, tag) or cast_request:
            return status
        tag = canonical_name(name)
        return {
            "tag": tag,
            "status": "library" if tag in self._g.library else "unknown",
        }

    def _said(self, tag: str) -> dict[str, Any] | None:
        """The known tag of the message ``tag`` is the adjective of."""
        for word in set(re.findall(r"[a-z]{3,}", self._text.lower())):
            if tag in (f"{word}y", f"{word}{word[-1]}y"):
                noun = self._g.status(word)
                if noun["status"] != "unknown":
                    return noun
        return None


def _mentions(sentence: str, tag: str) -> bool:
    words = brief_mod.tag_words(tag)
    return bool(words) and words <= set(brief_mod.content(sentence))


def _listed(names: list[str], most: int = 4) -> str:
    """``fog, rain and dusk``, or ``fog, rain, dusk and 5 more``. Pure."""
    if len(names) > most:
        names = [*names[: most - 1], f"{len(names) - most + 1} more"]
    return " and ".join(x for x in (", ".join(names[:-1]), names[-1]) if x)


def suggested(changes: list[dict[str, str]], negative: list[dict[str, str]]) -> str:
    """The reply from the validated edits alone, for when the model's own
    words can't be trusted to match them; "" when there are none. Pure."""
    show = display_tag
    groups = {
        "add": [show(c["after"]) for c in changes if not c["before"]],
        "swap": [
            f"{show(c['before'])} for {show(c['after'])}"
            for c in changes
            if c["before"] and c["after"] and not weights.of(c)
        ],
        "set": [w for c in [*changes, *negative] if (w := weights.of(c))],
        "take out": [show(c["before"]) for c in changes if not c["after"]],
        "keep out": [show(c["after"]) for c in negative if not c["before"]],
    }
    said = [f"{verb} {_listed(names)}" for verb, names in groups.items() if names]
    return "I'd " + ", and ".join(said) + "." if said else ""


def reconciled(
    reply: str,
    proposed: list[str],
    kept: list[dict[str, str]],
    negative: list[dict[str, str]],
    held: dict[str, str],
    cast_changed: bool = False,
    nothing: str = "Nothing was changed.",
    spelled: dict[str, set[str]] | None = None,
    failed: bool = False,
) -> str:
    """The reply made to agree with what survived: a sentence about a
    ``proposed`` tag that didn't survive goes (unless it is about one that
    did too), and so does one that claims an edit when none survived, or
    one claiming an edit unrelated to every surviving one. Why ``held``
    tags (tag: why) were left out is said after it: always for the brief,
    else when the reply spoke of them. ``spelled``: the names the model
    used for a tag validation read as another (``street_light`` for
    lamppost), which speak of it too. ``failed``: edits were proposed and
    none survived: the reply leads with ``nothing`` and keeps only its
    questions, whatever its wording claims."""
    surviving = {c["after"] for c in [*kept, *negative] if c.get("after")}
    touched = surviving | {c["before"] for c in kept if c.get("before")}
    # A tag as the reply may name it: its own spelling or the model's.
    named = touched | {n for t in touched for n in (spelled or {}).get(t, ())}

    def covered(t: str) -> bool:
        """A surviving tag carries the gist of ``t`` (neon_sign for an
        unknown dim_neon_signs)."""
        mine = brief_mod.tag_words(t)
        return any(
            brief_mod.tag_words(s) and brief_mod.tag_words(s) <= mine for s in surviving
        )

    gone = [t for t in dict.fromkeys(proposed) if t not in surviving and not covered(t)]
    words = set().union(*(brief_mod.tag_words(t) for t in named)) if named else set()
    any_edit = bool(touched) or cast_changed
    sentences = [x for x in re.split(r"(?<=[.!?])\s+", reply.strip()) if x]
    out = []
    false_claim = False
    for sentence in sentences:
        about_gone = any(_mentions(sentence, t) for t in gone)
        about_kept = any(_mentions(sentence, t) for t in named)
        claim = _states(_CLAIM, sentence)
        # Nothing changed, and it says a change is done: the reply leads
        # with the truth, so what follows can't pass for it.
        if not any_edit and (_states(_DONE, sentence) or _states(_PROMISED, sentence)):
            false_claim = True
            continue
        # A claim about a tag that didn't survive goes, whatever else it
        # names; another sentence only when it names nothing that survived.
        if about_gone and (claim or not about_kept):
            continue
        if claim and not any_edit:
            continue
        if (
            claim
            and touched
            and not cast_changed
            and not words & set(brief_mod.content(sentence))
        ):
            continue
        out.append(sentence)
    # Why each was left out: always for the brief or when nothing
    # survived, else when the reply spoke of it.
    said = [
        f"{display_tag(t)} ({why})"
        for t, why in held.items()
        if why.startswith("the brief")
        or (t in gone and ((failed and not any_edit) or _mentions(reply, t)))
    ]
    if failed and not any_edit:
        # Its questions and what it sees stay; a sentence promising what
        # the edits would do goes with them.
        out = [
            nothing,
            *(x for x in out if x.rstrip().endswith("?") or not _EFFECT.search(x)),
        ]
    elif false_claim and out and not gone:
        out = [nothing, *out]
    text = " ".join(out)
    if not text and (len(out) < len(sentences) or gone or held):
        # Nothing of the reply is left: what survived speaks for itself.
        text = "Here is what I'd change." if any_edit else nothing
    if said:
        text += " Left out: " + ", ".join(said) + "."
    return text.strip()


def _raw_edits(out: dict) -> dict:
    return {
        key: out[key]
        for key in (
            START_OVER,
            "changes",
            weights.KEY,
            "negative_add",
            "cast_changes",
            "recommend_slot",
        )
        if out.get(key)
    }


#: What of a step's answer can't be used, with why (:class:`RunStep`).
TURNED_DOWN = "turned_down"


@dataclass
class _Edit:
    """One edit request, as each of its proposals reads it."""

    cfg: Any
    g: Grounding
    text: str
    tags: list[str]
    characters: list[str]
    negative_tags: list[str]
    reference_id: str | None
    chat: bool
    messages: list[dict[str, Any]]
    temperature: float
    #: The brief's keep and avoid entries the edits are held to (awaited
    #: once the answer is in: the message's own additions come in beside it).
    rules: Callable[[], Awaitable[brief_mod.Rules | None]] | None = None
    #: The suggestion the message is sent over: ``tags`` has it taken.
    open: OpenSuggestion | None = None
    #: The answer wants none of it: ``tags`` is the user's own draft.
    scratch: bool = False
    #: The message is about how strongly a tag comes out.
    strength: weights.Strength | None = None
    #: The step of a run it is, and the weights such a step can set, whatever
    #: the goal is about.
    step: RunStep | None = None
    scale: weights.Strength | None = None
    #: What its answers proposed, as ``(side, change)``, and what of it
    #: ("heavy fog", with fog there) is a weight: ``(said, operation)``.
    returned: list[tuple[str, dict[str, str]]] = field(default_factory=list)
    meant: list[tuple[str, dict[str, Any]]] = field(default_factory=list)

    def _meant(self, side: str, name: str) -> dict[str, Any] | None:
        """The weight step ``name`` asks for: a tag that is there, said to be
        heavy or light, when that is no tag of its own."""
        if not self.scale or self.scale.unread.get(side):
            return None
        there = self.scale.weights(side)
        found = weights.intensified(name, there)
        if found is None:
            return None
        status = self.g.status(name)
        own = status["status"] in ("known", "library")
        if own or (status["status"] == "fixed" and status["tag"] not in there):
            return None
        return {"tag": found[0], "in": side, "to": found[1], "number": 0}

    def _read_step(self, out: dict[str, Any]) -> dict[str, Any]:
        """A step's answer with what means a weight taken out of its changes
        and put in ``meant``."""

        def rest(side: str, change: dict[str, str]) -> dict[str, str] | None:
            names = [n for n, _, _ in prompt_pieces(change["after"])]
            ops = {n: op for n in names if (op := self._meant(side, n))}
            if not ops:
                self.returned.append((side, change))
                return change
            for name, op in ops.items():
                if all(op != had for _, had in self.meant):
                    self.meant.append((name, op))
            stay = {op["tag"] for op in ops.values()}
            others = [n for n in names if n not in ops and n not in stay]
            if not others:
                return None
            source = (
                "" if _as_in(change["before"], list(stay)) in stay else change["before"]
            )
            return rest(side, {"before": source, "after": ", ".join(others)})

        out = {**out}
        for side, key in (("prompt", "changes"), ("negative", "negative_add")):
            kept = []
            for c in out.get(key) if isinstance(out.get(key), list) else []:
                change = c if side == "prompt" else {"before": "", "after": c}
                if not isinstance(change, dict) or not all(
                    isinstance(change.get(k), str) for k in ("before", "after")
                ):
                    continue
                change = {k: change[k].strip() for k in ("before", "after")}
                if left := rest(side, change):
                    kept.append(left if side == "prompt" else left["after"])
            out[key] = kept
        return out

    def _turned_down(
        self, landed: list[dict[str, str]], held: dict[str, str]
    ) -> list[tuple[str, str]]:
        """What of a step's answers can't be used, and why, in words for the
        model."""
        had = {canonical_name(c["after"] or c["before"]) for c in landed}
        there = {"prompt": self.tags, "negative": [*self.negative_tags, *self.tags]}
        out: dict[str, str] = {}
        for side, c in self.returned:
            before, after = c["before"], c["after"]
            for name in [n for n, _, _ in prompt_pieces(after or before)] or [
                after or before
            ]:
                tag = self.g.status(name)["tag"]
                said = (
                    f"{display_tag(before)} -> {display_tag(name)}"
                    if before and after
                    else f"+{display_tag(name)}"
                    if after
                    else f"-{display_tag(name)}"
                )
                if not said[1:] or tag in had or canonical_name(name) in had:
                    continue
                if after and self.g.status(name)["status"] == "unknown":
                    why = "it is not a tag the app knows"
                elif why := held.get(tag) or held.get(name) or "":
                    pass
                elif after and tag in there[side]:
                    why = "it is there already"
                    if tag != canonical_name(name):
                        why = f"it means {display_tag(tag)}, which is there already"
                elif before and self.tags.count(_as_in(before, self.tags)) != 1:
                    why = f"{display_tag(before)} is not a tag that can be changed"
                else:
                    why = "it doesn't fit the prompt"
                if sensitivity_filter.text_allowed(f"{said} {why}"):
                    out.setdefault(said, why)
        return list(out.items())[:6]

    async def ask(self, messages: list) -> dict[str, Any]:
        if self.step and self.step.idea is not None:
            self.meant += [(op["tag"], op) for op in self.step.weighs]
            return self._read_step(self.step.idea)
        schema = CHAT_EDIT_SCHEMA if self.chat else EDIT_SCHEMA
        if self.strength:
            schema = weights.opened(schema)
        out = await client.chat_json(
            self.cfg,
            messages,
            schema=_opened(schema) if self.open else schema,
            name="edit_prompt",
            hint=("{" + f'"{START_OVER}":false,' if self.open else "{")
            + ('"find_images":{},"reply":"...","show":[],' if self.chat else "")
            + (weights.HINT if self.strength else "")
            + EDIT_HINT,
            temperature=self.temperature,
        )
        if not self.strength:
            out.pop(weights.KEY, None)
        if self.open and "changes" in out:
            out["changes"] = self.open.brought_back(out.get("changes"), self.tags)
        return self._read_step(out) if self.step else out

    async def proposal(self) -> dict[str, Any]:
        """One proposal: the answer after the library searches and tag
        lookups it asks for (or a closer look it needs, :meth:`_retry`), in
        one bounded loop that carries the whole transcript, then the checked
        result."""
        msgs = [*self.messages]
        out = await self.ask(msgs)
        g = self.g
        session = Session(lookup=lambda queries: tag_options(g, queries))
        found = session.found
        show = self._show(out, found, [])
        first: list = []
        first_negative: list = []
        trace: list[str] = []
        direct = self.chat and _direct_edit(self.text)
        read_only = self.chat and bool(
            re.search(
                r"(?:^|[.!?]\s+)(?:please )?(?:don['’]t|do not)\s+"
                r"(?:change|edit|modify)\s+anything(?: yet)?[.!]?$",
                self.text.strip(),
                re.I,
            )
        )
        repaired = corrected = restarted = False
        closer = looked = False
        asked = _asked(out)
        for left in range(ROUNDS, 0, -1):
            if self.chat:
                _trace(
                    trace,
                    f"Response {ROUNDS - left + 1}",
                    _raw_edits(out) or "No edits returned",
                )
            if self.meant and not _asked(out):
                # A weight is all it wants: nothing to look up or put right.
                break
            notes: list[str] = []
            fresh = False
            wanted = self._library(out)
            queries = self._queries(out)
            empty = (
                not read_only
                and not (repaired or corrected)
                and not wanted
                and not queries
                and not _raw_edits(out)
                and not show
            )
            if empty and direct:
                repaired = fresh = True
                notes.append(
                    "The request asks for an edit but your response had no operations. "
                    "Check every requested item against the editable recipe. Return the operations "
                    "in the structured fields. If nothing can change, explain why without claiming success."
                )
                _trace(trace, "Retry", "Explicit edit request received no operations")
            elif (
                out.get(START_OVER) is True
                and not (restarted or read_only or wanted or queries)
                and not _asked(out)
                and not out.get(weights.KEY)
                and not self._settled(out)
            ):
                restarted = fresh = True
                notes.append(
                    f"You set {START_OVER}, so none of the suggestion is left, and returned "
                    "nothing in its place. If the request says what it wants now, return "
                    "that as changes, the main subject first. If it only rejects the "
                    "suggestion, answer the same again."
                )
                _trace(trace, "Retry", "Started over with nothing in its place")
            elif (
                empty
                and self.chat
                and (
                    _says_done(_reply(out))
                    or _says_done(_reply(out), _PROMISED)
                    or (self.strength and _says_done(_reply(out), _WEIGHED))
                )
            ):
                corrected = fresh = True
                notes.append(
                    "Your reply says a change was made but your response had no operations, so "
                    "nothing changed. If the request asks for that change, return its operations "
                    "in the structured fields. If it doesn't, answer again without claiming one."
                )
                _trace(trace, "Retry", "The reply claimed a change it did not return")
            elif (
                not wanted
                and not queries
                and not closer
                and not read_only
                and not self._settled(out)
                and not unknown_tags(_asked(out), g)
            ):
                run, _ = self._from_scratch(out)
                queries, first, first_negative = run._retry(out, found)
                closer = bool(queries)
            if wanted:
                result = await session.call("find_images", wanted)
                notes.append(self._found_note(result))
                fresh = fresh or not result.get("repeated")
            if queries:
                result = await session.call("lookup_tags", {"queries": queries})
                notes.append(self._looked_note(result))
                if not result.get("repeated"):
                    fresh = looked = True
            if not notes:
                break
            last = left == 1 or not fresh
            msgs = [
                *msgs,
                {"role": "assistant", "content": json.dumps(out)},
                {"role": "user", "content": "\n\n".join([*notes, self._next(last)])},
            ]
            earlier = _pending(_asked(out), self.tags)
            out = await self.ask(msgs)
            # A later round may edit what an earlier one proposed: that
            # tag isn't in the prompt yet, so the edit is an addition.
            rebased = _rebased(out, earlier, self.tags)
            if rebased:
                first = [
                    c
                    for c in first
                    if not (isinstance(c, dict) and c.get("after") in rebased)
                ]
                if self.chat:
                    _trace(trace, "Rebased on an earlier proposal", sorted(rebased))
            asked = _asked(out)
            show = self._show(out, found, show)
            if last:
                if self.chat:
                    _trace(
                        trace, "Final response", _raw_edits(out) or "No edits returned"
                    )
                break
        if first:
            # What landed before the closer look stays, whatever came after.
            again = out.get("changes")
            out["changes"] = [*(again if isinstance(again, list) else []), *first]
            out["negative_add"] = [*(out.get("negative_add") or []), *first_negative]
        rules = await self.rules() if self.rules else None
        if read_only and _raw_edits(out):
            out = {
                **out,
                "changes": [],
                weights.KEY: [],
                "negative_add": [],
                "cast_changes": [],
                "recommend_slot": 0,
                "reason": "",
            }
            out.pop(START_OVER, None)
            asked = []
            _trace(trace, "Edits held", "The user asked to leave the recipe alone")
        run, scratch = self._from_scratch(out)
        recovery = (
            not read_only
            and bool(unknown_tags(_asked(out), g))
            and not self._settled(out)
        )
        if recovery:
            out = await run._recover(out, msgs, rules, trace)
        # Found images it didn't point at are shown only for an answer that
        # changes nothing (a search was the answer).
        shown = _shown(
            {"show": show}, found, wrote=bool(_asked(out) or out.get(weights.KEY))
        )
        result = await run.finish(
            out,
            asked,
            shown,
            session.said(),
            looked,
            trace if self.chat else None,
            rules=rules,
            recovery=recovery,
        )
        if self.chat:
            if repaired and not _raw_edits(out) and not shown:
                result["reply"] = (
                    "The model returned no edits after a second request. Nothing was changed."
                )
            result["diagnostics"] = trace
        if scratch:
            # It asked for something else and none of it can be had: the
            # suggestion isn't dropped for nothing.
            landed = "slot" in result or any(
                (
                    result["changes"],
                    result["negative"],
                    result["characters"] != run.characters,
                )
            )
            wanted = _asked(out) or out.get(weights.KEY) or self._settled(out)
            result[START_OVER] = RESTARTED if landed or not wanted else REPLY
        return result

    def _from_scratch(self, out: dict[str, Any]) -> tuple[_Edit, bool]:
        """The request ``out`` is an answer to, and whether that is one for
        the user's own draft: it wants none of the open suggestion."""
        if not self.open or out.get(START_OVER) is not True:
            return self, False
        ops = out.get(weights.KEY)
        weighed = [
            {"before": op.get("tag")}
            for op in (ops if isinstance(ops, list) else [])
            if isinstance(op, dict)
        ]
        if self.open.edited_by(out.get("changes")) or self.open.edited_by(weighed):
            return self, False
        draft = self.open.draft
        return replace(
            self,
            tags=draft.tags,
            characters=draft.characters,
            negative_tags=draft.negative_tags,
            strength=self.strength and self.strength.on(draft),
            scratch=True,
        ), True

    def _settled(self, out: dict[str, Any]) -> bool:
        """An answer about the cast: no tag to look up."""
        return bool(out.get("recommend_slot") or out.get("cast_changes"))

    def _show(self, out: dict[str, Any], found: dict[str, Any], before: list) -> list:
        """The found ids the answer lists in show, else those of an earlier
        answer (``before``): a last round about tags may leave show out."""
        ids = out.get("show")
        ids = (
            [i for i in ids if isinstance(i, str) and i in found]
            if isinstance(ids, list)
            else []
        )
        return ids or before

    def _library(self, out: dict[str, Any]) -> dict[str, Any] | None:
        """The library search the answer asks for (a chat only): in
        find_images, else a query-language term put in search by mistake."""
        if not self.chat:
            return None
        wanted = out.get("find_images")
        if isinstance(wanted, dict) and any(
            v not in (None, "") for v in wanted.values()
        ):
            return wanted
        return _library_terms(out)

    def _queries(self, out: dict[str, Any]) -> list[str]:
        """The tag names the answer asks to look up (none for an answer about
        the cast; a query-language term is no tag name)."""
        if self._settled(out):
            return []
        return [
            q.strip()
            for q in out.get("search") or []
            if isinstance(q, str) and q.strip() and not _LIBRARY_TERM.match(q.strip())
        ]

    def _next(self, last: bool) -> str:
        """What the next answer is: final after the last round, else final
        unless a search failed or another would help."""
        none = "find_images {} and search []" if self.chat else "search []"
        if last:
            return f"No more searches: now the final answer, with {none}."
        return (
            f"Now the final answer, with {none}, or one more search or lookup if a "
            "search failed or you still need one."
        )

    def _found_note(self, result: dict[str, Any]) -> str:
        """What the model is told of a library search."""
        if result.get("repeated"):
            return REPEATED.format(what="search")
        if result.get("error"):
            return LIBRARY_FAILED.format(error=result["error"])
        return LIBRARY_FOLLOW.format(result=json.dumps(result))

    def _looked_note(self, result: dict[str, Any]) -> str:
        """What the model is told of a tag lookup."""
        if result.get("repeated"):
            return REPEATED.format(what="lookup")
        g = self.g
        counts = {t: g.danbooru.tags[t][1] for t in self.tags if t in g.danbooru.tags}
        return LOOKUP_FOLLOW.format(
            counts=counts,
            lookup=result.get("tags") or "no matches",
            also=" and reply" if self.chat else "",
        )

    async def _recover(self, out, messages, rules, trace):
        """Give the model one choice per rejected tag, with zero meaning skip."""
        g = self.g
        changes = out.get("changes") or []
        negative = out.get("negative_add") or []
        kept, _ = brief_mod.check(validated_changes(changes, self.tags, g), rules)
        menus = []
        for operation in [*changes, *negative]:
            positive = isinstance(operation, dict)
            before = operation.get("before") if positive else ""
            if not isinstance(before, str):
                continue
            before = before.strip()
            missing = unknown_tags([operation], g)
            for name in missing:
                if len(menus) >= 6 or not sensitivity_filter.text_allowed(name):
                    continue
                # Preserve the source of a replacement only for its first tag.
                after = operation["after"] if positive else operation
                parts = [tag for tag, kind, _ in prompt_pieces(after) if kind == "tag"]
                source = before if parts[0] == name and before not in parts else ""
                if source and (
                    not sensitivity_filter.text_allowed(source)
                    or self.tags.count(source) != 1
                    or any(c["before"] == source for c in kept)
                ):
                    continue
                existing = self.tags if positive else [*self.tags, *self.negative_tags]
                section = g.section(source) if source else None
                options = []
                for tag in await asyncio.to_thread(_recovery_options, g, name):
                    if tag in existing:
                        continue
                    replace = (
                        source
                        and section not in {"other", "unknown", "library"}
                        and section == g.section(tag)
                        and _same_kind(source, tag, self.tags)
                    )
                    candidate = {"before": source if replace else "", "after": tag}
                    if not positive or brief_mod.check([candidate], rules)[0]:
                        options.append(candidate)
                if options:
                    menus.append((positive, source, name, options))
        if not menus:
            return out

        rows = [
            {
                "section": "positive" if positive else "negative",
                "before": before,
                "unknown": name,
                "options": dict(enumerate(options, 1)),
            }
            for positive, before, name, options in menus
        ]
        try:
            picks = await client.chat_json(
                self.cfg,
                [
                    *messages,
                    {
                        "role": "user",
                        "content": "Correct only these rejected tag operations for the original request. "
                        "For each row choose one numbered option only if it preserves the intended "
                        "visual detail, polarity and brief. An empty before field adds the tag "
                        "while preserving the source, for example changing gaze while keeping "
                        "the standing pose. Choose 0 when no option fits. "
                        "Return one choice per row in order. The other edits are already handled. "
                        + json.dumps(rows),
                    },
                ],
                schema={
                    "type": "object",
                    "properties": {
                        "choices": {
                            "type": "array",
                            "items": {"type": "integer"},
                        }
                    },
                    "required": ["choices"],
                    "additionalProperties": False,
                },
                name="repair_tags",
                hint='{"choices":[0]}',
                temperature=self.temperature,
            )
        except client.LlmError:
            return out
        choices = picks.get("choices")
        if not isinstance(choices, list) or len(choices) != len(menus):
            return out
        added, exclusions = [], []
        for (positive, _, _, options), pick in zip(menus, choices):
            if type(pick) is not int or not 1 <= pick <= len(options):
                continue
            candidate = options[pick - 1]
            if positive:
                added.append(candidate)
            else:
                exclusions.append(candidate["after"])
        _trace(
            trace, "Corrective tag retry", {"changes": added, "negative": exclusions}
        )
        return {
            **out,
            "changes": [*changes, *added],
            "negative_add": [*negative, *exclusions],
        }

    def _retry(self, out: dict[str, Any], found: dict[str, Any]):
        """Look at the request's tags when the answer has no usable edit."""
        proposed = out.get("changes") or []
        landed = validated_changes(proposed, self.tags, self.g)
        # In a chat an empty answer is one: a question needs no change. So is
        # one that says why, over a suggestion it leaves as it is.
        answered = not proposed and (
            (self.chat and (_reply(out) or found)) or (self.open and out.get("reason"))
        )
        if out.get("negative_add") or out.get(weights.KEY) or landed or answered:
            return [], [], []
        words = " ".join(re.findall(r"[a-z0-9]+", self.text.lower()))
        queries = [
            t
            for t in self.tags
            if re.search(rf"\b{re.escape(t.replace('_', ' '))}\b", words)
        ]
        queries.extend(
            c["after"]
            for c in proposed
            if isinstance(c, dict) and isinstance(c.get("after"), str)
        )
        first = proposed if isinstance(proposed, list) else []
        return queries, first, out.get("negative_add") or []

    async def unclashed(
        self, changes: list[dict[str, str]], calls: list
    ) -> list[dict[str, str]]:
        """``changes`` with the edited prompt read as one picture: an edit
        that leaves the old outfit beside the new one is a contradiction,
        resolved toward what was asked. Only an edit that adds is checked:
        a removal adds no contradiction, and an answer that changes nothing
        never turns into a proposal to drop the user's own tags."""
        added = {c["after"] for c in changes if c["after"]}
        if not added:
            return changes
        before = {c["before"] for c in changes}
        result = [t for t in self.tags if t not in before] + [
            c["after"] for c in changes if c["after"]
        ]
        if self.open and not self.scratch:
            # The check also calls tags contradictory that aren't, and here
            # they are what the user is looking at: only what this edit
            # added can push out another of its kind.
            drop = await clashes(
                self.cfg,
                result,
                self.text,
                lambda tag, other: other in added and _rivals(self.g, tag, other),
            )
        else:
            drop = await clashes(self.cfg, result, self.text)
        # Never what they asked for by name.
        direct = _direct_edit(self.text)
        undone = [
            t for t in drop if t in added and not (direct and _mentions(self.text, t))
        ]
        # A step makes one change: taking a tag out beside it would be another,
        # and tried by itself later it has nothing to do with the goal.
        removed = [
            t
            for t in drop
            if not self.step and t not in added and self.tags.count(t) == 1
        ]
        if undone or removed:
            calls.append(("Removed clashing tags", ", ".join([*undone, *removed])))
            progress.done(*calls[-1])
        return [c for c in changes if c["after"] not in undone] + [
            {"before": t, "after": ""} for t in removed
        ]

    async def finish(
        self,
        out: dict[str, Any],
        asked: list,
        shown: list[str],
        calls: list,
        looked: bool,
        trace: list[str] | None = None,
        *,
        rules: brief_mod.Rules | None = None,
        recovery: bool = False,
    ) -> dict[str, Any]:
        """The proposal from the final answer: changes grounded and checked,
        or a request for a character slot (``slot``) for the recommender.
        ``asked`` is what the last answer proposed, for the tags left out."""
        g, tags = self.g, self.tags
        reply = _reply(out) if self.chat else ""
        #: Proposed tags left out, and why.
        held: dict[str, str] = {}

        def hold(changes: list[dict[str, str]]) -> list[dict[str, str]]:
            kept, out_ = brief_mod.check(changes, rules)
            for c, why in out_:
                held[c["after"] or c["before"]] = why
                if trace is not None:
                    _trace(trace, "Rejected (" + why + ")", c)
            return kept

        def weigh(changes: list[dict[str, str]]) -> weights.Weighed:
            """The weights asked for beside ``changes``: no part of the clash
            check, which reads what is drawn and not how strongly."""
            if not self.strength:
                return weights.Weighed()
            done = self.strength.resolve(out.get(weights.KEY), changes, rules)
            for op, why in done.left if trace is not None else ():
                _trace(trace, "Weight left (" + why + ")", op)
            return done

        def step_weights(done: weights.Weighed, changes: list) -> list[tuple[str, str]]:
            """Adds what a step's answer meant as a weight, and says what of
            it can't be had."""
            left = [
                (f"{display_tag(str(op.get('tag')))} {op.get('to')}", why)
                for op, why in done.left
            ]
            for said, op in self.meant:
                more = self.scale.resolve([op], changes, rules)
                for side in weights.SIDES:
                    have = getattr(done, side)
                    have += [c for c in getattr(more, side) if c not in have]
                left += [(display_tag(said), why) for _, why in more.left]
            return [x for x in left if sensitivity_filter.text_allowed(" ".join(x))]

        slot = out.get("recommend_slot", 0)
        if type(slot) is int and slot > 0:
            changes = hold(validated_changes(out.get("changes") or [], tags, g, trace))
            changes = await self.unclashed(changes, calls)
            return {
                "calls": calls,
                "slot": slot,
                "changes": [*changes, *weigh(changes).prompt],
                # What it said beside asking for a character (an answer to
                # the rest of the message), kept on each pick.
                "reply": reply,
                "images": shown,
            }
        cast = self.characters
        ops = out.get("cast_changes")
        if ops and self.scratch and isinstance(ops, list):
            # A character only the suggestion had is gone with it.
            ops = [
                op
                for op in ops
                if not isinstance(op, dict)
                or op.get("name")
                or op.get("slot") in range(1, len(cast) + 1)
            ]
        if ops:
            cast = resolve_cast(self.characters, ops, await pages.listing())
        changes = hold(validated_changes(out.get("changes") or [], tags, g, trace))
        positive = (set(tags) - {c["before"] for c in changes}) | {
            c["after"] for c in changes
        }
        negative = validated_changes(
            [
                {"before": "", "after": t}
                for t in out.get("negative_add") or []
                if isinstance(t, str)
            ],
            [*self.negative_tags, *positive],
            g,
            trace,
        )
        checked = await self.unclashed(changes, calls)
        for c in changes:
            if c not in checked:
                held.setdefault(c["after"] or c["before"], "it clashed with the prompt")
                if trace is not None:
                    _trace(trace, "Rejected (conflict)", c)
        weighed = weigh(checked)
        turned = step_weights(weighed, checked) if self.step else []
        if trace is not None:
            _trace(
                trace,
                "Validated",
                {
                    "prompt": [*checked, *weighed.prompt],
                    "negative": [*negative, *weighed.negative],
                    **({"characters": cast} if cast != self.characters else {}),
                },
            )
        changes = checked
        # The weights that change, each under its tag's name.
        made = weighed.named()
        reason = str(out.get("reason") or "")[:400]
        exception = bool(rules and rules.allows_avoid_exception() and _asked(out))
        if recovery or exception or not sensitivity_filter.text_allowed(reason):
            reason = ""
        if not reason and (looked or self.reference_id) and changes:
            for change in changes:
                before, after = change["before"], change["after"]
                if before in g.danbooru.tags and after in g.danbooru.tags:
                    old, new = g.danbooru.tags[before][1], g.danbooru.tags[after][1]
                    if old < new:
                        reason = (
                            f"{after} occurs in {new:,} local vocabulary posts versus {old:,} for {before}. "
                            "The more common tag may be easier for the model to interpret."
                        )
                        break
        if (
            not changes
            and not made
            and not negative
            and cast == self.characters
            and not reply
            and not shown
        ):
            unsaid = self.strength.unsaid("") if self.strength else []
            weighed.said = weighed.said or unsaid
            if weighed.said:
                reason = ""
            elif out.get("changes") or out.get("negative_add"):
                reason = "The proposed tags were unrecognized, already present, or not editable. Describe the intended visual detail."
            elif not reason:
                reason = "Describe what appeared and what you wanted instead, or attach an example."
        if not self.chat:
            reason = " ".join(x for x in (reason, *weighed.said) if x)
        # What the model asked for that no tag list knows: shown, not added.
        dropped = [
            t for t in unknown_tags(asked, g) if sensitivity_filter.text_allowed(t)
        ]
        if self.chat:
            for t in unknown_tags(_asked(out), g):
                held.setdefault(t, "not a tag the app knows")
            # Read as validation reads them: an alias as its tag.
            spelled: dict[str, set[str]] = {}
            for c in _asked(out):
                after = c.get("after", "") if isinstance(c, dict) else c
                for name, kind, _ in prompt_pieces(
                    after if isinstance(after, str) else ""
                ):
                    if kind == "tag":
                        for tag in g.status(name)["tag"].split(", "):
                            spelled.setdefault(tag, set()).add(name)
            proposed = [t for t in spelled if t not in tags]
            before = reply
            describing_reference = (
                self.reference_id
                and not _direct_edit(self.text)
                and not changes
                and not negative
                and not out.get("changes")
            )
            if exception or (recovery and not describing_reference):
                # A selected tag establishes only the proposed recipe diff. It cannot
                # substantiate the model's earlier description of the intended effect.
                reply = suggested(
                    [*changes, *weighed.prompt], [*negative, *weighed.negative]
                )
            # Proposed, and none of it survived: said so when nothing else
            # of the reply is left.
            none = "None of the suggested edits could be applied to this recipe."
            wanted = bool(_asked(out) or ops)
            landed = bool(changes or negative or made or cast != self.characters)
            if self.strength and (not landed or weighed.capped):
                reply = " ".join(
                    x
                    for x in re.split(r"(?<=[.!?])\s+", reply)
                    if not _states(_WEIGHED, x)
                )
            if weighed.said and not wanted and not landed:
                # Only a weight was asked for: why it stays is the answer.
                none = weighed.said.pop(0)
                wanted = True
            reply = reconciled(
                reply,
                proposed,
                [*changes, *made],
                negative,
                held,
                cast != self.characters,
                none if wanted else "Nothing was changed.",
                spelled,
                failed=wanted,
            )
            if self.strength and not landed:
                weighed.said += self.strength.unsaid(reply)
            reply = " ".join(x for x in (reply, *weighed.said) if x)
            if reply != before and trace is not None:
                _trace(trace, "Reply reconciled", "with the validated edits")
        return {
            **(
                {"reply": reply, "images": shown, "calls": _calls(calls)}
                if self.chat
                else {}
            ),
            "changes": [*changes, *weighed.prompt],
            "negative": [*negative, *weighed.negative],
            "characters": cast,
            "reason": reason,
            "dropped": dropped,
            **(
                {
                    TURNED_DOWN: [
                        *turned,
                        *self._turned_down([*changes, *negative], held),
                    ]
                }
                if self.step
                else {}
            ),
        }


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
        cap = brief_mod.Capture(cfg, text, brief)
        try:
            update = await cap.update()
        finally:
            cap.cancel()
        if update:
            v["brief"] = update
    return {"variants": [v]}


@dataclass(frozen=True)
class RunStep:
    """An edit the app asks for itself, as one step of a run towards a goal
    (:mod:`.experiment`): the goal is the request, nobody said a message. So
    it is never answered in the app's words, reads no memory and no other
    conversation's trials, and gets no ready-made alternatives."""

    #: Checked before every send.
    check: Callable[[], Awaitable[None]]
    #: Whether the step may set a tag's weight.
    weigh: bool
    #: Whether it may do anything but that.
    words: bool
    #: An answer had before, checked again as if it had just come: the model
    #: isn't asked for one.
    idea: dict[str, Any] | None = None
    #: The weight operations of the ``idea``.
    weighs: tuple[dict[str, Any], ...] = ()


async def edit(
    text: str,
    current: str,
    tags: list[str],
    layers: str,
    variants: int,
    characters: list[str],
    reference_id: str | None = None,
    negative_tags: list[str] | None = None,
    conversation: str = "",
    checkpoint: str | None = None,
    chat: bool = False,
    open_suggestion: OpenSuggestion | None = None,
    brief: brief_mod.Brief | None = None,
    capture: bool = True,
    private: bool = False,
    ignore_memories: tuple[str, ...] = (),
    images: Sequence[bytes | str] = (),
    attachment: bool = False,
    workflow: str | None = None,
    thread: str = "",
    checkpoint_locked: bool = False,
    negative: str = "",
    locks: tuple[str, ...] = (),
    step: RunStep | None = None,
) -> dict[str, Any]:
    """Proposed edits of a prompt. ``open_suggestion``: the last suggestion,
    not applied yet, that this message is sent over. ``current``, ``tags``,
    ``negative_tags`` and ``characters`` are then as it would make them, and
    the whole suggestion comes back, as changes of the user's own draft, each
    answer saying what it made of it (``outcome``);
    never a facet-only shortcut built from the prompt alone. ``capture``: read what
    the message adds to the ``brief`` (not for the app's own messages).
    ``images``: what the user added to the message
    (:func:`.pictures.attach`), in place of ``reference_id``; ``attachment`` as for :func:`write`. ``negative``: the
    user's own negative prompt, without a preset's text. ``workflow``: the
    Generator it is for, asked only whether it reads tag weights."""
    cfg = client.config()
    if cfg is None:
        raise client.NotSetUp()
    negative_tags = negative_tags or []
    lists = await grounding()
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
        noted = capture and not private
        return await _gone_back(cfg, text, brief, restore, open_suggestion, noted)
    if chat and not restore and not step:
        shown = results.said(brief, text, conversation)
        only = bool(shown) and results.only_asks(text)
        if not shown:
            shown = run_words.said(text)
            only = bool(shown) and run_words.only_asks(text)
        if only:
            v = _by_app(shown, characters)
            if open_suggestion:
                v |= {"characters": own.characters, "outcome": REPLY}
            return {"variants": [v]}
    message = text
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
    g = _EditGrounding(lists, text, characters)
    note, _ = await checkpoint_note(checkpoint)
    if images:
        reference_id = None
    vision = (await client.probe(cfg))["vision"] if reference_id or images else False
    recalled = check = turn = None
    visual = []
    memories = ""
    if step:
        check = step.check
    elif chat:
        recalled, reference_id, visual, memories, check = await _turn_memory(
            cfg,
            text,
            checkpoint,
            characters,
            private,
            ignore_memories,
            reference_id,
            vision,
            attachment,
        )
        turn = await advice.turn(
            text,
            cfg=cfg,
            prompt=current,
            checkpoint=checkpoint,
            workflow=workflow,
            thread=thread,
            locked=checkpoint_locked,
            private=private,
            ignore=ignore_memories,
            also=check,
        )
        memories = "\n\n".join(x for x in (memories, turn.text) if x)
        check = turn.check
    if images:
        visual, check = await pictures.attach(cfg, images, vision, check)
    slots = dict(enumerate(characters, 1))
    # In the recipe, which the facet and cast shortcuts read too.
    block = brief_mod.render(brief) if chat else ""
    recipe = (
        (memories + "\n\n" if memories else "")
        + _history(conversation, block)
        + f"Replaceable Character slots: {slots}\nRead-only layer details:\n{layers}\n"
        f"Prompt: {current}\nEditable tags: {', '.join(tags)}\n"
        f"Existing negative tags: {negative_tags}"
    )
    asked = [f"Request: {text}"]
    if open_suggestion and not restore:
        asked.insert(0, open_suggestion.note())
    gist = brief_mod.steer(brief) if chat else ""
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
        scale = weights.Strength(
            text, current, tags, negative, negative_tags, layers, locks,
            unread=await weights.support(workflow, checkpoint),
        )  # fmt: skip
    if step and step.weigh and not step.words:
        # Nothing but a weight can answer it, however the goal is put.
        strength = strength or weights.Strength(
            text, current, tags, negative, negative_tags, layers, locks
        )
    if strength:
        unread = (
            await weights.support(workflow, checkpoint)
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
    if reference_id:
        if not chat:
            visual = await visual_context(cfg, reference_id, vision)
        asked.append(COMPARE)
    messages = _edit_messages(recipe, asked, visual, note, chat)
    # What the message adds to the brief, read beside the answer.
    cap = (
        brief_mod.Capture(cfg, message, brief)
        if chat and capture and not private
        else None
    )
    guard = client.before_send.set(check)
    try:
        result = await _edit_answer(
            cfg,
            g,
            text,
            tags,
            layers,
            variants,
            characters,
            "attached" if images else reference_id,
            negative_tags,
            conversation,
            chat,
            # Gone back, nothing of the suggestion is left to refine.
            None if restore else open_suggestion,
            brief,
            block,
            missing,
            messages,
            cap,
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
        if cap:
            update = await cap.update()
            if update:
                for v in result["variants"]:
                    v["brief"] = update
        if recalled:
            result["used_memories"] = memory.used_ids(recalled)
        if shown and not (turn and turn.said):
            for v in result["variants"]:
                # What the trials show is the app's to say; an edit asked for
                # beside it is said as it stands.
                edits = suggested(v.get("changes") or [], v.get("negative") or [])
                v["reply"] = " ".join(x for x in (shown, edits) if x)
        return turn.add_to(result) if turn else result
    finally:
        client.before_send.reset(guard)
        if cap:
            cap.cancel()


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
    cap: brief_mod.Capture | None,
    *,
    strength: weights.Strength | None = None,
    step: RunStep | None = None,
    scale: weights.Strength | None = None,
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
        sparks(g)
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
                    option["reply"] = _varied(facet, option["changes"])
            return {"variants": options}
    if scene:
        messages[1]["content"] = client.with_text(messages[1]["content"], BUILD)
    if places:
        messages[1]["content"] = client.with_text(
            messages[1]["content"], SPARKS + ", ".join(places)
        )

    run = _Edit(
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
    proposals, tried = await _proposals(run.proposal, variants)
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
            p["calls"] = _calls(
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
    return _short(proposals, tried, chat)


def _as_in(name: str, tags: list[str]) -> str:
    """``name`` as ``tags`` spells it (a model writes ``dynamic angle`` for
    ``dynamic_angle``), itself when they don't hold it exactly once."""
    if name in tags:
        return name
    meant = [t for t in tags if canonical_name(t) == canonical_name(name)]
    return meant[0] if len(meant) == 1 else name


def validated_changes(
    changes: Any, tags: list[str], g: Grounding, trace: list[str] | None = None
) -> list[dict[str, str]]:
    if not isinstance(changes, list):
        raise client.LlmError("Expected a list of prompt changes")

    def reject(reason, value):
        if trace is not None:
            _trace(trace, "Rejected (" + reason + ")", value)

    result = []
    used: set[str] = set()
    present = set(tags)
    # What the bundle takes out, wherever it says so: the last person left
    # is the last one in any order of the edits.
    leaving = {
        _as_in(c["before"].strip(), tags)
        for c in changes
        if isinstance(c, dict)
        and isinstance(c.get("before"), str)
        and isinstance(c.get("after"), str)
        and not c["after"].strip()
    }
    for change in changes:
        if not isinstance(change, dict):
            reject("invalid edit", change)
            continue
        before, after = change.get("before"), change.get("after")
        if not isinstance(before, str) or not isinstance(after, str):
            reject("invalid fields", change)
            continue
        before, after = _as_in(before.strip(), tags), after.strip()
        if before and (before in used or tags.count(before) != 1):
            reject("source already changed, ambiguous or not editable", before)
            continue
        if not after:
            if before:
                used.add(before)
                result.append({"before": before, "after": ""})
            continue

        # A small model sometimes appends several tags to an existing one. A repeated
        # source anywhere in the bundle means keep it (including its weight).
        parts = [
            g.status(name) for name, kind, _ in prompt_pieces(after) if kind == "tag"
        ]
        keep = any(part["tag"] == before for part in parts)
        for index, part in enumerate(parts):
            tag = part["tag"]
            if part["status"] == "unknown":
                reject("unknown tag", tag)
                continue
            if not tag or "," in tag:
                reject("invalid tag", tag)
                continue
            if tag in present:
                reject("already present or duplicate", tag)
                continue
            if g.boilerplate(tag):
                reject("boilerplate", tag)
                continue
            if not sensitivity_filter.allowed(tag):
                reject("sensitivity filter", "[hidden]")
                continue
            if trace is not None and part.get("from"):
                _trace(trace, "Normalized", [part["from"], tag])
            # Never promote an extra addition to a rejected replacement, and
            # never let a tag stand in for one of another kind: a small model reads
            # "put her in a raincoat" as 1girl -> raincoat.
            source = before if index == 0 and not keep else ""
            if source and not _same_kind(
                source, tag, [t for t in tags if t not in used and t not in leaving]
            ):
                source = ""
            if source:
                used.add(source)
            present.add(tag)
            result.append({"before": source, "after": tag})
    return result


def resolve_cast(characters: list[str], ops: list[dict], rows: list[dict]) -> list[str]:
    """The cast after ``ops`` (``{slot, name}``): a name in a taken slot
    replaces it, in slot 0 or past the last it is added, and an empty name
    removes the slot. Names match library names and aliases; the other
    slots keep their order."""

    def key(name: str) -> str:
        return "_".join(name.lower().split())

    def match(name: str) -> str:
        target = key(name)
        matches = set()
        for row in rows:
            names = [row["tag"], *row["aliases"], row.get("name") or ""]
            if target and any(target in (key(n), key(n).split("_(")[0]) for n in names):
                matches.add(row["tag"])
        if not matches:
            raise client.LlmError(
                "Character not found. Use the name from the Character picker."
            )
        if len(matches) > 1:
            raise client.LlmError(
                "Several characters match. Include the series in parentheses."
            )
        return matches.pop()

    result = characters.copy()
    added: list[str] = []
    for op in ops:
        if not isinstance(op, dict) or not isinstance(op.get("name"), str):
            raise client.LlmError(
                "Invalid character change. Try naming the characters."
            )
        slot, name = op.get("slot"), op["name"].strip()
        if type(slot) is not int or slot < 0:
            raise client.LlmError(
                "Invalid character change. Try naming the characters."
            )
        taken = 1 <= slot <= len(characters)
        if not name:
            if not taken:
                raise client.LlmError("Choose a character to remove first.")
            result[slot - 1] = ""
            continue
        tag = match(name)
        if taken:
            result[slot - 1] = tag
        elif tag not in result and tag not in added:
            added.append(tag)
    cast = [c for c in [*result, *added] if c]
    if len(set(cast)) != len(cast):
        raise client.LlmError("That character is already selected.")
    return cast
