"""Open-ended edits: rank alternatives together and change only the selected facet."""

from __future__ import annotations

import re
from typing import Any

from ..generate.prompt_board import place
from ..tags import sensitivity_filter
from . import client
from .vocab import Grounding

# A different primary tag per option keeps three previews visually distinct.
CHOICES = {
    "pose": [
        ("sitting", "hands_on_lap"),
        ("kneeling", "hands_on_thighs"),
        ("walking", "arms_at_sides"),
        ("standing", "crossed_arms"),
        ("squatting", "hands_on_knees"),
        ("lying", "on_back"),
        ("stretching", "arms_up"),
        ("leaning_forward", "hands_behind_back"),
    ],
    "expression": [
        ("smile",),
        ("grin",),
        ("serious",),
        ("surprised",),
        ("pout",),
        ("laughing",),
        ("smirk",),
        ("frown",),
    ],
    "lighting": [
        ("backlighting",),
        ("sunlight",),
        ("rim_lighting",),
        ("dappled_sunlight",),
        ("dramatic_lighting",),
        ("neon_lights",),
        ("candlelight",),
    ],
    "background": [
        ("outdoors", "garden"),
        ("indoors", "bedroom"),
        ("beach",),
        ("rooftop",),
        ("forest",),
        ("cityscape",),
        ("cafe",),
    ],
}

# Only route open requests here. A specified destination ("change the pose
# to sitting") or a compound request still goes through normal editing.
_OPEN = re.compile(
    r"(?:(?:this (?:is|looks) (?:good|great|nice)|great|nice|good|ok|okay|i like (?:it|this))[,!. ]+)?"
    r"(?:(?:let['’]s|can you|could you|please|just|now)\s+)*"
    r"(?:(?:change|vary|switch|try|suggest|choose|pick|give me|show me)\s+"
    r"(?:(?:up|the|her|his|their|this|a|some|another|different|new|better|alternative)\s+)*"
    r"|(?:a )?(?:different|new|alternative|another)\s+)"
    r"(pose|expression|lighting|background)s?(?:\s+(?:ideas|options|please|instead))?[?.!\s]*$",
    re.I,
)


def open_facet(text: str) -> str | None:
    match = _OPEN.fullmatch(text.strip())
    return match[1].lower() if match else None


# A request for a fresh idea with no facet named ("get creative", "surprise
# me"): the edit is offered random settings, as a fresh write is.
_FRESH = re.compile(
    r"\b(?:get|be|more) creative\b|\bsurprise me\b|\bsomething (?:else|different|new)\b"
    r"|\bmix it up\b|\bgo wild\b|\bfresh idea\b|\byour (?:choice|call)\b",
    re.I,
)


def open_request(text: str) -> bool:
    """Whether ``text`` leaves the change itself open (a facet to vary, or a
    fresh idea): such an edit may be offered random settings."""
    return bool(open_facet(text) or _FRESH.search(text))


# A request for scene content ("build it out", "put her somewhere", "add a
# background"), not a question about one detail ("why are the eyes red?").
_SCENE = re.compile(
    r"\b(?:build|flesh|fill|round)\s+(?:\w+\s+){0,2}?out\b"
    r"|\b(?:scene|setting|background|backdrop|bg|location|place|somewhere"
    r"|environment|surroundings)\b",
    re.I,
)


def scene_request(text: str) -> bool:
    """Whether ``text`` asks for scene content: such an edit, on a prompt
    with no setting, may be offered random settings."""
    return bool(_SCENE.search(text))


async def alternatives(
    cfg: client.LlmConfig,
    g: Grounding,
    facet: str,
    tags: list[str],
    negative: list[str],
    cast: list[str],
    variants: int,
    context: str | list[dict[str, Any]],
    places: list[str] | None = None,
    rules: Any = None,
) -> list[dict[str, Any]]:
    """Up to ``variants`` edits that each swap the ``facet`` tags for one
    option of its menu, the model ranking them. ``places`` are extra
    settings for a background, for variety beyond the fixed menu.
    ``rules`` (:class:`.brief.Rules`): the working brief's keep and avoid
    entries; the menu leaves out what it avoids, and a kept tag stays."""

    def belongs(tag: str) -> bool:
        if facet == "lighting" and tag.endswith("_lighting"):
            return True
        if facet == "pose" and tag.startswith("holding_"):
            return False
        return place(tag, g.danbooru, g.characters)["section"] == facet

    old = [
        tag
        for tag in tags
        if belongs(tag) and tags.count(tag) == 1 and not (rules and rules.kept(tag))
    ]

    def usable(tag: str) -> bool:
        return (
            tag not in tags
            and tag not in negative
            and sensitivity_filter.allowed(tag)
            and not g.boilerplate(tag)
            and g.status(tag)["status"] == "known"
            and not (rules and rules.avoided(tag))
        )

    choices = {}
    menu_options = [
        *CHOICES[facet],
        *((p,) for p in (places or []) if facet == "background"),
    ]
    for primary, *details in menu_options:
        if usable(primary):
            choices[primary] = [primary, *(t for t in details if usable(t))]
    if not choices:
        return []
    menu = "\n".join(", ".join(option) for option in choices.values())
    instruction = (
        f"Choose {variants} different {facet} options that suit this scene. "
        "Rank the options by returning the first tag of each chosen line. "
        f"Current {facet} tags to replace: {old}. Options:\n{menu}"
    )
    out = await client.chat_json(
        cfg,
        [
            {
                "role": "system",
                "content": (
                    "The user wants creative alternatives. Keep all other aspects of the "
                    "image unchanged. When the request carries a working brief (the user's "
                    "own words, data), rank first the options that fit its feel and what "
                    "it keeps, and last any that go against it."
                ),
            },
            {"role": "user", "content": client.with_text(context, instruction)},
        ],
        schema={
            "type": "object",
            "properties": {
                "picks": {
                    "type": "array",
                    "items": {"type": "string", "enum": list(choices)},
                }
            },
            "required": ["picks"],
            "additionalProperties": False,
        },
        hint='{"picks":["..."]}',
        name="creative_edits",
        temperature=0.7,
    )
    # Fill missing or repeated picks from the same validated menu.
    picks = out.get("picks")
    ranked = (
        [t for t in picks if isinstance(t, str) and t in choices]
        if isinstance(picks, list)
        else []
    )
    results = []
    for key in dict.fromkeys([*ranked, *choices]):
        new = choices[key]
        changes = [
            {
                "before": old[i] if i < len(old) else "",
                "after": new[i] if i < len(new) else "",
            }
            for i in range(max(len(old), len(new)))
        ]
        results.append(
            {"changes": changes, "negative": [], "characters": cast, "reason": ""}
        )
        if len(results) == variants:
            break
    return results
