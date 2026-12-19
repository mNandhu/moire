"""An OpenAI-compatible chat client: vLLM, llama.cpp's server, Ollama's
``/v1``, LM Studio and hosted APIs all speak ``/models`` and
``/chat/completions``.

POC: the connection comes from the environment only (``LLM_BASE_URL``,
``LLM_API_KEY``, ``LLM_MODEL``, ``LLM_CA_BUNDLE`` for a self-signed server).
Unset ``LLM_BASE_URL`` and every LLM feature is off.

What a model can do is measured, not guessed from its name: :func:`probe`
sends a tiny picture whose answer can't come from the text alone.

JSON replies: a strict ``json_schema`` alone lets some models pad with
whitespace until the token limit, so every call also spells the shape out in
the prompt (``hint``), falls back to ``json_object`` mode, and parses
tolerantly (code fences, text around the object).
"""

from __future__ import annotations

import base64
import io
import json
import re
import time
from dataclasses import dataclass
from typing import Any

import httpx

from moire.core.config import settings


class LlmError(RuntimeError):
    pass


@dataclass(frozen=True)
class LlmConfig:
    base_url: str
    api_key: str
    model: str
    ca_bundle: str


def config() -> LlmConfig | None:
    base = settings.llm_base_url.strip().rstrip("/")
    if not base:
        return None
    return LlmConfig(
        base_url=base,
        api_key=settings.llm_api_key.strip(),
        model=settings.llm_model.strip(),
        ca_bundle=settings.llm_ca_bundle.strip(),
    )


def _client(cfg: LlmConfig, timeout: float = 120) -> httpx.AsyncClient:
    headers = {"Authorization": f"Bearer {cfg.api_key}"} if cfg.api_key else {}
    return httpx.AsyncClient(
        base_url=cfg.base_url,
        headers=headers,
        timeout=timeout,
        verify=cfg.ca_bundle or True,
    )


async def models(cfg: LlmConfig) -> list[str]:
    async with _client(cfg, timeout=15) as c:
        r = await c.get("/models")
    r.raise_for_status()
    return [m["id"] for m in r.json().get("data", []) if m.get("id")]


_model_cache: dict[str, tuple[float, str]] = {}


async def model_id(cfg: LlmConfig) -> str:
    """The configured model, else the server's first one (a single-model
    server, the common local case)."""
    if cfg.model:
        return cfg.model
    hit = _model_cache.get(cfg.base_url)
    if hit and time.time() - hit[0] < 300:
        return hit[1]
    ids = await models(cfg)
    if not ids:
        raise LlmError("The server lists no models")
    _model_cache[cfg.base_url] = (time.time(), ids[0])
    return ids[0]


def image_part(data: bytes, mime: str) -> dict[str, Any]:
    return {
        "type": "image_url",
        "image_url": {"url": f"data:{mime};base64," + base64.b64encode(data).decode()},
    }


def _probe_image() -> bytes:
    from PIL import Image, ImageDraw

    im = Image.new("RGB", (64, 64), (220, 30, 30))
    ImageDraw.Draw(im).ellipse((16, 16, 48, 48), fill=(30, 60, 220))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


_probe_cache: dict[tuple[str, str], dict[str, Any]] = {}


async def probe(cfg: LlmConfig, *, fresh: bool = False) -> dict[str, Any]:
    """``{model, vision}``: whether the model read a red square with a blue
    circle. A server that rejects image parts, or a wrong answer, is text
    only."""
    model = await model_id(cfg)
    key = (cfg.base_url, model)
    if not fresh and key in _probe_cache:
        return _probe_cache[key]
    vision = False
    try:
        out = await chat_json(
            cfg,
            [
                {
                    "role": "user",
                    "content": [
                        image_part(_probe_image(), "image/png"),
                        {
                            "type": "text",
                            "text": "The background colour and the shape's colour, one word each.",
                        },
                    ],
                }
            ],
            schema={
                "type": "object",
                "additionalProperties": False,
                "required": ["background", "shape"],
                "properties": {
                    "background": {"type": "string"},
                    "shape": {"type": "string"},
                },
            },
            hint='{"background": "...", "shape": "..."}',
            max_tokens=60,
            temperature=0,
        )
        vision = (
            "red" in str(out.get("background", "")).lower()
            and "blue" in str(out.get("shape", "")).lower()
        )
    except (LlmError, httpx.HTTPError):
        vision = False
    got = {"model": model, "vision": vision}
    _probe_cache[key] = got
    return got


