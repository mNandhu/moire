"""The chat client behind every LLM feature, on LangChain's
``init_chat_model``: one interface over OpenAI, Anthropic, Google Gemini,
Ollama and any OpenAI-compatible server (vLLM, llama.cpp's server, LM Studio).

The connection is the Settings > LLM row (:mod:`.connection`), else the
environment (``LLM_PROVIDER``, ``LLM_MODEL``, ``LLM_BASE_URL``,
``LLM_API_KEY``, ``LLM_CA_BUNDLE`` for a self-signed server). With neither,
every LLM feature is off.

What a model can do comes from LangChain's model profile when it knows the
model, else it is measured: :func:`probe` sends a tiny picture whose answer
can't come from the text alone (a self-hosted model has no profile).

JSON replies: a strict ``json_schema`` alone let a self-hosted model pad
with whitespace until the token limit, so every call also spells the shape
out in the prompt (``hint``), falls back through the provider's other
structured-output methods to plain text, and parses tolerantly (code
fences, text around the object).
"""

from __future__ import annotations

import asyncio
import base64
import importlib.util
import io
import json
import re
import ssl
import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import httpx

# LangChain is the optional `llm` extra: imported only once a model is used.
if TYPE_CHECKING:
    from langchain_core.messages import AIMessage, BaseMessage

from moire.core.config import settings


class LlmError(RuntimeError):
    pass


class NotSetUp(LlmError):
    """No LLM connection is saved: nothing to ask."""

    def __init__(self) -> None:
        super().__init__("No LLM is set up")


class LlmUnreachable(LlmError):
    """No answer will come whatever is asked: a bad key or model, no server,
    a missing package."""


#: The providers Settings offers: LangChain's provider name, the package
#: that brings it, and what the connection form asks for.
PROVIDERS: dict[str, dict[str, Any]] = {
    "openai": {
        "label": "OpenAI",
        "lc": "openai",
        "package": "langchain_openai",
        "key": "required",
        "address": False,
    },
    "anthropic": {
        "label": "Anthropic",
        "lc": "anthropic",
        "package": "langchain_anthropic",
        "key": "required",
        "address": False,
    },
    "google_genai": {
        "label": "Google Gemini",
        "lc": "google_genai",
        "package": "langchain_google_genai",
        "key": "required",
        "address": False,
    },
    "ollama": {
        "label": "Ollama",
        "lc": "ollama",
        "package": "langchain_ollama",
        "key": "none",
        "address": True,
        "default_address": "http://127.0.0.1:11434",
    },
    "openai_compatible": {
        "label": "OpenAI-compatible server",
        "lc": "openai",
        "package": "langchain_openai",
        "key": "optional",
        "address": True,
        "default_address": "",
    },
}


#: What brings LangChain itself, for an install without it.
EXTRA = "moire-gallery[llm]"


def has_langchain() -> bool:
    return importlib.util.find_spec("langchain") is not None


def installed(provider: str) -> bool:
    spec = PROVIDERS.get(provider)
    return (
        bool(spec)
        and has_langchain()
        and importlib.util.find_spec(spec["package"]) is not None
    )


def missing(provider: str) -> str:
    """What to install for ``provider``: the extra, else its package."""
    if not has_langchain():
        return EXTRA
    return PROVIDERS[provider]["package"].replace("_", "-")


@dataclass(frozen=True)
class LlmConfig:
    provider: str
    model: str
    base_url: str = ""
    api_key: str = ""
    ca_bundle: str = ""


#: The stored connection (Settings), set by :func:`use`; None: none saved.
_stored: dict[str, Any] | None = None


def use(doc: dict[str, Any] | None) -> None:
    """Make ``doc`` (the connection row) the one :func:`config` reads, and
    forget what was learned about the previous one."""
    global _stored
    _stored = doc
    _model_cache.clear()
    _probe_cache.clear()
    _probe_until.clear()
    _chat_cache.clear()
    _no_temperature.clear()
    # The old models' own HTTP clients: closed, not left to the collector.
    old, _http_clients[:] = [*_http_clients], []
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    for c in old:
        loop.create_task(c.aclose())


