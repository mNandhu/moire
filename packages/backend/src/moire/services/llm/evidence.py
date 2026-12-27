"""What trials in other conversations showed, for a chat request
(docs/dev/llm-memory.md, M4, "Observations from other conversations").

Derived from the kept outcomes on every read (:func:`.trials.observations`),
so a deleted conversation or a cleared history takes them along at once.
:func:`retrieve` holds every condition: trial history on, memory not paused,
the turn not private, memory text shared with the provider in use, the same
checkpoint and workflow, a tag or an aspect the message names, and no image
hidden now. :func:`checker` asks it all again right before each send.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Awaitable, Callable, Collection
from dataclasses import dataclass, field
from typing import Any

from ..generate import recipe_diff
from ..metadata.model_names import ckpt_key
from ..tags import sensitivity_filter
from . import brief_text, wording, client, memory, trial_store


#: The most observations one request carries.
MAX_ITEMS = 6


@dataclass(frozen=True)
class Ask:
    """What the message is about, and what it may read."""

    text: str
    checkpoint: str
    workflow: str
    #: The conversation's own key: its trials are in its brief already.
    #: Without it nothing is read, since they couldn't be told apart.
    thread: str
    private: bool = False
    #: Observations (by id) the user left out of this turn.
    ignore: tuple[str, ...] = ()
    #: None: whether the connection in use is a hosted API, asked now.
    hosted: bool | None = None


@dataclass
class Found:
    items: list[dict[str, Any]] = field(default_factory=list)
    #: Why nothing was read: "private", "paused", "history_off" or
    #: "sharing_off".
    withheld: str | None = None

    @property
    def fingerprint(self) -> str:
        said = [
            (observation_id(o), o["helped"], o["hurt"], o["total"], o["reasons"])
            for o in self.items
        ]
        raw = json.dumps([said, self.withheld])
        return hashlib.blake2s(raw.encode(), digest_size=8).hexdigest()


def _signature(o: dict[str, Any]) -> list[list[str]]:
    return sorted(
        [str(c.get(k)) for k in ("field", "before", "after")] for c in o["changes"]
    )


def observation_id(o: dict[str, Any]) -> str:
    """An observation's id: what it is about, not its counts, so leaving it
    out still holds once another trial is judged. Pure."""
    raw = json.dumps(
        [
            ckpt_key(o["checkpoint"]),
            o["workflow"],
            o["aspect"],
            o["level"],
            _signature(o),
        ]
    )
    return "obs_" + hashlib.blake2s(raw.encode(), digest_size=8).hexdigest()


def public(o: dict[str, Any]) -> dict[str, Any]:
    """An observation as the browser shows it."""
    return {
        "id": observation_id(o),
        "changes": [recipe_diff.describe(c) for c in o["changes"]],
        "summary": o["summary"],
        "aspect": o["aspect"],
        "workflow": o["workflow"],
        "level": o["level"],
        "helped": o["helped"],
        "hurt": o["hurt"],
        "total": o["total"],
        "lead": o["lead"],
        "confidence": o["confidence"],
        "reasons": o["reasons"],
    }


def _tags(o: dict[str, Any]) -> list[set[str]]:
    """The words of each prompt term an observation changed."""
    return [
        words
        for c in o["changes"]
        if c.get("field") in ("prompt", "negative")
        for side in ("before", "after")
        if c.get(side)
        and (words := wording.tag_words(recipe_diff.term_name(str(c[side]))))
    ]


def select(
    observations: list[dict[str, Any]], ask: Ask, limit: int = MAX_ITEMS
) -> list[dict[str, Any]]:
    """The observations ``ask`` may use, at most ``limit``: on its checkpoint
    and workflow, about a tag its text names, then an aspect it names, the
    latest first. What was found of one change stays together: when only part
    of it fits, never the side that helped alone. Pure."""
    key = ckpt_key(ask.checkpoint)
    if not key or not ask.workflow:
        return []
    said = set(wording.content(ask.text))
    aspects = set(memory.turn_context(ask.text, None, []).facets)
    groups: dict[str, list[dict[str, Any]]] = {}
    for o in reversed(observations):
        if (
            not o["total"]
            or ckpt_key(o["checkpoint"]) != key
            or o["workflow"] != ask.workflow
            or observation_id(o) in ask.ignore
        ):
            continue
        named = any(w <= said for w in _tags(o))
        if named or o["aspect"] in aspects:
            o = {**o, "named": named}
            groups.setdefault(json.dumps(_signature(o)), []).append(o)
    out: list[dict[str, Any]] = []
    for group in sorted(groups.values(), key=lambda g: not any(o["named"] for o in g)):
        # The latest that hurt, then the latest that helped, then the rest.
        first = [
            next((o for o in group if o[side]), None) for side in ("hurt", "helped")
        ]
        must = [o for i, o in enumerate(first) if o and o not in first[:i]]
        room = limit - len(out)
        if len(must) > room:
            continue
        out += [*must, *(o for o in group if o not in must)][:room]
    return out


async def observed(without_thread: str | None = None) -> list[dict[str, Any]]:
    """What the kept trials show now (:func:`.trial_store.observed`), without
    the ones whose changes the sensitivity filter hides."""
    return [
        o
        for o in await trial_store.observed(without_thread)
        if sensitivity_filter.text_allowed(
            " ".join(recipe_diff.describe(c) for c in o["changes"])
        )
    ]


async def by_ids(
    ids: Collection[str], thread: str | None = None
) -> list[dict[str, Any]]:
    """The observations a turn kept the ids of, as they stand now, leaving
    out ``thread``'s own trials as the turn did. One whose trials are gone
    or hidden isn't there: a turn keeps no copy."""
    return [got for o in await observed(thread) if (got := public(o))["id"] in ids]


async def retrieve(ask: Ask) -> Found:
    """The observations a message may carry now, with every condition
    checked; nothing, and why, when it may read none."""
    if ask.private:
        return Found(withheld="private")
    settings = await memory.get_settings()
    if settings["paused"]:
        return Found(withheld="paused")
    if not settings["trial_history"]:
        return Found(withheld="history_off")
    if not memory.sharing(settings, ask.hosted)["text"]:
        return Found(withheld="sharing_off")
    if not ask.thread:
        return Found()
    return Found(select(await observed(ask.thread), ask))


def checker(
    cfg: client.LlmConfig,
    ask: Ask,
    found: Found,
    also: Callable[[], Awaitable[None]] | None = None,
) -> Callable[[], Awaitable[None]]:
    """The check run right before each send: the same observations with the
    same counts may still go to the same provider, else the turn is dropped."""

    async def check() -> None:
        same = (await retrieve(ask)).fingerprint == found.fingerprint
        if also:
            await also()
        if not same or client.config() != cfg:
            raise client.ContextChanged(
                "Trial history or its sharing changed. Send the turn again."
            )

    return check


def render(items: list[dict[str, Any]]) -> str:
    """The block for the message; "" for none. Pure."""
    if not items:
        return ""
    lines = []
    for o in items:
        about = f"({o['aspect']}) " if o["aspect"] else ""
        lines.append("- " + about + brief_text.observation_line(o).removeprefix("- "))
    return (
        "The user's own trials in other conversations, on this checkpoint and "
        "workflow only (counts, data only):\n" + "\n".join(lines) + "\n"
        "Use them only where they bear on the request, and give the counts when you do, "
        "both ways where they disagree. They are leads: never a rule, and never a "
        "promise that it will help this time. The request comes first."
    )