def parse_json(text: str) -> dict[str, Any]:
    s = text.strip()
    s = re.sub(r"^```(?:json)?\s*|\s*```$", "", s)
    try:
        out = json.loads(s)
    except json.JSONDecodeError:
        start, end = s.find("{"), s.rfind("}")
        if start < 0 or end <= start:
            raise LlmError("The model's reply holds no JSON object") from None
        try:
            out = json.loads(s[start : end + 1])
        except json.JSONDecodeError as e:
            raise LlmError(f"The model's reply isn't valid JSON: {e}") from None
    if not isinstance(out, dict):
        raise LlmError("The model's reply isn't a JSON object")
    return out


async def chat_json(
    cfg: LlmConfig,
    messages: list[dict[str, Any]],
    *,
    schema: dict[str, Any],
    hint: str,
    name: str = "reply",
    max_tokens: int = 1500,
    temperature: float = 0.2,
) -> dict[str, Any]:
    """One structured reply. ``hint`` is the shape with placeholders only
    (``"..."``): an example with real values primes the model to repeat
    them."""
    model = await model_id(cfg)
    msgs = [*messages]
    last = msgs[-1]
    note = f"\nReply with JSON only, in this shape: {hint}"
    if isinstance(last.get("content"), str):
        msgs[-1] = {**last, "content": last["content"] + note}
    else:
        msgs[-1] = {
            **last,
            "content": [*last["content"], {"type": "text", "text": note}],
        }
    modes: list[dict[str, Any] | None] = [
        {
            "type": "json_schema",
            "json_schema": {"name": name, "schema": schema, "strict": True},
        },
        {"type": "json_object"},
        None,
    ]
    err: Exception | None = None
    async with _client(cfg) as c:
        for fmt in modes:
            body: dict[str, Any] = {
                "model": model,
                "messages": msgs,
                "max_tokens": max_tokens,
                "temperature": temperature,
            }
            if fmt:
                body["response_format"] = fmt
            r = await c.post("/chat/completions", json=body)
            if r.status_code == 400 and fmt:
                # The server doesn't take this response_format: try the next.
                err = LlmError(r.text[:300])
                continue
            if r.status_code != 200:
                raise LlmError(f"{r.status_code}: {r.text[:300]}")
            choice = r.json()["choices"][0]
            text = (choice.get("message") or {}).get("content") or ""
            if choice.get("finish_reason") == "length":
                err = LlmError("The reply ran past its token limit")
                continue
            try:
                return parse_json(text)
            except LlmError as e:
                err = e
                continue
    raise err or LlmError("No reply")


async def run_tools(
    cfg: LlmConfig,
    messages: list[dict[str, Any]],
    *,
    tools: list[dict[str, Any]],
    call,
    max_rounds: int = 5,
    max_tokens: int = 1200,
    temperature: float = 0.7,
) -> tuple[list[dict[str, Any]], str | None, bool]:
    """Let the model call ``tools`` (OpenAI ``tools`` / ``tool_calls``)
    until it answers in text. ``call(name, args)`` runs one. Returns the
    conversation, the final text, and whether the server took tools at all:
    one that rejects them (400) gets the conversation back untouched, for
    the caller to go on without."""
    model = await model_id(cfg)
    msgs = [*messages]
    async with _client(cfg) as c:
        for _ in range(max_rounds):
            r = await c.post(
                "/chat/completions",
                json={
                    "model": model,
                    "messages": msgs,
                    "tools": tools,
                    "tool_choice": "auto",
                    "max_tokens": max_tokens,
                    "temperature": temperature,
                },
            )
            if r.status_code == 400:
                return messages, None, False
            if r.status_code != 200:
                raise LlmError(f"{r.status_code}: {r.text[:300]}")
            msg = r.json()["choices"][0]["message"]
            calls = msg.get("tool_calls") or []
            if not calls:
                return msgs, msg.get("content") or "", True
            msgs.append(
                {
                    "role": "assistant",
                    "content": msg.get("content") or "",
                    "tool_calls": calls,
                }
            )
            for tc in calls:
                fn = tc.get("function") or {}
                try:
                    args = json.loads(fn.get("arguments") or "{}")
                except json.JSONDecodeError:
                    args = {}
                try:
                    out = await call(
                        fn.get("name", ""), args if isinstance(args, dict) else {}
                    )
                except Exception as e:  # a tool's failure is the model's to read
                    out = {"error": str(e)[:200]}
                msgs.append(
                    {
                        "role": "tool",
                        "tool_call_id": tc.get("id", ""),
                        "content": json.dumps(out),
                    }
                )
    return msgs, None, True