def from_doc(doc: dict[str, Any]) -> LlmConfig | None:
    """A complete connection, or None. Pure."""
    provider = str(doc.get("provider") or "").strip()
    if provider not in PROVIDERS:
        return None
    spec = PROVIDERS[provider]
    base = str(doc.get("base_url") or "").strip().rstrip("/")
    key = str(doc.get("api_key") or "").strip()
    model = str(doc.get("model") or "").strip()
    if spec["address"] and not (base or spec.get("default_address")):
        return None
    if not spec["address"] and not model:
        return None
    return LlmConfig(
        provider=provider,
        model=model,
        base_url=base or spec.get("default_address", "") if spec["address"] else base,
        api_key=key,
        ca_bundle=str(doc.get("ca_bundle") or "").strip(),
    )


def _from_env() -> LlmConfig | None:
    base = settings.llm_base_url.strip()
    provider = settings.llm_provider.strip() or ("openai_compatible" if base else "")
    return from_doc(
        {
            "provider": provider,
            "model": settings.llm_model,
            "base_url": base,
            "api_key": settings.llm_api_key,
            "ca_bundle": settings.llm_ca_bundle,
        }
    )


def hosted(provider: str | None = None) -> bool:
    """Whether ``provider`` (else the one in use) is a company's hosted API
    rather than a server at an address the user runs."""
    if provider is None:
        cfg = config()
        provider = cfg.provider if cfg else ""
    spec = PROVIDERS.get(provider)
    return bool(spec) and not spec["address"]


def config() -> LlmConfig | None:
    """The connection in use: Settings' when one is saved, else the env's."""
    if _stored and _stored.get("provider"):
        return from_doc(_stored)
    return _from_env()


def _verify(cfg: LlmConfig) -> ssl.SSLContext | bool:
    """What to check the server's certificate against: ``ca_bundle`` when
    one is set (a self-signed server), as PEM text or a file's path. A
    missing file or a bad certificate raises here, where callers turn it
    into an error the user reads."""
    ca = cfg.ca_bundle
    if not ca:
        return True
    if "-----BEGIN" in ca:
        return ssl.create_default_context(cadata=ca)
    return ssl.create_default_context(cafile=ca)


def _http(cfg: LlmConfig, timeout: float) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=timeout, verify=_verify(cfg))


_chat_cache: dict[tuple, Any] = {}
#: ``(cfg, model)`` that refused a temperature (a reasoning model behind an
#: OpenAI-style API): asked without one from then on.
_no_temperature: set[tuple] = set()


class _NoTemperature(Exception):
    """The model refused the temperature it was given: ask again without."""


def _refuses_temperature(e: Exception) -> bool:
    text = str(e).lower()
    return "temperature" in text and (
        "unsupported" in text or "not support" in text or "does not support" in text
    )


def _note_temperature(cfg: "LlmConfig", model: str, e: Exception) -> None:
    """Raise :class:`_NoTemperature` the first time ``model`` refuses one."""
    if _refuses_temperature(e) and (cfg, model) not in _no_temperature:
        _no_temperature.add((cfg, model))
        raise _NoTemperature from e


#: HTTP clients made for cached models, closed by :func:`use`.
_http_clients: list[httpx.AsyncClient] = []


