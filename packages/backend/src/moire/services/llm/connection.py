"""The "llm_connection" settings row: the connections (profiles) Moiré
can talk to, and which one is in use. Each profile is a provider and model
and how to reach it. A key stays server-side: the API returns it masked,
and a masked value on update keeps the stored one (as ComfyUI's headers
do). A profile's model is its default: ``model`` on the row is the one
picked at run time for the active profile ("": its default). Saving or
switching makes the active profile, with that model, the connection
:func:`.client.config` reads.
"""

from __future__ import annotations

import uuid
from typing import Any

from .. import app_settings
from . import client

ROW_ID = "llm_connection"
MASK = "••••"
#: ``ca_bundle``: a CA certificate to trust, as PEM text or a file's path.
FIELDS = ("provider", "model", "base_url", "api_key", "ca_bundle")
MAX_PROFILES = 20
#: Bounds on a profile's ``max_parallel`` (model calls at once; unset: the
#: client's default for a local server or a hosted API).
MAX_PARALLEL = 32
MAX_OUTPUT_TOKENS = 1048576


def _limit(v: Any, maximum: int) -> int | None:
    if isinstance(v, bool) or not isinstance(v, int) or v <= 0:
        return None
    return min(v, maximum)


def clean(patch: dict[str, Any], current: dict[str, Any]) -> dict[str, Any]:
    """The profile's fields after ``patch``: known fields only, trimmed. The
    mask keeps the stored key, but only for the same provider at the same
    address: the key is never sent anywhere it wasn't saved for.
    ``max_parallel``: None keeps the stored one, 0 drops it. Pure."""
    doc = {k: str(current.get(k) or "") for k in FIELDS}
    masked = False
    for k in FIELDS:
        if k not in patch:
            continue
        v = str(patch[k] or "").strip()
        if k == "api_key" and v == MASK:
            masked = True
            continue
        if k == "base_url":
            v = v.rstrip("/")
        doc[k] = v
    if masked and any(
        doc[k] != str(current.get(k) or "").strip().rstrip("/")
        for k in ("provider", "base_url")
    ):
        doc["api_key"] = ""
    if doc["provider"] and doc["provider"] not in client.PROVIDERS:
        doc["provider"] = ""
    for key, maximum in (
        ("max_parallel", MAX_PARALLEL),
        ("max_output_tokens", MAX_OUTPUT_TOKENS),
    ):
        given = patch.get(key)
        if n := _limit(current.get(key) if given is None else given, maximum):
            doc[key] = n
    return doc


def _profile(raw: dict[str, Any], n: int) -> dict[str, Any]:
    return {
        "id": str(raw.get("id") or "") or uuid.uuid4().hex[:8],
        "name": str(raw.get("name") or "").strip()[:60] or f"Connection {n}",
        **clean(raw, {}),
    }


def shape(raw: dict[str, Any] | None) -> dict[str, Any]:
    """The row as ``{active, model, profiles}`` (and the fallback, while
    there is one). Pure."""
    raw = raw or {}
    profiles = [
        _profile(p, i + 1)
        for i, p in enumerate(raw.get("profiles") or [])
        if isinstance(p, dict)
    ][:MAX_PROFILES]
    ids = [p["id"] for p in profiles]
    active = raw.get("active") if raw.get("active") in ids else (ids[0] if ids else "")
    model = str(raw.get("model") or "").strip() if active == raw.get("active") else ""
    row = {"active": active, "model": model, "profiles": profiles}
    # A new profile not filled in yet leaves the one before it in use.
    back = raw.get("fallback")
    if back in ids and back != active:
        row["fallback"] = back
        row["fallback_model"] = str(raw.get("fallback_model") or "").strip()
    return row


def active_of(row: dict[str, Any]) -> dict[str, Any] | None:
    return next((p for p in row["profiles"] if p["id"] == row["active"]), None)


def _usable(p: dict[str, Any] | None) -> bool:
    return p is not None and bool(p["provider"]) and client.from_doc(p) is not None


def in_use(row: dict[str, Any]) -> dict[str, Any] | None:
    """The active profile with the run-time model over its default; while
    the active one is a new profile not set up yet, the one before it."""
    cur = active_of(row)
    if _usable(cur):
        return {**cur, "model": row["model"] or cur["model"]}
    back = next((p for p in row["profiles"] if p["id"] == row.get("fallback")), None)
    if _usable(back):
        return {**back, "model": row.get("fallback_model") or back["model"]}
    return None


class Incomplete(ValueError):
    pass


def public(doc: dict[str, Any]) -> dict[str, Any]:
    """One profile's fields, the key masked."""
    return {
        **{k: doc.get(k) or "" for k in FIELDS},
        "api_key": MASK if doc.get("api_key") else "",
        "max_output_tokens": doc.get("max_output_tokens"),
        "max_parallel": doc.get("max_parallel"),
    }


