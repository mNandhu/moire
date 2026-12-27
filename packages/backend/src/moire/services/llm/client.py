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

Model calls go through one limiter per connection (:class:`_Slots`): a
local server answers one at a time, and a request waiting its turn there
would spend its timeout in the queue. Each request starts (and its timeout
with it) once it has a slot; foreground calls go ahead of :func:`background`
ones.
"""

from __future__ import annotations

import asyncio
import base64
import importlib.util
import io
import json
import logging
import re
import ssl
import time
from collections import deque
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import httpx

# LangChain is the optional `llm` extra: imported only once a model is used.
if TYPE_CHECKING:
    from langchain_core.messages import AIMessage, BaseMessage

from moire.core.config import settings

log = logging.getLogger(__name__)


class LlmError(RuntimeError):
    """``plain``: the words for the person, when ``str`` holds a provider's
    own text (kept for the log). ``status``: the HTTP status it answered
    with, if it was one. ``silent``: no answer came at all, in time or ever."""

    def __init__(
        self,
        *args: object,
        plain: str | None = None,
        status: int | None = None,
        silent: bool = False,
    ) -> None:
        super().__init__(*args)
        self.plain = plain
        self.status = status
        self.silent = silent


class NotSetUp(LlmError):
    """No LLM connection is saved: nothing to ask."""

    def __init__(self) -> None:
        super().__init__("No LLM is set up")


class CannotAttach(LlmError):
    """The image the user added to a message can't go with it, and why: the
    message isn't sent without it."""


class ContextChanged(LlmError):
    """A turn's approved context changed while it was waiting to send."""


before_send: ContextVar[Callable[[], Awaitable[None]] | None] = ContextVar(
    "llm_before_send", default=None
)


async def _check_send() -> None:
    check = before_send.get()
    if check is not None:
        await check()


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
    max_output_tokens: int | None = None


#: The stored connection (Settings), set by :func:`use`; None: none saved.
_stored: dict[str, Any] | None = None

#: Model calls at once without a ``max_parallel`` on the connection: a local
#: server usually runs one; a hosted API takes a few.
LOCAL_PARALLEL = 1
HOSTED_PARALLEL = 4
#: How long a replaced connection's HTTP clients may stay open for the calls
#: still running on them: a little past the request timeout.
_CLOSE_GRACE_SECONDS = 130

_background: ContextVar[bool] = ContextVar("llm_background", default=False)
#: Set for a call someone waits on to pick a model: a busy one is told at
#: once, not after the SDK's own retries.
_one_try: ContextVar[bool] = ContextVar("llm_one_try", default=False)


@contextmanager
def background() -> Iterator[None]:
    """Model calls made inside are background work (the auto checks): they
    wait while any foreground call holds or waits for a slot. Tasks started
    inside inherit it."""
    token = _background.set(True)
    try:
        yield
    finally:
        _background.reset(token)


