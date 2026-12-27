"""One proposal of an edit: the model's answers, the searches, lookups and
second tries between them, and the checked result.
"""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field, replace
from typing import Any

from ..characters import pages
from ..tags import sensitivity_filter
from ..tags.names import canonical_name, display_tag
from . import brief as brief_mod, clash, client, progress, weights
from .changes import (
    as_in,
    pending_tags,
    proposed_edits,
    raw_edits,
    rebase,
    recovery_options,
    resolve_cast,
    same_kind,
    tag_options,
    trace_line,
    unknown_tags,
    validated_changes,
)
from .clash import rivals
from .edit_prompts import (
    CHAT_EDIT_SCHEMA,
    EDIT_HINT,
    EDIT_SCHEMA,
    LIBRARY_FAILED,
    LIBRARY_FOLLOW,
    LOOKUP_FOLLOW,
    REPEATED,
    opened_schema,
)
from .open_suggestion import OpenSuggestion, REPLY, RESTARTED, START_OVER
from .replies import (
    PROMISED,
    WEIGHED,
    direct_edit,
    mentions,
    reconciled,
    says_done,
    states,
    suggested,
)
from .tools import Session
from .turns import call_list, reply_text, shown_images
from ..metadata.prompt_parse import prompt_pieces
from .vocab import Grounding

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


#: What of a step's answer can't be used, with why (:class:`RunStep`).
TURNED_DOWN = "turned_down"


#: A message that asks for the recipe to be left alone.
_LEAVE_IT = re.compile(
    r"(?:^|[.!?]\s+)(?:please )?(?:don['’]t|do not)\s+"
    r"(?:change|edit|modify)\s+anything(?: yet)?[.!]?$",
    re.I,
)


@dataclass
class _Answers:
    """One proposal while it is asked for: the last answer, and what came of
    those before it."""

    out: dict[str, Any]
    session: Session
    #: The message is a command, or asks for no change at all.
    direct: bool
    read_only: bool
    #: The images to show, and the search and lookups the answer asks for.
    show: list = field(default_factory=list)
    wanted: dict[str, Any] | None = None
    queries: list[str] = field(default_factory=list)
    #: The second tries made so far, each once.
    tried: set[str] = field(default_factory=set)
    #: What landed before a closer look.
    first: list = field(default_factory=list)
    first_negative: list = field(default_factory=list)
    looked: bool = False
    trace: list[str] = field(default_factory=list)


@dataclass
class _Checked:
    """What of an answer can be had."""

    changes: list[dict[str, str]]
    negative: list[dict[str, str]]
    cast: list[str]
    #: Whether it asked for other characters, and whether they are.
    ops: bool
    recast: bool
    weighed: weights.Weighed
    #: The weights that change, each under its tag's name.
    made: list[dict[str, str]]
    #: Proposed tags left out, and why.
    held: dict[str, str]
    #: The same of a step's weights.
    turned: list[tuple[str, str]]

    @property
    def landed(self) -> bool:
        return bool(self.changes or self.negative or self.made or self.recast)


