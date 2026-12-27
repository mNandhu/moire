"""What the model is told when it edits a prompt, and the shape of its answer."""

from __future__ import annotations

from typing import Any

from . import brief_text, library
from .open_suggestion import START_OVER
from .turns import CHAT
from .vocab import Grounding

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


def opened_schema(schema: dict[str, Any]) -> dict[str, Any]:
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


def edit_messages(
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
            *([CHAT, EDIT_LIBRARY, brief_text.INSTRUCTIONS] if chat else []),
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
