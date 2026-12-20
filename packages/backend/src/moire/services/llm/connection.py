"""The "llm_connection" settings row: which provider and model Moiré talks
to, and how to reach it. The key stays server-side: the API returns it
masked, and a masked value on update keeps the stored one (as ComfyUI's
headers do). Saving makes it the connection :func:`.client.config` reads.
"""

from __future__ import annotations

from typing import Any

from .. import app_settings
from . import client

ROW_ID = "llm_connection"
MASK = "••••"
FIELDS = ("provider", "model", "base_url", "api_key", "ca_bundle")


def clean(patch: dict[str, Any], current: dict[str, Any]) -> dict[str, Any]:
    """The row after ``patch``: known fields only, trimmed, the key kept when
    the patch carries the mask. Pure."""
    doc = {k: str(current.get(k) or "") for k in FIELDS}
    for k in FIELDS:
        if k not in patch:
            continue
        v = str(patch[k] or "").strip()
        if k == "api_key" and v == MASK:
            continue
        if k == "base_url":
            v = v.rstrip("/")
        doc[k] = v
    if doc["provider"] and doc["provider"] not in client.PROVIDERS:
        doc["provider"] = ""
    return doc


def public(doc: dict[str, Any]) -> dict[str, Any]:
    return {
        **{k: doc.get(k) or "" for k in FIELDS},
        "api_key": MASK if doc.get("api_key") else "",
    }


def providers() -> list[dict[str, Any]]:
    return [
        {
            "id": pid,
            "label": spec["label"],
            "key": spec["key"],
            "address": spec["address"],
            "default_address": spec.get("default_address", ""),
            "installed": client.installed(pid),
            "package": spec["package"].replace("_", "-"),
        }
        for pid, spec in client.PROVIDERS.items()
    ]


async def get() -> dict[str, Any]:
    return clean({}, await app_settings.read(ROW_ID) or {})


async def load() -> None:
    """At startup: the saved connection, if any, over the environment's."""
    doc = await get()
    client.use(doc if doc["provider"] else None)


async def update(patch: dict[str, Any]) -> dict[str, Any]:
    doc = clean(patch, await get())
    await app_settings.write(ROW_ID, doc)
    client.use(doc if doc["provider"] else None)
    return doc


async def draft(patch: dict[str, Any]) -> client.LlmConfig | None:
    """The connection a form would save, without saving it: to list models
    and test before Save."""
    return client.from_doc(clean(patch, await get()))