def _build(cfg: LlmConfig, model: str, temperature: float | None, max_tokens: int):
    from langchain.chat_models import init_chat_model

    kw: dict[str, Any] = {} if temperature is None else {"temperature": temperature}
    lc = PROVIDERS[cfg.provider]["lc"]
    if lc == "openai":
        kw.update(max_tokens=max_tokens, timeout=120)
        if cfg.base_url:
            kw["base_url"] = cfg.base_url
        # A local server takes any key; the SDK insists on one.
        kw["api_key"] = cfg.api_key or ("none" if cfg.base_url else None)
        if cfg.ca_bundle:
            kw["http_async_client"] = _http(cfg, 120)
            _http_clients.append(kw["http_async_client"])
        if kw["api_key"] is None:
            del kw["api_key"]
    elif lc == "anthropic":
        kw.update(max_tokens=max_tokens, default_request_timeout=120)
        if cfg.api_key:
            kw["api_key"] = cfg.api_key
    elif lc == "google_genai":
        kw.update(max_tokens=max_tokens, timeout=120)
        if cfg.api_key:
            kw["api_key"] = cfg.api_key
    elif lc == "ollama":
        kw.update(
            base_url=cfg.base_url,
            num_predict=max_tokens,
            client_kwargs={"timeout": 120, "verify": _verify(cfg)},
        )
    return init_chat_model(model, model_provider=lc, **kw)


def chat_model(cfg: LlmConfig, model: str, *, temperature: float, max_tokens: int):
    """A LangChain chat model for ``cfg`` (kept: a model holds its HTTP
    client). No temperature for a model that refused one."""
    temp = None if (cfg, model) in _no_temperature else temperature
    key = (cfg, model, temp, max_tokens)
    if key in _chat_cache:
        return _chat_cache[key]
    if not installed(cfg.provider):
        raise LlmUnreachable(
            f"{PROVIDERS[cfg.provider]['label']} needs {missing(cfg.provider)} installed"
        )
    try:
        m = _build(cfg, model, temp, max_tokens)
    except Exception as e:  # a bad certificate path, a missing key: no model to ask
        raise LlmUnreachable(str(_fail(e))) from e
    _chat_cache[key] = m
    return m


def _fail(e: Exception) -> LlmError:
    if isinstance(e, LlmError):
        return e
    status = getattr(e, "status_code", None)
    text = str(e).strip().splitlines()[0] if str(e).strip() else type(e).__name__
    return LlmError(f"{status}: {text}"[:300] if status else text[:300])


def _status(e: Exception) -> int | None:
    s = getattr(e, "status_code", None)
    if s is None and isinstance(getattr(e, "response", None), httpx.Response):
        s = e.response.status_code
    return s if isinstance(s, int) else None


async def list_models(cfg: LlmConfig) -> list[str]:
    """What the provider offers this key or server, for the model picker."""
    try:
        if cfg.provider in ("openai", "openai_compatible"):
            from openai import AsyncOpenAI

            async with AsyncOpenAI(
                base_url=cfg.base_url or None,
                api_key=cfg.api_key or ("none" if cfg.base_url else None),
                http_client=_http(cfg, 15),
            ) as api:
                ids = [m.id async for m in api.models.list()]
        elif cfg.provider == "anthropic":
            from anthropic import AsyncAnthropic

            async with AsyncAnthropic(api_key=cfg.api_key or None, timeout=15) as api:
                ids = [m.id async for m in api.models.list()]
        elif cfg.provider == "ollama":
            async with _http(cfg, 15) as c:
                r = await c.get(f"{cfg.base_url}/api/tags")
            r.raise_for_status()
            ids = [m["name"] for m in r.json().get("models", []) if m.get("name")]
        elif cfg.provider == "google_genai":
            if not installed("google_genai"):
                raise LlmError("Google Gemini needs the langchain-google-genai package")
            from google import genai

            api = genai.Client(api_key=cfg.api_key or None)
            ids = [
                m.name.removeprefix("models/")
                async for m in await api.aio.models.list()
            ]
        else:
            return []
    except Exception as e:  # any SDK's error reads the same in Settings
        raise _fail(e) from e
    # The configured server's own order first (a local server lists its
    # loaded model first); a hosted catalogue alphabetically.
    return ids if cfg.provider in ("openai_compatible", "ollama") else sorted(ids)


_model_cache: dict[LlmConfig, tuple[float, str]] = {}