@dataclass
class Edit:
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
    strength: weights.WeightAsk | None = None
    #: The step of a run it is, and the weights such a step can set, whatever
    #: the goal is about.
    step: RunStep | None = None
    scale: weights.WeightAsk | None = None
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
                "" if as_in(change["before"], list(stay)) in stay else change["before"]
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
                elif before and self.tags.count(as_in(before, self.tags)) != 1:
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
            schema=opened_schema(schema) if self.open else schema,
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
        a = _Answers(
            out,
            session=Session(lookup=lambda queries: tag_options(g, queries)),
            direct=self.chat and direct_edit(self.text),
            read_only=self.chat and bool(_LEAVE_IT.search(self.text.strip())),
        )
        a.show = self._show(out, a.session.found, [])
        for left in range(ROUNDS, 0, -1):
            self._note_response(a, f"Response {ROUNDS - left + 1}")
            if self.meant and not proposed_edits(a.out):
                # A weight is all it wants: nothing to look up or put right.
                break
            notes, fresh = await self._next_notes(a)
            if not notes:
                break
            last = left == 1 or not fresh
            msgs = [
                *msgs,
                {"role": "assistant", "content": json.dumps(a.out)},
                {"role": "user", "content": "\n\n".join([*notes, self._next(last)])},
            ]
            earlier = pending_tags(proposed_edits(a.out), self.tags)
            a.out = await self.ask(msgs)
            # A later round may edit what an earlier one proposed: that
            # tag isn't in the prompt yet, so the edit is an addition.
            rebased = rebase(a.out, earlier, self.tags)
            if rebased:
                a.first = [
                    c
                    for c in a.first
                    if not (isinstance(c, dict) and c.get("after") in rebased)
                ]
                if self.chat:
                    trace_line(
                        a.trace, "Rebased on an earlier proposal", sorted(rebased)
                    )
            a.show = self._show(a.out, a.session.found, a.show)
            if last:
                self._note_response(a, "Final response")
                break
        return await self._concluded(a, msgs)

    def _note_response(self, a: _Answers, label: str) -> None:
        if self.chat:
            trace_line(a.trace, label, raw_edits(a.out) or "No edits returned")

    async def _next_notes(self, a: _Answers) -> tuple[list[str], bool]:
        """What the model is told before it answers again, none when its
        answer stands: one second try (:data:`_SECOND_TRIES`), and what its
        search and its lookup found. With whether any of it is new."""
        a.wanted, a.queries = self._library(a.out), self._queries(a.out)
        notes: list[str] = []
        fresh = False
        for name, said, note in _SECOND_TRIES:
            if name not in a.tried and (told := note(self, a)):
                a.tried.add(name)
                notes.append(told)
                trace_line(a.trace, "Retry", said)
                fresh = True
                break
        else:
            if self._needs_a_closer_look(a):
                run, _ = self._from_scratch(a.out)
                a.queries, a.first, a.first_negative = run._retry(
                    a.out, a.session.found
                )
                if a.queries:
                    a.tried.add("closer look")
        if a.wanted:
            result = await a.session.call("find_images", a.wanted)
            notes.append(self._found_note(result))
            fresh = fresh or not result.get("repeated")
        if a.queries:
            result = await a.session.call("lookup_tags", {"queries": a.queries})
            notes.append(self._looked_note(result))
            if not result.get("repeated"):
                fresh = a.looked = True
        return notes, fresh

    def _is_empty(self, a: _Answers) -> bool:
        """An answer that does nothing at all, to a message that lets it."""
        return not (
            a.read_only
            or a.tried & {"no operations", "false claim"}
            or a.wanted
            or a.queries
            or raw_edits(a.out)
            or a.show
        )

    def _no_operations(self, a: _Answers) -> str | None:
        if not (self._is_empty(a) and a.direct):
            return None
        return (
            "The request asks for an edit but your response had no operations. "
            "Check every requested item against the editable recipe. Return the operations "
            "in the structured fields. If nothing can change, explain why without claiming success."
        )

    def _nothing_in_place(self, a: _Answers) -> str | None:
        out = a.out
        if (
            out.get(START_OVER) is not True
            or a.read_only
            or a.wanted
            or a.queries
            or proposed_edits(out)
            or out.get(weights.KEY)
            or self._settled(out)
        ):
            return None
        return (
            f"You set {START_OVER}, so none of the suggestion is left, and returned "
            "nothing in its place. If the request says what it wants now, return "
            "that as changes, the main subject first. If it only rejects the "
            "suggestion, answer the same again."
        )

    def _false_claim(self, a: _Answers) -> str | None:
        if not (self._is_empty(a) and self.chat):
            return None
        reply = reply_text(a.out)
        if not (
            says_done(reply)
            or says_done(reply, PROMISED)
            or (self.strength and says_done(reply, WEIGHED))
        ):
            return None
        return (
            "Your reply says a change was made but your response had no operations, so "
            "nothing changed. If the request asks for that change, return its operations "
            "in the structured fields. If it doesn't, answer again without claiming one."
        )

    def _needs_a_closer_look(self, a: _Answers) -> bool:
        return not (
            a.wanted
            or a.queries
            or "closer look" in a.tried
            or a.read_only
            or self._settled(a.out)
            or unknown_tags(proposed_edits(a.out), self.g)
        )

    async def _concluded(self, a: _Answers, msgs: list) -> dict[str, Any]:
        """The checked result of the last answer."""
        out, trace = a.out, a.trace
        asked = proposed_edits(out)
        if a.first:
            # What landed before the closer look stays, whatever came after.
            again = out.get("changes")
            out["changes"] = [*(again if isinstance(again, list) else []), *a.first]
            out["negative_add"] = [*(out.get("negative_add") or []), *a.first_negative]
        rules = await self.rules() if self.rules else None
        if a.read_only and raw_edits(out):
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
            trace_line(trace, "Edits held", "The user asked to leave the recipe alone")
        run, scratch = self._from_scratch(out)
        recovery = (
            not a.read_only
            and bool(unknown_tags(proposed_edits(out), self.g))
            and not self._settled(out)
        )
        if recovery:
            out = await run._recover(out, msgs, rules, trace)
        # Found images it didn't point at are shown only for an answer that
        # changes nothing (a search was the answer).
        shown = shown_images(
            {"show": a.show},
            a.session.found,
            wrote=bool(proposed_edits(out) or out.get(weights.KEY)),
        )
        result = await run.finish(
            out,
            asked,
            shown,
            a.session.said(),
            a.looked,
            trace if self.chat else None,
            rules=rules,
            recovery=recovery,
        )
        if self.chat:
            if "no operations" in a.tried and not raw_edits(out) and not shown:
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
            wanted = proposed_edits(out) or out.get(weights.KEY) or self._settled(out)
            result[START_OVER] = RESTARTED if landed or not wanted else REPLY
        return result

    def _from_scratch(self, out: dict[str, Any]) -> tuple[Edit, bool]:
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
                for tag in await asyncio.to_thread(recovery_options, g, name):
                    if tag in existing:
                        continue
                    replace = (
                        source
                        and section not in {"other", "unknown", "library"}
                        and section == g.section(tag)
                        and same_kind(source, tag, self.tags)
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
        trace_line(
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
            (self.chat and (reply_text(out) or found))
            or (self.open and out.get("reason"))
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
            drop = await clash.clashes(
                self.cfg,
                result,
                self.text,
                lambda tag, other: other in added and rivals(self.g, tag, other),
            )
        else:
            drop = await clash.clashes(self.cfg, result, self.text)
        # Never what they asked for by name.
        direct = direct_edit(self.text)
        undone = [
            t for t in drop if t in added and not (direct and mentions(self.text, t))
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
        reply = reply_text(out) if self.chat else ""
        slot = out.get("recommend_slot", 0)
        if type(slot) is int and slot > 0:
            changes = await self.unclashed(self._valid(out, rules, {}, trace), calls)
            return {
                "calls": calls,
                "slot": slot,
                "changes": [
                    *changes,
                    *self._weighed(out, changes, rules, trace).prompt,
                ],
                # What it said beside asking for a character (an answer to
                # the rest of the message), kept on each pick.
                "reply": reply,
                "images": shown,
            }
        got = await self._checked(out, calls, rules, trace)
        exception = bool(
            rules and rules.allows_avoid_exception() and proposed_edits(out)
        )
        reason = self._reason(out, got, reply, shown, looked, recovery or exception)
        if self.chat:
            reply = self._worded(out, got, reply, trace, recovery, exception)
        weighed = got.weighed
        return {
            **(
                {"reply": reply, "images": shown, "calls": call_list(calls)}
                if self.chat
                else {}
            ),
            "changes": [*got.changes, *weighed.prompt],
            "negative": [*got.negative, *weighed.negative],
            "characters": got.cast,
            "reason": reason,
            # What the model asked for that no tag list knows: shown, not added.
            "dropped": [
                t
                for t in unknown_tags(asked, self.g)
                if sensitivity_filter.text_allowed(t)
            ],
            **(
                {
                    TURNED_DOWN: [
                        *got.turned,
                        *self._turned_down([*got.changes, *got.negative], got.held),
                    ]
                }
                if self.step
                else {}
            ),
        }

    def _valid(
        self,
        out: dict[str, Any],
        rules: brief_mod.Rules | None,
        held: dict[str, str],
        trace: list[str] | None,
    ) -> list[dict[str, str]]:
        """The answer's changes that can be made and that the brief allows;
        ``held`` gets the rest of those, with why."""
        changes = validated_changes(out.get("changes") or [], self.tags, self.g, trace)
        kept, left = brief_mod.check(changes, rules)
        for c, why in left:
            held[c["after"] or c["before"]] = why
            if trace is not None:
                trace_line(trace, "Rejected (" + why + ")", c)
        return kept

    def _weighed(
        self,
        out: dict[str, Any],
        changes: list[dict[str, str]],
        rules: brief_mod.Rules | None,
        trace: list[str] | None,
    ) -> weights.Weighed:
        """The weights asked for beside ``changes``: no part of the clash
        check, which reads what is drawn and not how strongly."""
        if not self.strength:
            return weights.Weighed()
        done = self.strength.resolve(out.get(weights.KEY), changes, rules)
        for op, why in done.left if trace is not None else ():
            trace_line(trace, "Weight left (" + why + ")", op)
        return done

    def _step_weights(
        self,
        done: weights.Weighed,
        changes: list[dict[str, str]],
        rules: brief_mod.Rules | None,
    ) -> list[tuple[str, str]]:
        """Adds what a step's answer meant as a weight, and says what of it
        can't be had."""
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

    async def _cast(self, out: dict[str, Any]) -> tuple[list[str], bool]:
        """The characters after the answer's changes of them, and whether it
        asked for any."""
        ops = out.get("cast_changes")
        if ops and self.scratch and isinstance(ops, list):
            # A character only the suggestion had is gone with it.
            ops = [
                op
                for op in ops
                if not isinstance(op, dict)
                or op.get("name")
                or op.get("slot") in range(1, len(self.characters) + 1)
            ]
        if not ops:
            return self.characters, False
        return resolve_cast(self.characters, ops, await pages.listing()), True

    async def _checked(
        self,
        out: dict[str, Any],
        calls: list,
        rules: brief_mod.Rules | None,
        trace: list[str] | None,
    ) -> _Checked:
        """What of the answer can be had: grounded, held to the brief, read
        for contradictions and with its weights."""
        cast, ops = await self._cast(out)
        held: dict[str, str] = {}
        changes = self._valid(out, rules, held, trace)
        positive = (set(self.tags) - {c["before"] for c in changes}) | {
            c["after"] for c in changes
        }
        negative = validated_changes(
            [
                {"before": "", "after": t}
                for t in out.get("negative_add") or []
                if isinstance(t, str)
            ],
            [*self.negative_tags, *positive],
            self.g,
            trace,
        )
        checked = await self.unclashed(changes, calls)
        for c in changes:
            if c not in checked:
                held.setdefault(c["after"] or c["before"], "it clashed with the prompt")
                if trace is not None:
                    trace_line(trace, "Rejected (conflict)", c)
        weighed = self._weighed(out, checked, rules, trace)
        turned = self._step_weights(weighed, checked, rules) if self.step else []
        recast = cast != self.characters
        if trace is not None:
            trace_line(
                trace,
                "Validated",
                {
                    "prompt": [*checked, *weighed.prompt],
                    "negative": [*negative, *weighed.negative],
                    **({"characters": cast} if recast else {}),
                },
            )
        return _Checked(
            checked, negative, cast, ops, recast, weighed, weighed.named(), held, turned
        )

    def _reason(
        self,
        out: dict[str, Any],
        got: _Checked,
        reply: str,
        shown: list[str],
        looked: bool,
        unfounded: bool,
    ) -> str:
        """Why, in the model's words, else in the app's. ``unfounded``: what
        landed isn't what the model gave its reason for."""
        weighed = got.weighed
        reason = str(out.get("reason") or "")[:400]
        if unfounded or not sensitivity_filter.text_allowed(reason):
            reason = ""
        if not reason and (looked or self.reference_id) and got.changes:
            reason = self._more_common(got.changes)
        if not got.landed and not reply and not shown:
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
        return reason

    def _more_common(self, changes: list[dict[str, str]]) -> str:
        """The first replacement by a tag with more posts, as a reason."""
        known = self.g.danbooru.tags
        for change in changes:
            before, after = change["before"], change["after"]
            if before in known and after in known:
                old, new = known[before][1], known[after][1]
                if old < new:
                    return (
                        f"{after} occurs in {new:,} local vocabulary posts versus {old:,} for {before}. "
                        "The more common tag may be easier for the model to interpret."
                    )
        return ""

    def _worded(
        self,
        out: dict[str, Any],
        got: _Checked,
        reply: str,
        trace: list[str] | None,
        recovery: bool,
        exception: bool,
    ) -> str:
        """The reply held to what of the answer landed."""
        before = reply
        changes, negative, weighed = got.changes, got.negative, got.weighed
        for t in unknown_tags(proposed_edits(out), self.g):
            got.held.setdefault(t, "not a tag the app knows")
        # Read as validation reads them: an alias as its tag.
        spelled: dict[str, set[str]] = {}
        for c in proposed_edits(out):
            after = c.get("after", "") if isinstance(c, dict) else c
            for name, kind, _ in prompt_pieces(after if isinstance(after, str) else ""):
                if kind == "tag":
                    for tag in self.g.status(name)["tag"].split(", "):
                        spelled.setdefault(tag, set()).add(name)
        describing_reference = (
            self.reference_id
            and not direct_edit(self.text)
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
        wanted = bool(proposed_edits(out) or got.ops)
        if self.strength and (not got.landed or weighed.capped):
            reply = " ".join(
                x for x in re.split(r"(?<=[.!?])\s+", reply) if not states(WEIGHED, x)
            )
        if weighed.said and not wanted and not got.landed:
            # Only a weight was asked for: why it stays is the answer.
            none = weighed.said.pop(0)
            wanted = True
        reply = reconciled(
            reply,
            [t for t in spelled if t not in self.tags],
            [*changes, *got.made],
            negative,
            got.held,
            got.recast,
            none if wanted else "Nothing was changed.",
            spelled,
            failed=wanted,
        )
        if self.strength and not got.landed:
            weighed.said += self.strength.unsaid(reply)
        reply = " ".join(x for x in (reply, *weighed.said) if x)
        if reply != before and trace is not None:
            trace_line(trace, "Reply reconciled", "with the validated edits")
        return reply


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


#: The second tries an answer can get, the first that fits: its name, what the
#: diagnostics say of it, and what the model is told (None: it doesn't fit).
_SECOND_TRIES: tuple[tuple[str, str, Callable[[Edit, _Answers], str | None]], ...] = (
    (
        "no operations",
        "Explicit edit request received no operations",
        Edit._no_operations,
    ),
    (
        "nothing in place",
        "Started over with nothing in its place",
        Edit._nothing_in_place,
    ),
    (
        "false claim",
        "The reply claimed a change it did not return",
        Edit._false_claim,
    ),
)