class _Slots:
    """The model calls one connection runs at once, foreground first, and
    the HTTP clients its models hold. Replaced by :func:`use`: the old one
    closes its clients once its calls are done, so none closes mid-request.

    Waiters are futures made on the running loop when they wait, not an
    ``asyncio.Condition``, which binds to the first loop it waits on."""

    def __init__(self, size: int) -> None:
        self.size = max(1, size)
        self.active = 0
        self.fg_active = 0
        self.users = 0
        self.fg_waiting: deque[asyncio.Future] = deque()
        self.bg_waiting: deque[asyncio.Future] = deque()
        self.clients: list[httpx.AsyncClient] = []
        self.retired = False
        self._timer: asyncio.TimerHandle | None = None

    def _fg_queued(self) -> bool:
        return any(not f.done() for f in self.fg_waiting)

    def _grant(self, fut: asyncio.Future, bg: bool) -> None:
        self.active += 1
        self.fg_active += not bg
        if self.retired and self._timer is not None:
            # Calls still queued here: the grace counts from the last start.
            self._arm()
        fut.set_result(None)

    def _arm(self) -> None:
        if self._timer is not None:
            self._timer.cancel()
        self._timer = asyncio.get_running_loop().call_later(
            _CLOSE_GRACE_SECONDS, self._close
        )

    def _wake(self) -> None:
        while self.fg_waiting and self.active < self.size:
            fut = self.fg_waiting.popleft()
            if not fut.done():
                self._grant(fut, False)
        while (
            self.bg_waiting
            and self.active < self.size
            and not self.fg_active
            and not self._fg_queued()
        ):
            fut = self.bg_waiting.popleft()
            if not fut.done():
                self._grant(fut, True)

    def _release(self, bg: bool) -> None:
        self.active -= 1
        self.fg_active -= not bg
        self._wake()
        self._close_if_idle()

    @asynccontextmanager
    async def slot(self) -> AsyncIterator[None]:
        """One model call's turn."""
        bg = _background.get()
        fut = asyncio.get_running_loop().create_future()
        (self.bg_waiting if bg else self.fg_waiting).append(fut)
        self._wake()
        try:
            await fut
        except asyncio.CancelledError:
            # Granted just before the cancel landed: give the slot back.
            if fut.done() and not fut.cancelled():
                self._release(bg)
            else:
                self._wake()  # a background call may have waited on this one
            raise
        try:
            yield
        finally:
            self._release(bg)

    @contextmanager
    def pinned(self) -> Iterator[_Slots]:
        """A call from its first model to its last: the clients stay open."""
        self.users += 1
        try:
            yield self
        finally:
            self.users -= 1
            self._close_if_idle()

    def retire(self) -> None:
        self.retired = True
        try:
            self._arm()
        except RuntimeError:
            return  # no loop to close on (a sync caller): left to the collector
        self._close_if_idle()

    def _close_if_idle(self) -> None:
        if (
            self.retired
            and not self.users
            and not self.active
            and not self._fg_queued()
            and not any(not f.done() for f in self.bg_waiting)
        ):
            self._close()

    def _close(self) -> None:
        if self._timer is not None:
            self._timer.cancel()
            self._timer = None
        old, self.clients = self.clients, []
        if not old:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        for c in old:
            task = loop.create_task(c.aclose())
            _closing.add(task)
            task.add_done_callback(_closing.discard)


#: Close tasks in flight: kept, as the loop holds only weak references.
_closing: set[asyncio.Task] = set()


def _parallel(doc: dict[str, Any] | None) -> int:
    """Model calls at once for the connection ``doc`` (else the env's)."""
    n = (doc or {}).get("max_parallel")
    if isinstance(n, int) and not isinstance(n, bool) and n > 0:
        return n
    cfg = config()
    return HOSTED_PARALLEL if cfg and hosted(cfg.provider) else LOCAL_PARALLEL


_slots = _Slots(LOCAL_PARALLEL)


def use(doc: dict[str, Any] | None) -> None:
    """Make ``doc`` (the connection row) the one :func:`config` reads, and
    forget what was learned about the previous one."""
    global _stored, _slots
    _stored = doc
    _model_cache.clear()
    _probe_cache.clear()
    _probe_until.clear()
    _probe_at.clear()
    _probe_locks.clear()
    _chat_cache.clear()
    _no_temperature.clear()
    old, _slots = _slots, _Slots(_parallel(doc))
    old.retire()


