"""What a written prompt (:mod:`.writer`) and an edit (:mod:`.editor`) have in
common: the image and the notes sent with a message, what memory adds, and
several drafts asked for at once.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any

from ...database.db import async_conn
from ..generate.batches import private_image
from ..library import storage_fs
from ..metadata.model_names import ckpt_key
from ..tags import sensitivity_filter
from ..tags.image_tags import find_image
from ..tags.kinds import is_manual, is_prompt
from . import (
    advice,
    brief as brief_mod,
    brief_capture,
    brief_text,
    client,
    memory,
    pictures,
    progress,
    strengths,
)

log = logging.getLogger(__name__)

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


def call_list(items) -> list[dict[str, str]]:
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


def shown_images(out: dict[str, Any], found: dict[str, Any], wrote: bool) -> list[str]:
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


def reply_text(out: dict[str, Any]) -> str:
    """The model's words to the user, unless they name a hidden tag."""
    reply = str(out.get("reply") or "").strip()[:800]
    return reply if sensitivity_filter.text_allowed(reply) else ""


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


def history_text(conversation: str, brief: str = "") -> str:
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
        + brief_text.with_brief(conversation, brief)
        + "\n"
    )


async def turn_memory(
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


@dataclass(frozen=True)
class Message:
    """What the user sends the assistant and what goes with it, whichever way
    it is answered."""

    text: str
    #: Said in a conversation: the rest here is only read then, but for the
    #: images and the checkpoint.
    chat: bool = False
    conversation: str = ""
    brief: brief_mod.Brief | None = None
    #: Whether what it adds to the ``brief`` is read (not for the app's own).
    capture: bool = True
    private: bool = False
    ignore_memories: tuple[str, ...] = ()
    #: The library image it is about. ``attachment``: the user added it to
    #: the message, so it is never left out.
    reference_id: str | None = None
    attachment: bool = False
    #: What the user added to it (:func:`.pictures.attach`), in place of
    #: ``reference_id``.
    images: Sequence[bytes | str] = ()
    checkpoint: str | None = None
    #: The Generator the prompt is for, the conversation's key and whether its
    #: checkpoint is locked (:func:`.advice.turn`).
    workflow: str | None = None
    thread: str = ""
    checkpoint_locked: bool = False


@dataclass
class Turn:
    """A message about to be sent: what memory, earlier trials and its images
    add, and what must still hold at each send."""

    cfg: Any
    message: Message
    #: Notes for the request, "" for none.
    memories: str = ""
    #: The images shown with it, as message parts.
    visual: list[dict[str, Any]] = field(default_factory=list)
    #: The library image it is about, if that may be sent.
    reference_id: str | None = None
    check: Callable[[], Awaitable[None]] | None = None
    #: What the message adds to the brief, read while it is being sent.
    capture: brief_capture.Capture | None = None
    _recalled: Any = None
    _advice: advice.Turn | None = None

    @property
    def said(self) -> str:
        """What the app itself says of the checkpoint, which the reply holds."""
        return self._advice.said if self._advice else ""

    @contextmanager
    def sending(self) -> Iterator[None]:
        """While its requests go out: each checked first, and what the message
        adds to the brief read beside them."""
        m = self.message
        if m.chat and m.capture and not m.private:
            self.capture = brief_capture.Capture(self.cfg, m.text, m.brief)
        guard = client.before_send.set(self.check)
        try:
            yield
        finally:
            client.before_send.reset(guard)
            if self.capture:
                self.capture.cancel()

    def add_to(self, result: dict[str, Any]) -> dict[str, Any]:
        """``result`` with what the turn must keep of what it was told."""
        if self._recalled:
            result["used_memories"] = memory.used_ids(self._recalled)
        return self._advice.add_to(result) if self._advice else result


async def opened(
    cfg,
    message: Message,
    *,
    prompt: str,
    characters: list[str],
    vision: bool,
    text: str | None = None,
    check: Callable[[], Awaitable[None]] | None = None,
) -> Turn:
    """The turn of ``message`` over ``prompt``. ``text``: the part of it that
    is left to answer. ``check``: the app's own request, with this checked
    before each send and nothing recalled."""
    m = message
    text = m.text if text is None else text
    turn = Turn(cfg, m, reference_id=None if m.images else m.reference_id, check=check)
    if m.chat and check is None:
        (
            turn._recalled,
            turn.reference_id,
            turn.visual,
            turn.memories,
            turn.check,
        ) = await turn_memory(
            cfg,
            text,
            m.checkpoint,
            characters,
            m.private,
            m.ignore_memories,
            turn.reference_id,
            vision,
            m.attachment,
        )
        turn._advice = await advice.turn(
            text,
            cfg=cfg,
            prompt=prompt,
            checkpoint=m.checkpoint,
            workflow=m.workflow,
            thread=m.thread,
            locked=m.checkpoint_locked,
            private=m.private,
            ignore=m.ignore_memories,
            also=turn.check,
        )
        turn.memories = "\n\n".join(x for x in (turn.memories, turn._advice.text) if x)
        turn.check = turn._advice.check
    if m.images:
        turn.visual, turn.check = await pictures.attach(
            cfg, m.images, vision, turn.check
        )
    return turn


async def as_draft(index: int, call):
    """``call`` as draft ``index`` (0-based): its lookups say which."""
    progress.draft(index)
    return await call


async def some_of(calls: list) -> list:
    """Each variant that came back, a failed one left out; the first
    failure when none did."""
    return _kept(await asyncio.gather(*calls, return_exceptions=True))


def with_missing(
    variants: list[dict[str, Any]], asked: int, chat: bool
) -> dict[str, Any]:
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


async def proposals_of(run, n: int) -> tuple[list, int]:
    """``n`` edit proposals, the first on its own: one that asks for a
    character slot is the answer (the recommender ranks the picks), which
    the others would only repeat. With how many were asked for."""
    (head,) = await asyncio.gather(as_draft(0, run()), return_exceptions=True)
    if n == 1 or (isinstance(head, dict) and "slot" in head):
        return _kept([head]), 1
    rest = await asyncio.gather(
        *(as_draft(i, run()) for i in range(1, n)), return_exceptions=True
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
