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
from dataclasses import dataclass
from typing import Any

import httpx

from . import client, library, progress, strengths
from .recommend import recommend
from .creative import alternatives, open_facet, open_request
from .tools import SPECS as TOOL_SPECS, Session, described
from ..characters import attire, pages
from ..library import storage_fs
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
- "In X's colours / palette / style" means borrowing colours, not drawing X: look X up, then turn their hair and eye colours into scene tags (green_theme, green_background, white_flower, green_light...). Don't select X and don't add X's name.
- When you are done looking things up, reply with JSON only: {"title": "...", "prompt": "tag, tag, ..."}"""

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
    "next step; to just answer, leave the changes empty. If it asks for changes, say "
    "briefly what you changed and why, and name anything you left out. A message can "
    "ask for a change and ask a question at once: do both, and answer every question "
    "in it. Never claim to see an image when none is attached. For the user's own "
    "images (their best, their latest, one to remake) search their library and put "
    "the ids of the ones you mean in show; then the prompt may stay empty. While your "
    "last suggestion is still open (not applied), a message that refines it (add "
    "something, this instead of that, drop one) gets the whole suggestion as it now "
    "stands: its changes that still fit plus the new ones, changed or dropped as asked, "
    "since it replaces the open one. A message about something else (a question, a new "
    "direction) needs none of it back: answer that, proposing only what follows from it."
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


async def visual_context(image_id: str, vision: bool) -> list[dict[str, Any]]:
    if not vision:
        raise client.LlmError("The selected model cannot see images.")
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
) -> dict[str, Any]:
    """One variant. ``intent`` is the request, for the count and clash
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
    if out is None or "prompt" not in out:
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
    wrote = bool(str(out.get("prompt") or "").strip())
    shown = _shown(out, session.found, wrote) if chat else []
    out = await _real_tags(cfg, g, msgs, out, temperature)
    drop = await _identity(session, session.selected)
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
        if st["tag"] in drop:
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
    calls = [
        (described(c["name"], c["args"]), c.get("result", "")) for c in session.calls
    ]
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
    key = strengths.ckpt_key(checkpoint)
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


async def clashes(cfg, tags: list[str], intent: str) -> list[str]:
    """The tags to drop so ``tags`` describe one possible picture, in one
    call: the tags read back first, blind to ``intent``, then on a
    contradiction which side doesn't fit it. Empty when there is none or
    the check fails."""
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
    # Never everything: a reply that empties the prompt is a bad answer.
    return list(dict.fromkeys(drop)) if len(drop) < len(tags) else []


def _history(conversation: str) -> str:
    return (
        "Conversation background only. Use it to resolve references, never repeat "
        "old requests. The current recipe and latest request take precedence. "
        "Leave locked tags and sections unchanged.\n" + conversation + "\n"
    )


async def write(
    text: str,
    *,
    current: str | None = None,
    variants: int = 1,
    use_taste: bool = True,
    reference_id: str | None = None,
    characters: list[str] | None = None,
    conversation: str = "",
    checkpoint: str | None = None,
    chat: bool = False,
) -> dict[str, Any]:
    cfg = client.config()
    if cfg is None:
        raise client.NotSetUp()
    g = await grounding()
    cap = await client.probe(cfg)
    taste = _taste(g)
    system = RULES + ("\n\n" + profile_text(taste) if use_taste else "")
    if chat:
        system += "\n\n" + CHAT + " Your JSON then also has reply: " + CHAT_HINT
    note, render = await checkpoint_note(checkpoint)
    if note:
        system += "\n\n" + note
    picked = list(characters or [])
    weights = _weights(current or "")
    lines: list[str] = []
    if conversation:
        lines.append(_history(conversation))
    content: list[dict[str, Any]] = []
    if reference_id:
        content.extend(await visual_context(reference_id, cap["vision"]))
    if picked:
        lines.append(
            "Already in the Character slot (they stay, unless the request swaps them): "
            + ", ".join(picked)
            + ". Leave their names and identity tags out."
        )
    if current and not reference_id:
        lines.append(
            f"Current prompt:\n{current}\nChange it as asked and return the whole revised prompt."
        )
    elif current:
        lines.append(f"The prompt as it is now:\n{current}")
    lines.append(f"Request: {text}")
    if not current and not reference_id:
        places = sparks(g)
        if places:
            lines.append(SPARKS + ", ".join(places))
        look = [] if picked else look_sparks(g)
        if look:
            lines.append(LOOK_SPARKS + ", ".join(look))
    content.append({"type": "text", "text": "\n\n".join(lines)})
    started = time.time()
    n = max(1, min(4, variants))
    temps = [0.7] if n == 1 else [0.9] * n
    results = await _some(
        [
            _one(cfg, g, system, content, t, picked, render, weights, chat, text)
            for t in temps
        ]
    )
    return {
        "model": cap["model"],
        "secs": round(time.time() - started, 1),
        "variants": results,
    }


