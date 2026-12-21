"""Tools the prompt writer may call: Generate's character selector, as the
model sees it.

- ``search_characters``: the library's characters (and every name the
  tagger knows) by any part of a name or series, most images first.
- ``character_look``: a character's recipe: identity tags (hair, eyes, the
  palette) and usual outfit. For "in Nahida's colours" without Nahida.
- ``select_characters``: put characters in Generate's Character layer. Their
  recipe then adds their look and LoRA, so the prompt leaves those out.
  Optional: the model may as well write a character into the prompt.
- ``find_images``: the user's own images (:mod:`.library`), for "one of my
  best", to show and remake.
- ``lookup_tags``: real tag names for words or invented tags (the edit path,
  which asks for it in its answer's ``search`` field).

:class:`Session` is the one executor: the write path's native tool calls and
the edit path's requests in its JSON answer both run through
:meth:`Session.call`, which says each step as it happens (:mod:`.progress`),
logs it for the chat, keeps what was found, refuses an identical repeat and
turns a tool's failure into an error the model reads.

Characters hidden by the sensitivity filter never come back: the listing is
the filtered one.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

from ..characters import pages as characters
from ..generate import recipes
from ..tags import categories as tag_categories, sensitivity_filter
from ..tags.names import display_tag
from . import library, progress

log = logging.getLogger(__name__)

SPECS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "search_characters",
            "description": "Find characters by name or series (e.g. 'nahida', 'genshin', 'blue archive'). Returns tag, name, series and how many images of them the user has.",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string"}},
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "character_look",
            "description": "A character's look: identity tags (hair, eyes, colours) and usual outfit tags, as the image model draws them. Use it for a character's palette or appearance.",
            "parameters": {
                "type": "object",
                "properties": {"tag": {"type": "string"}},
                "required": ["tag"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "select_characters",
            "description": "Optional. Put characters who will be DRAWN in the image into the Character slot (it adds their look and LoRA itself, so leave their name and identity tags out of the prompt). Never for a character used only as a colour, palette or style reference.",
            "parameters": {
                "type": "object",
                "properties": {
                    "tags": {
                        "type": "array",
                        "items": {"type": "string"},
                        "maxItems": 3,
                    },
                    "role": {
                        "type": "string",
                        "enum": ["drawn_in_image", "colour_or_style_reference"],
                        "description": "drawn_in_image: the character is in the picture. colour_or_style_reference: only their colours or look are borrowed.",
                    },
                },
                "required": ["tags", "role"],
            },
        },
    },
    library.SPEC,
]


def described(name: str, args: dict[str, Any]) -> str:
    """One tool call as the chat shows it: "Searched your library · best · hat"."""
    if name == "search_characters":
        return f"Searched characters · {args.get('query', '')}"
    if name == "character_look":
        return (
            f"Looked at {display_tag(str(args.get('tag', '')).split('_(')[0])}'s look"
        )
    if name == "select_characters":
        tags = args.get("tags")
        tags = (
            [tags] if isinstance(tags, str) else tags if isinstance(tags, list) else []
        )
        names = ", ".join(display_tag(str(x).split("_(")[0]) for x in tags)
        return (
            f"Picked {names}"
            if args.get("role") == "drawn_in_image"
            else f"Borrowed the look of {names}"
        )
    if name == "find_images":
        return library.described(args)
    if name == "lookup_tags":
        return "Looked up tags · " + ", ".join(map(str, _queries(args)[:8]))
    return name.replace("_", " ").capitalize()


def outcome(name: str, result: Any) -> str:
    """What a tool call came back with, as the chat shows it under the call."""
    if isinstance(result, dict) and result.get("error"):
        return str(result["error"])
    if name == "search_characters":
        hits = result if isinstance(result, list) else []
        return ", ".join(h["name"] for h in hits) or "Nothing found"
    if name == "character_look" and isinstance(result, dict):
        return ", ".join([*result.get("identity", []), *result.get("outfit", [])][:16])
    if name == "select_characters" and isinstance(result, dict):
        slot = result.get("in_character_slot") or []
        got = "In the Character slot: " + (", ".join(slot) or "nobody")
        return got + (
            f"; not found: {', '.join(result['not_found'])}"
            if result.get("not_found")
            else ""
        )
    if name == "find_images" and isinstance(result, dict):
        return library.outcome(result)
    if name == "lookup_tags" and isinstance(result, dict):
        found = str(result.get("tags") or "")
        return (
            ", ".join(re.sub(r" \(\d+\)$", "", x) for x in found.split(", ")[:12])
            if found
            else "Nothing found"
        )
    return ""


def _queries(args: dict[str, Any]) -> list[str]:
    q = args.get("queries")
    return [str(x) for x in q] if isinstance(q, list) else []


def _words(s: str) -> list[str]:
    return [w for w in re.split(r"[^a-z0-9]+", s.lower()) if w]


def _series(tag: str) -> str:
    m = re.search(r"_\(([^()]*)\)$", tag)
    return display_tag(m.group(1)) if m else ""


@dataclass
class Session:
    """One writing run: what the model looked up and picked."""

    selected: list[str] = field(default_factory=list)
    looks: dict[str, dict[str, Any]] = field(default_factory=dict)
    calls: list[dict[str, Any]] = field(default_factory=list)
    #: Images found in the library, by id, in the order found.
    found: dict[str, dict[str, Any]] = field(default_factory=dict)
    #: ``lookup_tags``: words or invented tags to the real tags near them,
    #: as text for the model. Absent: the tool isn't offered.
    lookup: Callable[[list[str]], str] | None = None

    async def call(self, name: str, args: dict[str, Any]) -> Any:
        """Run one tool call. An identical repeat (a small model looping)
        isn't run or shown: ``{"error", "repeated": True}``, its answer is
        above. A failure comes back as ``{"error"}``, shown as failed."""
        key = (name, json.dumps(args, sort_keys=True, default=str))
        if any(c["key"] == key for c in self.calls):
            return {
                "error": "You already made this call; its result is above.",
                "repeated": True,
            }
        entry: dict[str, Any] = {"name": name, "args": args, "key": key}
        self.calls.append(entry)
        entry["result"] = "Failed"
        try:
            with progress.lookup(described(name, args)) as step:
                result = await self._call(name, args)
                entry["result"] = step.got = outcome(name, result)
        except asyncio.CancelledError:
            raise
        except Exception as e:  # a tool's failure is the model's to read
            log.warning("Tool %s failed", name, exc_info=True)
            return {"error": str(e)[:200]}
        return result

    def said(self) -> list[tuple[str, str]]:
        """Each call as the chat lists it: what was done, what came back."""
        return [(described(c["name"], c["args"]), c["result"]) for c in self.calls]

    async def _call(self, name: str, args: dict[str, Any]) -> Any:
        if name == "search_characters":
            return await search(str(args.get("query", "")))
        if name == "find_images":
            out = await library.find_images(args)
            for im in out.get("images", []):
                self.found.setdefault(im["id"], im)
            return out
        if name == "character_look":
            return await self.look(str(args.get("tag", "")))
        if name == "lookup_tags" and self.lookup:
            return {"tags": await asyncio.to_thread(self.lookup, _queries(args))}
        if name == "select_characters":
            if args.get("role") != "drawn_in_image":
                return {
                    "in_character_slot": self.selected,
                    "not_selected": "A reference isn't drawn: write their colours as scene tags instead.",
                }
            missing = []
            tags = args.get("tags")
            for tag in (
                [tags]
                if isinstance(tags, str)
                else tags
                if isinstance(tags, list)
                else []
            ):
                found = await recipes.character_key(str(tag))
                if not found:
                    missing.append(str(tag))
                    continue
                if found[0] not in self.selected:
                    self.selected.append(found[0])
            out: dict[str, Any] = {"in_character_slot": self.selected}
            if missing:
                out["not_found"] = missing
                out["hint"] = "Not in the library; search first."
            return out
        return {"error": f"Unknown tool {name}"}

    async def look(self, tag: str) -> dict[str, Any]:
        r = await recipes.recipe(tag)
        if r is None:
            return {"error": "Not a character in the library; search first."}
        out = {
            "tag": r["tag"],
            "identity": [c["tag"] for c in r["identity"] if not c.get("dropped")],
            "outfit": r["outfit"],
            "gender": r["gender"],
        }
        self.looks[r["tag"]] = out
        return out


async def search(query: str, limit: int = 6) -> list[dict[str, Any]]:
    q = _words(query)
    if not q:
        return []
    rows = await characters.listing()
    scored: list[tuple[float, dict[str, Any]]] = []
    seen: set[str] = set()
    for r in rows:
        names = [r["tag"], *r["aliases"], r.get("name") or ""]
        hay = set(w for n in names for w in _words(n))
        hit = sum(1 for w in q if w in hay or any(h.startswith(w) for h in hay))
        if hit:
            seen.update(names)
            scored.append(
                (
                    hit + min(r["count"], 1000) / 1000,
                    {
                        "tag": r["tag"],
                        "name": r.get("name") or display_tag(r["tag"].split("_(")[0]),
                        "series": _series(r["tag"]),
                        "images": r["count"],
                    },
                )
            )
    # Names the tagger knows that the library has none of: the image model
    # may still draw them, but there is no recipe to select. The listing is
    # the filtered one; these are held to the filter here.
    if len(scored) < limit:
        for name in (await tag_categories.load()).names:
            if name in seen or not sensitivity_filter.allowed(name):
                continue
            hay = set(_words(name))
            hit = sum(1 for w in q if w in hay)
            if hit == len(q):
                scored.append(
                    (
                        hit - 0.5,
                        {
                            "tag": name,
                            "name": display_tag(name.split("_(")[0]),
                            "series": _series(name),
                            "images": 0,
                        },
                    )
                )
    scored.sort(key=lambda x: -x[0])
    return [s for _, s in scored[:limit]]