async def model_id(cfg: LlmConfig) -> str:
    """The configured model, else the server's first one (a single-model
    local server, the common case)."""
    if cfg.model:
        return cfg.model
    hit = _model_cache.get(cfg)
    if hit and time.time() - hit[0] < 300:
        return hit[1]
    ids = await list_models(cfg)
    if not ids:
        raise LlmError("The server lists no models")
    _model_cache[cfg] = (time.time(), ids[0])
    return ids[0]


def image_part(data: bytes, mime: str) -> dict[str, Any]:
    """An image in LangChain's standard block: every provider reads it."""
    return {
        "type": "image",
        "base64": base64.b64encode(data).decode(),
        "mime_type": mime,
    }


def _probe_image() -> bytes:
    from PIL import Image, ImageDraw

    im = Image.new("RGB", (64, 64), (220, 30, 30))
    ImageDraw.Draw(im).ellipse((16, 16, 48, 48), fill=(30, 60, 220))
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return buf.getvalue()


_probe_cache: dict[tuple[LlmConfig, str], dict[str, Any]] = {}
_probe_until: dict[tuple[LlmConfig, str], float] = {}
#: How long a probe that failed without a clear answer counts as text only.
_PROBE_RETRY_SECONDS = 600


async def probe(cfg: LlmConfig, *, fresh: bool = False) -> dict[str, Any]:
    """``{model, provider, vision}``. Vision is the model profile's
    ``image_inputs`` when LangChain knows the model, else whether it read a
    red square with a blue circle: a rejected image or a wrong answer is
    text only."""
    model = await model_id(cfg)
    until = float("inf")
    key = (cfg, model)
    if not fresh and key in _probe_cache and time.time() < _probe_until.get(key, 0):
        return _probe_cache[key]
    profile = (
        getattr(chat_model(cfg, model, temperature=0, max_tokens=60), "profile", None)
        or {}
    )
    vision = profile.get("image_inputs")
    if not isinstance(vision, bool):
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
                # Room for a model that thinks before it answers.
                max_tokens=400,
                temperature=0,
            )
            vision = (
                "red" in str(out.get("background", "")).lower()
                and "blue" in str(out.get("shape", "")).lower()
            )
        except LlmUnreachable:
            raise
        except LlmError as e:
            # Busy or failing (rate limit, 5xx): no verdict, and none cached.
            if re.match(r"(429|5\d\d):", str(e)):
                raise
            # It answered, but not about the image: text only. Kept a while,
            # not for good, as the reply may have failed for another reason.
            vision = False
            until = time.time() + _PROBE_RETRY_SECONDS
    got = {"model": model, "provider": cfg.provider, "vision": vision}
    _probe_cache[key] = got
    _probe_until[key] = until
    return got


def _fatal(e: Exception) -> bool:
    """No other method will do better: a bad key or model, no server, or a
    missing package."""
    name = type(e).__name__
    return (
        isinstance(e, LlmError)
        or _status(e) in (401, 403, 404)
        or "Connect" in name
        or "Timeout" in name
    )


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


def _messages(messages: list[Any]) -> list[BaseMessage]:
    """OpenAI-style dicts (and LangChain messages, as they are) to LangChain
    messages."""
    from langchain_core.messages import BaseMessage, convert_to_messages

    return [
        m if isinstance(m, BaseMessage) else convert_to_messages([m])[0]
        for m in messages
    ]


def _with_note(messages: list[BaseMessage], note: str) -> list[BaseMessage]:
    msgs = [*messages]
    last = msgs[-1]
    if isinstance(last.content, str):
        msgs[-1] = last.model_copy(update={"content": last.content + note})
    else:
        msgs[-1] = last.model_copy(
            update={"content": [*last.content, {"type": "text", "text": note}]}
        )
    return msgs


def _text(msg: AIMessage) -> str:
    return msg.text if isinstance(msg.text, str) else str(msg.content or "")