async def _some(calls: list) -> list:
    """Each variant that came back, a failed one left out; the first
    failure when none did."""
    return _kept(await asyncio.gather(*calls, return_exceptions=True))


async def _proposals(run, n: int) -> list:
    """``n`` edit proposals, the first on its own: one that asks for a
    character slot is the answer (the recommender ranks the picks), which
    the others would only repeat."""
    (head,) = await asyncio.gather(run(), return_exceptions=True)
    if n == 1 or (isinstance(head, dict) and "slot" in head):
        return _kept([head])
    rest = await asyncio.gather(*(run() for _ in range(n - 1)), return_exceptions=True)
    return _kept([head, *rest])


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


def _same_kind(before: str, after: str) -> bool:
    """Whether ``after`` may replace ``before``: a subject or framing tag
    only by another, otherwise unless both have a facet and they differ."""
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
        "swaps": {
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
        "swaps",
        "recommend_slot",
        "search",
        "reason",
        "negative_add",
    ],
    "additionalProperties": False,
}


EDIT_RULES = (
    "If asked to suggest, choose or find a better character for the scene, set recommend_slot "
    "to the 1-based slot to replace (1 for an empty cast or unspecified slot). Leave swaps empty "
    "and changes empty unless the user also explicitly requests scene edits. For all other requests "
    "including a named replacement, set recommend_slot to 0. "
    "Open-ended creative requests grant you freedom to choose a concrete alternative. "
    "If asked to change an aspect without a destination, select a different one and replace "
    "conflicting tags. Keep all unrelated details. "
    "A complaint about a result or a misunderstood tag is a request to diagnose and fix it. "
    "For complaints fill search with the problematic tag and related concrete garment, shape, object or "
    "attribute words to look up. Compare the attached image with the intent when available. "
    "Never claim to see an image without one. Explain likely ambiguity and the proposed solution in "
    "reason (one short sentence, state assumptions). Replace ambiguous tags with familiar visual components. "
    "Use negative_add only for specific unwanted elements that are visible or explicitly described. "
    "When an unintended literal symbol is visible, suggest that symbol in negative_add. Do not negate the intended subject. "
    "When the complaint is about something a read-only layer already asks for (a hair colour the Character layer sets came out wrong), "
    "put the wrong result in negative_add (red_hair) and say so in reason. For straightforward edits leave search and reason empty. "
    "Make only the requested changes to the editable anime prompt. Return a minimal list of changes. "
    "A request to build out the scene (or parts of it) is not minimal: first picture one image "
    "that suits the character and the request, a place and a moment where what they do, the shot "
    "and the light follow from each other, then write the tags that show that picture. A part the "
    "picture doesn't need stays empty; never add a tag only because a part has none. "
    "Check each part of a multi-part request against your proposed edits. BG means background. "
    "For an open-ended background change, choose a concrete setting consistent with the scene "
    "and replace conflicting editable background tags. If any part cannot be addressed, "
    "name it and briefly explain why in reason. "
    "Each before is one exact editable tag, or empty for an addition. Each after is one real lowercase "
    "Danbooru tag with underscores, or empty for removal. Use a single replacement for a swap. For additions use a separate change with empty before for each new tag. "
    "Omit unchanged tags. For an explicit character replacement use swaps only for the character: "
    "give the selected slot number and the new name as written by the user. With one selected character, "
    "'change to NAME' replaces slot 1. Never put character names in changes. Do not change identity or "
    "outfit tags to simulate a swap. Style references are not swaps. Use empty arrays for no changes."
)
#: The edit path has no tools: a library search is asked for in the answer,
#: run, and its results given back for the final one.
EDIT_LIBRARY = (
    "To search their library, set find_images to the search ({} for none) and leave reply "
    "empty; it runs and you answer again with what it found. A character, their images or what does well in the library is a "
    "find_images search (character:name), never search, which only looks up tag names. "
    "Never say you found or show images before a search has run. Leave find_images out otherwise."
)
#: After a library search: what the model does with what came back.
LIBRARY_FOLLOW = (
    "Library search results: {result}. Now the final answer: no find_images, the ids you "
    "mean in show, and say in reply what you found. Asked what works or scores best, read "
    "patterns: name the concrete things their top-rated images show more often (a setting, "
    "a pose, an outfit, framing) and less often, then suggest one scene built on them, as "
    "changes when there is a prompt to change. Say so when too few are rated to tell."
)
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
EDIT_HINT = (
    '"changes":[{"before":"...","after":"..."}],"swaps":[{"slot":1,"name":"..."}],'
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
    text: str,
    current: str,
    tags: list[str],
    layers: str,
    characters: list[str],
    negative_tags: list[str],
    conversation: str,
    note: str,
    chat: bool,
) -> list[dict[str, Any]]:
    """The system rules and the request, for an edit's first answer."""
    slots = dict(enumerate(characters, 1))
    system = (
        EDIT_RULES
        + ("\n\n" + CHAT + " " + EDIT_LIBRARY if chat else "")
        + ("\n\n" + note if note else "")
    )
    return [
        {"role": "system", "content": system},
        {
            "role": "user",
            "content": (
                (_history(conversation) if conversation else "")
                + f"Replaceable Character slots: {slots}\nRead-only layer details:\n{layers}\nPrompt: {current}\nEditable tags: {', '.join(tags)}\nExisting negative tags: {negative_tags}\nRequest: {text}"
            ),
        },
    ]


