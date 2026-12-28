"""Whether CivitAI is used at all, the user's API key for it, and the
workflow that downloads from it
(``app_settings`` row "civitai"). Off until the user turns it on: while off,
nothing asks CivitAI anything."""

from __future__ import annotations

from typing import Any

from .. import app_settings
from . import workflow as wf

ROW = "civitai"


async def _change(**values: Any) -> None:
    await app_settings.write(ROW, {**(await app_settings.read(ROW) or {}), **values})


async def enabled() -> bool:
    return bool((await app_settings.read(ROW) or {}).get("enabled"))


async def set_enabled(on: bool) -> None:
    await _change(enabled=bool(on))


async def guesses() -> bool:
    """Whether files nothing else tells of are looked for by their names,
    which CivitAI's search then sees. Off until asked for."""
    return bool((await app_settings.read(ROW) or {}).get("guess"))


async def set_guesses(on: bool) -> None:
    await _change(guess=bool(on))


async def api_key() -> str | None:
    """The user's: for asking CivitAI for a file, never sent elsewhere."""
    return (await app_settings.read(ROW) or {}).get("api_key") or None


async def set_api_key(key: str) -> None:
    """Empty: none."""
    await _change(api_key="".join(key.split()))


async def workflow() -> tuple[dict[str, Any], str | None]:
    """The download workflow, and the name of the user's own (None: the
    built-in one)."""
    own = (await app_settings.read(ROW) or {}).get("workflow")
    return (own["graph"], own["name"]) if own else (wf.BUILTIN, None)


async def set_workflow(graph: dict[str, Any] | None, name: str | None) -> None:
    """None: the built-in one again. Raises WorkflowError."""
    if graph is None:
        await _change(workflow=None)
        return
    wf.check(graph)
    await _change(workflow={"graph": graph, "name": (name or "").strip() or "Yours"})
