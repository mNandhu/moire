"""Whether CivitAI is used at all (``app_settings`` row "civitai"): off until
the user turns it on. While off, nothing asks CivitAI anything."""

from __future__ import annotations

from .. import app_settings

ROW = "civitai"


async def enabled() -> bool:
    return bool((await app_settings.read(ROW) or {}).get("enabled"))


async def set_enabled(on: bool) -> None:
    await app_settings.write(ROW, {"enabled": bool(on)})