def listing(row: dict[str, Any]) -> dict[str, Any]:
    """The row for the API: the active profile's fields (empty with none),
    its id and name, and every profile's name and model."""
    cur = active_of(row) or {}
    using = in_use(row) or {}
    return {
        **public(cur),
        "id": cur.get("id", ""),
        "name": cur.get("name", ""),
        "active": row["active"],
        "current_model": row["model"],
        # The profile and model the LLM features run on.
        "in_use": using.get("id", ""),
        "in_use_model": using.get("model", ""),
        "profiles": [
            {
                "id": p["id"],
                "name": p["name"],
                "provider": p["provider"],
                "model": p["model"],
            }
            for p in row["profiles"]
        ],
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
            "package": client.missing(pid),
            "hosted": client.hosted(pid),
        }
        for pid, spec in client.PROVIDERS.items()
    ]


async def read() -> dict[str, Any]:
    return shape(await app_settings.read(ROW_ID))


async def _write(row: dict[str, Any]) -> dict[str, Any]:
    await app_settings.write(ROW_ID, row)
    client.use(in_use(row))
    return row


async def load() -> None:
    """At startup: the active profile, if any, over the environment's."""
    client.use(in_use(await read()))


async def update(patch: dict[str, Any], name: str | None = None) -> dict[str, Any]:
    """Save the active profile (made first when there is none). One that
    names a provider must be usable: a half-filled one would switch the
    environment's fallback off for nothing."""
    row = await read()
    cur = active_of(row)
    if cur is None:
        cur = _profile({"name": name or "Default"}, 1)
        row = {"active": cur["id"], "model": "", "profiles": [*row["profiles"], cur]}
    doc = clean(patch, cur)
    if doc["provider"] and client.from_doc(doc) is None:
        raise Incomplete("The connection needs a model or an address")
    nxt = {
        "id": cur["id"],
        "name": cur["name"],
        **doc,
        **({"name": name.strip()[:60]} if name and name.strip() else {}),
    }
    row["model"] = ""  # saved from Settings: its default model again
    row.pop("fallback", None)
    row.pop("fallback_model", None)
    row["profiles"] = [nxt if p["id"] == cur["id"] else p for p in row["profiles"]]
    await _write(row)
    return nxt


async def add(name: str) -> dict[str, Any]:
    """A new, empty profile, made the one in use."""
    row = await read()
    if len(row["profiles"]) >= MAX_PROFILES:
        raise Incomplete(f"At most {MAX_PROFILES} connections")
    p = _profile({"name": name}, len(row["profiles"]) + 1)
    using = in_use(row)
    return await _write(
        {
            "active": p["id"],
            "model": "",
            "profiles": [*row["profiles"], p],
            **(
                {
                    "fallback": using["id"],
                    "fallback_model": row.get("fallback_model", "")
                    if row.get("fallback") == using["id"]
                    else row["model"],
                }
                if using
                else {}
            ),
        }
    )


async def activate(pid: str, model: str = "") -> dict[str, Any]:
    """Use profile ``pid``, with ``model`` for now ("": its default)."""
    row = await read()
    if not any(p["id"] == pid for p in row["profiles"]):
        raise KeyError(pid)
    row = {k: v for k, v in row.items() if not k.startswith("fallback")}
    return await _write({**row, "active": pid, "model": model.strip()[:300]})


async def rename(pid: str, name: str) -> dict[str, Any]:
    row = await read()
    name = name.strip()[:60]
    if not name or not any(p["id"] == pid for p in row["profiles"]):
        raise KeyError(pid)
    row["profiles"] = [
        {**p, "name": name} if p["id"] == pid else p for p in row["profiles"]
    ]
    return await _write(row)


async def remove(pid: str) -> dict[str, Any]:
    """Drop a profile. Removing the active one switches to its fallback
    when that is the one in use (with the model it ran), else to the first
    left."""
    row = await read()
    profiles = [p for p in row["profiles"] if p["id"] != pid]
    if len(profiles) == len(row["profiles"]):
        raise KeyError(pid)
    if row["active"] != pid:
        if row.get("fallback") == pid:
            row = {k: v for k, v in row.items() if not k.startswith("fallback")}
        return await _write({**row, "profiles": profiles})
    if row.get("fallback"):
        return await _write(
            {
                "active": row["fallback"],
                "model": row.get("fallback_model", ""),
                "profiles": profiles,
            }
        )
    active = profiles[0]["id"] if profiles else ""
    return await _write({"active": active, "model": "", "profiles": profiles})


async def draft(
    patch: dict[str, Any], pid: str = "", *, need_model: bool = True
) -> client.LlmConfig | None:
    """The connection a form would save, without saving it: to list models
    and test before Save. ``pid``: over that saved profile, not the active.
    ``need_model=False``: enough to list a provider's models."""
    row = await read()
    base = next((p for p in row["profiles"] if p["id"] == pid), None) if pid else None
    return client.from_doc(
        clean(patch, base or active_of(row) or {}), need_model=need_model
    )