def from_doc(doc: dict[str, Any], *, need_model: bool = True) -> LlmConfig | None:
    """A complete connection, or None. ``need_model=False``: enough to ask
    a hosted provider what models it offers. Pure."""
    provider = str(doc.get("provider") or "").strip()
    if provider not in PROVIDERS:
        return None
    spec = PROVIDERS[provider]
    base = str(doc.get("base_url") or "").strip().rstrip("/")
    key = str(doc.get("api_key") or "").strip()
    model = str(doc.get("model") or "").strip()
    if spec["address"] and not (base or spec.get("default_address")):
        return None
    if need_model and not spec["address"] and not model:
        return None
    return LlmConfig(
        provider=provider,
        model=model,
        base_url=base or spec.get("default_address", "") if spec["address"] else base,
        api_key=key,
        max_output_tokens=doc.get("max_output_tokens"),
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


def _note_temperature(cfg: "LlmConfig", model: str, e: Exception, sent: bool) -> None:
    """Raise :class:`_NoTemperature` where ``model`` refused the one this call
    ``sent``, though another on its way at the same time was told so first."""
    if sent and _refuses_temperature(e):
        _no_temperature.add((cfg, model))
        raise _NoTemperature from e


def _guarded() -> bool:
    """Whether the SDK must not retry on its own."""
    return before_send.get() is not None or _one_try.get()


def _build(cfg: LlmConfig, model: str, temperature: float | None, max_tokens: int):
    from langchain.chat_models import init_chat_model

    kw: dict[str, Any] = {} if temperature is None else {"temperature": temperature}
    lc = PROVIDERS[cfg.provider]["lc"]
    if _guarded() and lc in ("openai", "anthropic", "google_genai"):
        # A provider SDK retry would bypass the permission check in the slot.
        kw["max_retries"] = 0
    if lc == "openai":
        kw.update(max_tokens=max_tokens, timeout=120)
        if cfg.base_url:
            kw["base_url"] = cfg.base_url
        # A local server takes any key; the SDK insists on one.
        kw["api_key"] = cfg.api_key or ("none" if cfg.base_url else None)
        if cfg.ca_bundle:
            kw["http_async_client"] = _http(cfg, 120)
            _slots.clients.append(kw["http_async_client"])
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
    key = (cfg, model, temp, max_tokens, _guarded())
    if key in _chat_cache:
        return _chat_cache[key]
    if not installed(cfg.provider):
        raise LlmUnreachable(
            f"{PROVIDERS[cfg.provider]['label']} needs {missing(cfg.provider)} installed"
        )
    try:
        m = _build(cfg, model, temp, max_tokens)
    except Exception as e:  # a bad certificate path, a missing key: no model to ask
        failed = _fail(e)
        raise _unreachable(failed) from e
    _chat_cache[key] = m
    return m


#: A model with no room for now, as providers say it.
_OVERLOADED = (503, 529)
#: Nothing was wrong with how it was asked: asking another way won't help.
_BUSY = (429, 502, 504, *_OVERLOADED)


#: Said when no answer came.
_TOO_LONG = "The LLM took too long to answer"
_NO_SERVER = "Couldn't reach the LLM server"


def _category(e: BaseException, text: str) -> str:
    """A failure in plain words: connection, timeout, credentials, rate
    limit, a bad answer. The provider's own text stays in the log."""
    name = type(e).__name__
    status = _status(e)
    low = text.lower()
    if isinstance(e, asyncio.CancelledError):
        return "The request was interrupted"
    if "Timeout" in name or "timed out" in low:
        return _TOO_LONG
    if status in (401, 403):
        return "The LLM didn't accept the credentials"
    if status == 404:
        return "The LLM doesn't know that model or address"
    if status == 429:
        return "The LLM is busy (rate limit): try again in a moment"
    if status in _OVERLOADED:
        return "The model is overloaded right now: try again in a moment"
    if status is not None and status >= 500:
        return "The LLM server had a problem"
    if "Connect" in name or "failed to fetch" in low or "connection" in low:
        return _NO_SERVER
    if isinstance(e, (ValueError, TypeError)) or "json" in low or "parse" in low:
        return "The LLM's answer didn't make sense"
    return "The LLM request failed"


def plain(e: BaseException) -> str:
    """What to show for ``e``: the plain wording, never a provider's body
    or a parser's offsets."""
    if isinstance(e, LlmError):
        return e.plain or str(e)
    return _category(e, str(e))


def _fail(e: Exception) -> LlmError:
    if isinstance(e, LlmError):
        return e
    status = _status(e)
    text = str(e).strip().splitlines()[0] if str(e).strip() else type(e).__name__
    raw = f"{status}: {text}"[:300] if status else text[:300]
    log.warning("LLM call failed (%s): %s", type(e).__name__, raw)
    said = _category(e, str(e))
    return LlmError(
        raw, plain=said, status=status, silent=said in (_TOO_LONG, _NO_SERVER)
    )


def _unreachable(e: LlmError) -> LlmUnreachable:
    return LlmUnreachable(str(e), plain=e.plain, status=e.status, silent=e.silent)


def failing(e: BaseException) -> bool:
    """Whether the server was too busy to answer, or failing: another try may
    well do."""
    status = _status(e)
    return status is not None and (status == 429 or status >= 500)


def busy(e: BaseException) -> bool:
    """Whether the server had no room for now: its own text adds nothing to
    the plain wording."""
    return _status(e) in _BUSY


def transient(e: BaseException) -> bool:
    """A failure of the server, not of what was asked: worth asking again."""
    return (
        isinstance(e, (LlmUnreachable, httpx.HTTPError))
        or failing(e)
        or (isinstance(e, LlmError) and e.silent)
    )


def refused(e: BaseException) -> bool:
    """Whether the server answered with an error, whatever it is."""
    return _status(e) is not None


def _status(e: BaseException | None) -> int | None:
    """The HTTP status behind a failure. Google's errors call it ``code``,
    and some come wrapped in one that has none."""
    seen = 0
    while e is not None and seen < 5:
        if isinstance(e, LlmError) and e.status is not None:
            return e.status
        response = getattr(e, "response", None)
        for s in (
            getattr(e, "status_code", None),
            response.status_code if isinstance(response, httpx.Response) else None,
            getattr(e, "code", None),
        ):
            if isinstance(s, int) and 100 <= s < 600:
                return s
        e, seen = e.__cause__, seen + 1
    return None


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
#: When each verdict was reached: a ``fresh`` ask that waited on another's
#: probe takes its answer.
_probe_at: dict[tuple[LlmConfig, str], float] = {}
#: One probe at a time per connection and model: a cold cache under several
#: requests sends one image, not one each.
_probe_locks: dict[tuple[LlmConfig, str], asyncio.Lock] = {}
#: How long a probe that failed without a clear answer counts as text only.
_PROBE_RETRY_SECONDS = 600


async def probe(
    cfg: LlmConfig, *, fresh: bool = False, one_try: bool = False
) -> dict[str, Any]:
    """``{model, provider, vision}``. Vision is the model profile's
    ``image_inputs`` when LangChain knows the model, else whether it read a
    red square with a blue circle: a rejected image or a wrong answer is
    text only. ``one_try``: a busy server is told at once, not asked again
    (someone is watching the check; a turn would rather wait)."""
    model = await model_id(cfg)
    key = (cfg, model)
    asked = time.monotonic()

    def hit() -> dict[str, Any] | None:
        if key in _probe_cache and time.time() < _probe_until.get(key, 0):
            if not fresh or _probe_at.get(key, 0) >= asked:
                return _probe_cache[key]
        return None

    if (got := hit()) is not None:
        return got
    lock = _probe_locks.setdefault(key, asyncio.Lock())
    async with lock:
        if (got := hit()) is not None:
            return got
        # Shared by whoever waits on the lock, foreground callers too.
        token, once = _background.set(False), _one_try.set(one_try)
        try:
            return await _probe(cfg, model, key)
        finally:
            _background.reset(token)
            _one_try.reset(once)


def sees(cfg: LlmConfig) -> bool | None:
    """Whether the model reads images, as far as is known without asking it:
    the last :func:`probe`'s answer, else LangChain's profile, else None."""
    for (asked, model), got in _probe_cache.items():
        if asked == cfg and time.time() < _probe_until.get((asked, model), 0):
            return got["vision"]
    if not cfg.model:
        return None
    try:
        model = chat_model(cfg, cfg.model, temperature=0, max_tokens=60)
    except LlmError:
        return None
    vision = (getattr(model, "profile", None) or {}).get("image_inputs")
    return vision if isinstance(vision, bool) else None


async def _probe(cfg: LlmConfig, model: str, key: tuple) -> dict[str, Any]:
    until = float("inf")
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
            if failing(e):
                raise
            # It answered, but not about the image: text only. Kept a while,
            # not for good, as the reply may have failed for another reason.
            vision = False
            until = time.time() + _PROBE_RETRY_SECONDS
    got = {"model": model, "provider": cfg.provider, "vision": vision}
    _probe_cache[key] = got
    _probe_until[key] = until
    _probe_at[key] = time.monotonic()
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
            raise LlmError(
                "The model's reply holds no JSON object",
                plain="The LLM's answer didn't make sense",
            ) from None
        try:
            out = json.loads(s[start : end + 1])
        except json.JSONDecodeError as e:
            raise LlmError(
                f"The model's reply isn't valid JSON: {e}",
                plain="The LLM's answer didn't make sense",
            ) from None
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


def with_text(content: str | list[Any], text: str) -> str | list[Any]:
    """Message ``content`` (a string, or parts beside an image) with ``text``
    after it: on a new line, or as a text part of its own."""
    if isinstance(content, str):
        return content + "\n" + text
    return [*content, {"type": "text", "text": text}]


def _with_note(messages: list[BaseMessage], note: str) -> list[BaseMessage]:
    msgs = [*messages]
    msgs[-1] = msgs[-1].model_copy(
        update={"content": with_text(msgs[-1].content, note.lstrip("\n"))}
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
    max_tokens = cfg.max_output_tokens or max_tokens
    args = (cfg, mid, messages, schema, hint, name, max_tokens, temperature)
    try:
        return await _chat_json(*args)
    except _NoTemperature:
        return await _chat_json(*args)


def _log_usage(model: str, msg: Any) -> None:
    """Prompt-cache reuse, where the provider says: input tokens, how many
    of them were read from a cache (OpenAI-style ``cached_tokens``, Gemini's
    cached content), and a local server's prompt time. Debug level; there
    to measure before any tuning."""
    if not log.isEnabledFor(logging.DEBUG) or msg is None:
        return
    try:
        use = getattr(msg, "usage_metadata", None) or {}
        meta = getattr(msg, "response_metadata", None) or {}
        details = use.get("input_token_details") or {}
        counted = meta.get("token_usage") or {}
        cached = details.get("cache_read")
        if cached is None:
            cached = (counted.get("prompt_tokens_details") or {}).get("cached_tokens")
        if cached is None:
            cached = (meta.get("usage_metadata") or {}).get(
                "cached_content_token_count"
            )
        timings = meta.get("timings") or {}
        log.debug(
            "LLM usage %s: input %s, cached %s, output %s, prompt %s ms",
            model,
            use.get("input_tokens", counted.get("prompt_tokens")),
            cached,
            use.get("output_tokens", counted.get("completion_tokens")),
            timings.get("prompt_ms"),
        )
    except Exception:  # a log line is never worth a failed call
        log.debug("LLM usage unreadable", exc_info=True)


async def _chat_json(cfg, mid, messages, schema, hint, name, max_tokens, temperature):
    with _slots.pinned() as slots:
        return await _chat_json_on(
            slots, cfg, mid, messages, schema, hint, name, max_tokens, temperature
        )


async def _chat_json_on(
    slots, cfg, mid, messages, schema, hint, name, max_tokens, temperature
):
    warm = (cfg, mid) not in _no_temperature
    model = chat_model(cfg, mid, temperature=temperature, max_tokens=max_tokens)
    msgs = _with_note(
        _messages(messages), f"\nReply with JSON only, in this shape: {hint}"
    )
    titled = {"title": name, **schema}
    err: Exception | None = None
    for method in _METHODS[cfg.provider]:
        try:
            async with slots.slot():
                await _check_send()
                if method is None:
                    raw = await model.ainvoke(msgs)
                    parsed = None
                else:
                    got = await model.with_structured_output(
                        titled, method=method, include_raw=True
                    ).ainvoke(msgs)
                    raw, parsed = got.get("raw"), got.get("parsed")
            _log_usage(mid, raw)
        except (asyncio.CancelledError, ContextChanged):
            raise
        except Exception as e:
            _note_temperature(cfg, mid, e, warm)
            err = _fail(e)
            if _fatal(e):
                raise _unreachable(err) from e
            if _status(e) in _BUSY:
                raise err from e
            # The server doesn't take this method (or choked on it): next.
            continue
        if isinstance(parsed, dict):
            return parsed
        if _truncated(raw):
            err = LlmError(
                "The reply ran past its token limit",
                plain="The LLM's answer was cut off",
            )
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
    max_tokens = cfg.max_output_tokens or max_tokens
    with _slots.pinned() as slots:
        return await _run_tools_on(
            slots, cfg, mid, messages, tools, call, max_rounds, max_tokens, temperature
        )


async def _run_tools_on(
    slots, cfg, mid, messages, tools, call, max_rounds, max_tokens, temperature
):
    msgs = _messages(messages)
    bound = None
    rounds = 0
    while rounds < max_rounds:
        if bound is None:
            warm = (cfg, mid) not in _no_temperature
            model = chat_model(cfg, mid, temperature=temperature, max_tokens=max_tokens)
            bound = model.bind_tools(tools, tool_choice="auto")
        try:
            async with slots.slot():
                await _check_send()
                ai = await bound.ainvoke(msgs)
            _log_usage(mid, ai)
        except (asyncio.CancelledError, ContextChanged):
            raise
        except Exception as e:
            try:
                _note_temperature(cfg, mid, e, warm)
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
