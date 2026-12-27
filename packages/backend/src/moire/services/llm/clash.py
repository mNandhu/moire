"""Reading a prompt back as one picture: which of its tags contradict each
other, and which of those to drop.
"""

from __future__ import annotations

import logging
from collections.abc import Callable

import httpx

from . import client, wording
from .open_suggestion import VAGUE
from .style import HAIR_COLOUR
from ..metadata.prompt_parse import prompt_pieces
from .vocab import Grounding

log = logging.getLogger(__name__)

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


def rivals(g: Grounding, a: str, b: str) -> bool:
    """Whether two tags are of one kind, so one could stand in for the other:
    two lights or two hair colours, not hair and eyes."""
    part = g.section(a)
    return (
        part not in VAGUE
        and part == g.section(b)
        and bool(HAIR_COLOUR.search(a)) == bool(HAIR_COLOUR.search(b))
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
                wording.named_in(c, t) and wording.named_in(c, o)
                for o in tags
                if o != t and against(t, o)
                for c in said
            )
        ]
    # Never everything: a reply that empties the prompt is a bad answer.
    return list(dict.fromkeys(drop)) if len(drop) < len(tags) else []