def _truncated(msg: AIMessage | None) -> bool:
    meta = getattr(msg, "response_metadata", None) or {}
    return (
        meta.get("finish_reason") == "length"
        or meta.get("stop_reason") == "max_tokens"
        or meta.get("done_reason") == "length"
        or meta.get("finish_reason") == "MAX_TOKENS"
    )


#: Structured-output methods to try, best first, per provider.
_METHODS = {
    "openai": ("json_schema", "json_mode", None),
    "openai_compatible": ("json_schema", "json_mode", None),
    "ollama": ("json_schema", "json_mode", None),
    "anthropic": ("function_calling", None),
    "google_genai": ("json_schema", "function_calling", None),
}


async def chat_json(
    cfg: LlmConfig,
    messages: list[Any],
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
    mid = await model_id(cfg)
    args = (cfg, mid, messages, schema, hint, name, max_tokens, temperature)
    try:
        return await _chat_json(*args)
    except _NoTemperature:
        return await _chat_json(*args)


async def _chat_json(cfg, mid, messages, schema, hint, name, max_tokens, temperature):
    model = chat_model(cfg, mid, temperature=temperature, max_tokens=max_tokens)
    msgs = _with_note(
        _messages(messages), f"\nReply with JSON only, in this shape: {hint}"
    )
    titled = {"title": name, **schema}
    err: Exception | None = None
    for method in _METHODS[cfg.provider]:
        try:
            if method is None:
                raw = await model.ainvoke(msgs)
                parsed = None
            else:
                got = await model.with_structured_output(
                    titled, method=method, include_raw=True
                ).ainvoke(msgs)
                raw, parsed = got.get("raw"), got.get("parsed")
        except asyncio.CancelledError:
            raise
        except Exception as e:
            _note_temperature(cfg, mid, e)
            err = _fail(e)
            if _fatal(e):
                raise LlmUnreachable(str(err)) from e
            # The server doesn't take this method (or choked on it): next.
            continue
        if isinstance(parsed, dict):
            return parsed
        if _truncated(raw):
            err = LlmError("The reply ran past its token limit")
            continue
        try:
            return parse_json(_text(raw)) if raw is not None else {}
        except LlmError as e:
            err = e
            continue
    raise err or LlmError("No reply")


async def run_tools(
    cfg: LlmConfig,
    messages: list[Any],
    *,
    tools: list[dict[str, Any]],
    call,
    max_rounds: int = 5,
    max_tokens: int = 1200,
    temperature: float = 0.7,
) -> tuple[list[Any], str | None, bool]:
    """Let the model call ``tools`` (OpenAI-style function specs, which
    LangChain turns into each provider's own) until it answers in text.
    ``call(name, args)`` runs one. Returns the conversation, the final text,
    and whether the server took tools at all: one that rejects them (400)
    gets the conversation back untouched, for the caller to go on without."""
    mid = await model_id(cfg)
    msgs = _messages(messages)
    bound = None
    rounds = 0
    while rounds < max_rounds:
        if bound is None:
            model = chat_model(cfg, mid, temperature=temperature, max_tokens=max_tokens)
            bound = model.bind_tools(tools, tool_choice="auto")
        try:
            ai = await bound.ainvoke(msgs)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            try:
                _note_temperature(cfg, mid, e)
            except _NoTemperature:
                bound = None  # the same round again, without one
                continue
            # The server won't take tools (refused at once, or choked on the
            # tool results): the caller goes on without them.
            if _status(e) == 400:
                return messages, None, False
            raise _fail(e) from e
        rounds += 1
        if not ai.tool_calls:
            return msgs, _text(ai), True
        msgs.append(ai)
        for tc in ai.tool_calls:
            try:
                out = await call(tc.get("name", ""), tc.get("args") or {})
            except Exception as e:  # a tool's failure is the model's to read
                out = {"error": str(e)[:200]}
            from langchain_core.messages import ToolMessage

            msgs.append(
                ToolMessage(content=json.dumps(out), tool_call_id=tc.get("id") or "")
            )
    return msgs, None, True