def _varied(facet: str, changes: list[dict[str, str]]) -> str:
    """What an open-ended edit's option changes, for the chat: "A different
    pose: sitting, hands on lap."."""
    new = [display_tag(c["after"]) for c in changes if c["after"]]
    reply = f"A different {facet}: {', '.join(new)}." if new else ""
    return reply if sensitivity_filter.text_allowed(reply) else ""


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

    async def ask(self, messages: list) -> dict[str, Any]:
        return await client.chat_json(
            self.cfg,
            messages,
            schema=CHAT_EDIT_SCHEMA if self.chat else EDIT_SCHEMA,
            name="edit_prompt",
            hint=('{"find_images":{},"reply":"...","show":[],' if self.chat else "{")
            + EDIT_HINT,
            temperature=self.temperature,
        )

    async def proposal(self) -> dict[str, Any]:
        """One proposal: the first answer, a library round and a lookup
        round when it asks for them, then the checked result."""
        out = await self.ask(self.messages)
        out, found, calls = await self.library_round(out)
        # Found images it didn't point at are shown only for an answer that
        # changes nothing (a search was the answer).
        shown = _shown(out, found, wrote=bool(_asked(out)))
        out, asked, looked = await self.lookup_round(out, found, calls)
        return await self.finish(out, asked, shown, calls, looked)

    async def library_round(
        self, out: dict[str, Any]
    ) -> tuple[dict[str, Any], dict[str, Any], list[tuple[str, str]]]:
        """The answer after the library search it asks for (a chat only),
        the images found by id, and the search as the chat shows it."""
        if not self.chat:
            return out, {}, []
        wanted = out.get("find_images") or _library_terms(out)
        if not isinstance(wanted, dict) or not wanted:
            return out, {}, []
        did = library.described(wanted)
        progress.started(did)
        result = await library.find_images(wanted)
        progress.done(did, library.outcome(result))
        found = {im["id"]: im for im in result.get("images", [])}
        follow = LIBRARY_FOLLOW.format(result=json.dumps(result))
        out = await self.ask(
            [
                *self.messages,
                {"role": "assistant", "content": json.dumps(out)},
                {"role": "user", "content": follow},
            ]
        )
        return out, found, [(did, library.outcome(result))]

    def _retry(self, out: dict[str, Any], found: dict[str, Any]):
        """What to look up when the answer asked for no search: for an
        invented tag (ribbons_wrapped_around_body) a real one, and for
        nothing usable a closer look, at the request's words and the tags it
        names. With the changes and negative tags that already landed, kept
        through the retry. Nothing to look up for a usable answer."""
        proposed = out.get("changes") or []
        missing = unknown_tags(_asked(out), self.g)
        landed = validated_changes(proposed, self.tags, self.g)
        # In a chat an empty answer is one: a question needs no change.
        answered = self.chat and not proposed and (_reply(out) or found)
        if not missing and (out.get("negative_add") or landed or answered):
            return [], [], []
        words = " ".join(re.findall(r"[a-z0-9]+", self.text.lower()))
        queries = [
            t
            for t in self.tags
            if re.search(rf"\b{re.escape(t.replace('_', ' '))}\b", words)
        ]
        queries.extend(
            missing
            if landed
            else [
                c["after"]
                for c in proposed
                if isinstance(c, dict) and isinstance(c.get("after"), str)
            ]
        )
        first = proposed if isinstance(proposed, list) else []
        return queries, first, out.get("negative_add") or []

    async def lookup_round(
        self, out: dict[str, Any], found: dict[str, Any], calls: list
    ) -> tuple[dict[str, Any], list, bool]:
        """The answer after a local tag lookup, when it asks for a search or
        needs a closer look (:meth:`_retry`), with what that answer itself
        asked for (:func:`_asked`, before what landed first is added back),
        and whether a lookup ran."""
        if out.get("recommend_slot") or out.get("swaps"):
            return out, _asked(out), False
        # A query-language term (character:...) is no tag name to look up.
        queries = [
            q
            for q in out.get("search") or []
            if isinstance(q, str) and not _LIBRARY_TERM.match(q.strip())
        ]
        first, first_negative = [], []
        if not queries:
            queries, first, first_negative = self._retry(out, found)
        if not queries:
            return out, _asked(out), False
        g = self.g
        did = "Looked up tags · " + ", ".join(str(q) for q in queries[:8])
        progress.started(did)
        lookup = await asyncio.to_thread(tag_options, g, queries)
        got = (
            ", ".join(re.sub(r" \(\d+\)$", "", x) for x in lookup.split(", ")[:12])
            if lookup
            else "Nothing found"
        )
        progress.done(did, got)
        calls.append((did, got))
        counts = {t: g.danbooru.tags[t][1] for t in self.tags if t in g.danbooru.tags}
        follow = (
            f"Existing tags and their local post counts: {counts}. "
            "Rare or unlisted does not mean nonexistent. "
            f"Local tag lookup (post counts, not model guarantees): {lookup or 'no matches'}. "
            "Now propose a concrete fix using these tags. Prefer widely used components over obscure compounds. Preserve the core object or garment when replacing a compound with a modifier. "
            "Keep unrelated tags. Return empty search and explain the fix or what needs clarification in reason"
            + (" and reply." if self.chat else ".")
        )
        system, request = self.messages
        out = await self.ask(
            [
                system,
                {
                    "role": "user",
                    "content": client.with_text(request["content"], follow),
                },
            ]
        )
        asked = _asked(out)
        if first:
            again = out.get("changes")
            out["changes"] = [*(again if isinstance(again, list) else []), *first]
            out["negative_add"] = [*(out.get("negative_add") or []), *first_negative]
        return out, asked, True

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
        drop = await clashes(self.cfg, result, self.text)
        undone = [t for t in drop if t in added]
        removed = [t for t in drop if t not in added and self.tags.count(t) == 1]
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
    ) -> dict[str, Any]:
        """The proposal from the final answer: changes grounded and checked,
        or a request for a character slot (``slot``) for the recommender.
        ``asked`` is what the last answer proposed, for the tags left out."""
        g, tags = self.g, self.tags
        reply = _reply(out) if self.chat else ""
        slot = out.get("recommend_slot", 0)
        if type(slot) is int and slot > 0:
            changes = validated_changes(out.get("changes") or [], tags, g)
            return {
                "calls": calls,
                "slot": slot,
                "changes": await self.unclashed(changes, calls),
                # What it said beside asking for a character (an answer to
                # the rest of the message), kept on each pick.
                "reply": reply,
                "images": shown,
            }
        cast = self.characters
        swaps = out.get("swaps")
        if swaps:
            cast = resolve_swaps(self.characters, swaps, await pages.listing())
        changes = validated_changes(out.get("changes") or [], tags, g)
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
        )
        changes = await self.unclashed(changes, calls)
        reason = str(out.get("reason") or "")[:400]
        if not sensitivity_filter.text_allowed(reason):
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
            and not negative
            and cast == self.characters
            and not reply
            and not shown
        ):
            if out.get("changes") or out.get("negative_add"):
                reason = "The proposed tags were unrecognized, already present, or not editable. Describe the intended visual detail."
            elif not reason:
                reason = "Describe what appeared and what you wanted instead, or attach an example."
        # What the model asked for that no tag list knows: shown, not added.
        dropped = [
            t for t in unknown_tags(asked, g) if sensitivity_filter.text_allowed(t)
        ]
        return {
            **(
                {"reply": reply, "images": shown, "calls": _calls(calls)}
                if self.chat
                else {}
            ),
            "changes": changes,
            "negative": negative,
            "characters": cast,
            "reason": reason,
            "dropped": dropped,
        }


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
) -> dict[str, Any]:
    cfg = client.config()
    if cfg is None:
        raise client.NotSetUp()
    g = await grounding()
    negative_tags = negative_tags or []
    note, _ = await checkpoint_note(checkpoint)
    messages = _edit_messages(
        text, current, tags, layers, characters, negative_tags, conversation, note, chat
    )
    missing = missing_parts(g, tags, layers)
    if missing:
        messages[1]["content"] += (
            "\nThe prompt doesn't say yet (a note, not a list to fill): "
            + ", ".join(SCENE_PARTS[k] for k in missing)
        )
    if reference_id:
        parts = await visual_context(reference_id, (await client.probe(cfg))["vision"])
        messages[1]["content"] = [
            *parts,
            {"type": "text", "text": messages[1]["content"]},
        ]

    facet = open_facet(text)
    # An open request gets random settings, as a fresh write does; a
    # specific one, or one about another facet, keeps its scene.
    # So does one whose prompt has no setting yet, for when it asks for one.
    places = (
        sparks(g)
        if facet in (None, "background")
        and (open_request(text) or "background" in missing)
        else []
    )
    if facet:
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
        )
        if options:
            if chat:
                for option in options:
                    option["reply"] = _varied(facet, option["changes"])
            return {"variants": options}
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
    )
    proposals = await _proposals(run.proposal, variants)
    request = next((p for p in proposals if "slot" in p), None)
    if request:
        proposals = await recommend(
            cfg,
            messages[1]["content"],
            tags,
            characters,
            request["slot"],
            variants,
            request["changes"],
        )
        for p in proposals:
            p["images"] = request["images"]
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
    return {"variants": proposals}


def validated_changes(
    changes: Any, tags: list[str], g: Grounding
) -> list[dict[str, str]]:
    if not isinstance(changes, list):
        raise client.LlmError("Expected a list of prompt changes")
    result = []
    used: set[str] = set()
    present = set(tags)
    for change in changes:
        if not isinstance(change, dict):
            continue
        before, after = change.get("before"), change.get("after")
        if not isinstance(before, str) or not isinstance(after, str):
            continue
        before, after = before.strip(), after.strip()
        if before and (before in used or tags.count(before) != 1):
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
            if (
                part["status"] == "unknown"
                or not tag
                or "," in tag
                or tag in present
                or g.boilerplate(tag)
                or not sensitivity_filter.allowed(tag)
            ):
                continue
            # Never promote an extra addition to a rejected replacement, and
            # never let a tag stand in for one of another kind: a small model reads
            # "put her in a raincoat" as 1girl -> raincoat.
            source = before if index == 0 and not keep else ""
            if source and not _same_kind(source, tag):
                source = ""
            if source:
                used.add(source)
            present.add(tag)
            result.append({"before": source, "after": tag})
    return result


def resolve_swaps(
    characters: list[str], swaps: list[dict], rows: list[dict]
) -> list[str]:
    """Match library names and aliases, keeping the original slot order."""

    def key(name: str) -> str:
        return "_".join(name.lower().split())

    result = characters.copy()
    for swap in swaps:
        if not isinstance(swap, dict) or not isinstance(swap.get("name"), str):
            raise client.LlmError(
                "Invalid character change. Try naming both characters."
            )
        slot = swap.get("slot")
        if type(slot) is not int or not 1 <= slot <= len(characters):
            raise client.LlmError("Choose a character to replace first.")
        target = key(swap["name"])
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
        result[slot - 1] = matches.pop()
    if len(set(result)) != len(result):
        raise client.LlmError("That character is already selected.")
    return result
