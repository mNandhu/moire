import asyncio
import re
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from langchain_core.messages import AIMessage, ToolMessage

from moire.core.config import settings
from moire.services.llm import client as llm, connection


@pytest.fixture(autouse=True)
def _no_stored_connection():
    llm.use(None)
    yield
    llm.use(None)


def test_clean_keeps_a_masked_key_and_drops_unknowns():
    current = {
        "provider": "openai",
        "model": "m",
        "base_url": "http://x/v1",
        "api_key": "secret",
    }
    doc = connection.clean(
        {"api_key": connection.MASK, "base_url": " http://x/v1/ ", "extra": 1},
        current,
    )
    assert doc == {
        "provider": "openai",
        "model": "m",
        "base_url": "http://x/v1",
        "api_key": "secret",
        "ca_bundle": "",
    }
    assert connection.clean({"provider": "nope"}, current)["provider"] == ""
    assert connection.clean({"api_key": ""}, current)["api_key"] == ""
    assert connection.public(doc)["api_key"] == connection.MASK
    assert connection.public({**doc, "api_key": ""})["api_key"] == ""


def test_from_doc_needs_what_the_provider_needs():
    # A self-hosted server needs an address; Ollama has a usual one.
    assert llm.from_doc({"provider": "openai_compatible"}) is None
    assert llm.from_doc({"provider": "ollama"}).base_url == "http://127.0.0.1:11434"
    assert (
        llm.from_doc(
            {"provider": "openai_compatible", "base_url": "http://h/v1/"}
        ).base_url
        == "http://h/v1"
    )
    # A hosted provider needs a model; it never gets the default address.
    assert llm.from_doc({"provider": "openai"}) is None
    assert llm.from_doc({"provider": "openai", "model": "m"}).base_url == ""
    assert llm.from_doc({"provider": "unknown", "model": "m"}) is None


def test_saved_connection_wins_over_the_environment(monkeypatch):
    monkeypatch.setattr(settings, "llm_provider", "")
    monkeypatch.setattr(settings, "llm_base_url", "http://env/v1")
    monkeypatch.setattr(settings, "llm_model", "")
    cfg = llm.config()
    assert (cfg.provider, cfg.base_url) == ("openai_compatible", "http://env/v1")
    llm.use({"provider": "anthropic", "model": "m", "api_key": "k"})
    assert llm.config().provider == "anthropic"
    # Saved as "Not set": back to the environment's.
    llm.use({"provider": ""})
    assert llm.config().provider == "openai_compatible"


class _Err(Exception):
    def __init__(self, status):
        super().__init__(f"error {status}")
        self.status_code = status


class _Model:
    """A chat model whose structured-output methods answer from ``plan``:
    an exception to raise or a ``{"raw", "parsed"}`` result."""

    def __init__(self, plan, plain=None):
        self.plan, self.plain, self.tried = plan, plain, []

    def with_structured_output(self, schema, *, method, include_raw):
        self.tried.append(method)
        out = self.plan[method]
        return SimpleNamespace(
            ainvoke=AsyncMock(
                side_effect=out if isinstance(out, Exception) else None,
                return_value=out,
            )
        )

    async def ainvoke(self, msgs):
        self.tried.append(None)
        return self.plain


async def _chat(monkeypatch, model):
    monkeypatch.setattr(llm, "chat_model", lambda *a, **k: model)
    monkeypatch.setattr(llm, "model_id", AsyncMock(return_value="m"))
    cfg = llm.LlmConfig("openai_compatible", "m", "http://h/v1", "", "")
    return await llm.chat_json(
        cfg, [{"role": "user", "content": "hi"}], schema={"type": "object"}, hint="{}"
    )


@pytest.mark.asyncio
async def test_chat_json_falls_back_to_a_method_the_server_takes(monkeypatch):
    model = _Model(
        {
            "json_schema": _Err(400),
            "json_mode": {"raw": AIMessage("{}"), "parsed": {"a": 1}},
        }
    )
    assert await _chat(monkeypatch, model) == {"a": 1}
    assert model.tried == ["json_schema", "json_mode"]


@pytest.mark.asyncio
async def test_chat_json_reads_raw_json_and_skips_a_cut_off_reply(monkeypatch):
    cut = AIMessage("{", response_metadata={"finish_reason": "length"})
    model = _Model(
        {
            "json_schema": {"raw": cut, "parsed": None},
            "json_mode": {"raw": AIMessage('```json\n{"b": 2}\n```'), "parsed": None},
        }
    )
    assert await _chat(monkeypatch, model) == {"b": 2}


@pytest.mark.asyncio
async def test_chat_json_stops_at_a_bad_key(monkeypatch):
    model = _Model({"json_schema": _Err(401)})
    with pytest.raises(llm.LlmError, match="401"):
        await _chat(monkeypatch, model)
    assert model.tried == ["json_schema"]


@pytest.mark.asyncio
async def test_chat_json_asks_a_busy_server_one_way_only(monkeypatch):
    model = _Model({"json_schema": _Err(503)})
    with pytest.raises(llm.LlmError, match="503") as e:
        await _chat(monkeypatch, model)
    assert model.tried == ["json_schema"]
    assert "overloaded" in llm.plain(e.value)
    # One that chokes on the way it was asked is asked another.
    model = _Model(
        {
            "json_schema": _Err(500),
            "json_mode": {"raw": AIMessage("{}"), "parsed": {"a": 1}},
        }
    )
    assert await _chat(monkeypatch, model) == {"a": 1}


def test_a_status_is_read_however_the_provider_puts_it():
    google = Exception("503 UNAVAILABLE. {'error': {'code': 503}}")
    google.code = 503
    failed = llm._fail(google)
    assert str(failed).startswith("503: ") and llm.busy(failed)
    assert "overloaded" in failed.plain
    # Google's rate limit comes wrapped in an error with no status.
    limit = Exception("429 RESOURCE_EXHAUSTED")
    limit.code = 429
    wrapped = Exception("Error calling model")
    wrapped.__cause__ = limit
    assert str(llm._fail(wrapped)).startswith("429: ")
    # A provider's error code in words is no status.
    worded = Exception("no")
    worded.code = "invalid_api_key"
    assert llm._status(worded) is None


@pytest.mark.asyncio
async def test_only_the_status_check_gives_a_busy_server_one_try(monkeypatch):
    tries = []

    async def chat_json(*a, **k):
        tries.append(llm._one_try.get())
        raise llm.LlmError("503: loading", status=503)

    monkeypatch.setattr(llm, "model_id", AsyncMock(return_value="m"))
    monkeypatch.setattr(
        llm, "chat_model", lambda *a, **k: SimpleNamespace(profile=None)
    )
    monkeypatch.setattr(llm, "chat_json", chat_json)
    cfg = llm.LlmConfig("openai_compatible", "once", "http://h/v1", "", "")
    for one_try in (False, True):
        with pytest.raises(llm.LlmError):
            await llm.probe(cfg, one_try=one_try)
    assert tries == [False, True]


@pytest.mark.asyncio
async def test_the_status_keeps_what_a_failing_server_said(client, monkeypatch):
    from moire.api import llm as route

    cfg = llm.LlmConfig("openai_compatible", "m", "http://h/v1", "", "")
    monkeypatch.setattr(route.client, "config", lambda: cfg)
    said = llm.LlmError(
        "500: no such template", plain="The LLM server had a problem", status=500
    )
    monkeypatch.setattr(route.client, "probe", AsyncMock(side_effect=said))
    r = await client.get("/llm/status")
    assert r.json()["error"] == "500: no such template"


@pytest.mark.asyncio
async def test_a_busy_model_is_told_after_one_request(client):
    asked = 0

    async def serve(reader, writer):
        nonlocal asked
        head = await reader.readuntil(b"\r\n\r\n")
        size = re.search(rb"content-length: (\d+)", head.lower())
        await reader.readexactly(int(size[1]) if size else 0)
        asked += 1
        body = b'{"error": {"message": "high demand"}}'
        writer.write(
            b"HTTP/1.1 503 Service Unavailable\r\ncontent-type: application/json\r\n"
            b"connection: close\r\ncontent-length: %d\r\n\r\n" % len(body) + body
        )
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(serve, "127.0.0.1", 0)
    async with server:
        port = server.sockets[0].getsockname()[1]
        body = {
            "provider": "openai_compatible",
            "model": "m",
            "base_url": f"http://127.0.0.1:{port}/v1",
        }
        await client.put("/llm/connection", json=body)
        got = (await client.get("/llm/status", params={"fresh": True})).json()
    assert asked == 1
    assert not got["ok"] and "overloaded" in got["error"] and "{" not in got["error"]


class _ToolModel:
    def __init__(self, replies):
        self.replies = replies

    def bind_tools(self, tools, tool_choice):
        return self

    async def ainvoke(self, msgs):
        r = self.replies.pop(0)
        if isinstance(r, Exception):
            raise r
        return r


async def _tools(monkeypatch, model, call=None):
    monkeypatch.setattr(llm, "chat_model", lambda *a, **k: model)
    monkeypatch.setattr(llm, "model_id", AsyncMock(return_value="m"))
    cfg = llm.LlmConfig("openai_compatible", "m", "http://h/v1", "", "")
    messages = [{"role": "user", "content": "hi"}]
    return messages, await llm.run_tools(
        cfg, messages, tools=[], call=call or AsyncMock()
    )


@pytest.mark.asyncio
async def test_run_tools_gives_the_conversation_back_when_tools_are_refused(
    monkeypatch,
):
    messages, (out, text, took) = await _tools(monkeypatch, _ToolModel([_Err(400)]))
    assert (out, text, took) == (messages, None, False)


@pytest.mark.asyncio
async def test_run_tools_answers_each_call(monkeypatch):
    asked = AIMessage("", tool_calls=[{"name": "look", "args": {"q": "x"}, "id": "t1"}])
    call = AsyncMock(return_value={"found": 1})
    _, (out, text, took) = await _tools(
        monkeypatch, _ToolModel([asked, AIMessage("done")]), call
    )
    call.assert_awaited_once_with("look", {"q": "x"})
    assert (text, took) == ("done", True)
    assert isinstance(out[-1], ToolMessage) and out[-1].tool_call_id == "t1"


@pytest.mark.asyncio
async def test_connection_routes(client, monkeypatch):
    got = (await client.get("/llm/connection")).json()
    assert got["provider"] == "" and {p["id"] for p in got["providers"]} >= {
        "openai",
        "ollama",
    }
    body = {"provider": "openai", "model": "m", "api_key": "secret"}
    saved = (await client.put("/llm/connection", json=body)).json()
    assert saved["api_key"] == connection.MASK
    assert llm.config().api_key == "secret"
    # The mask sent back keeps the key.
    await client.put(
        "/llm/connection", json={**body, "model": "n", "api_key": connection.MASK}
    )
    assert (llm.config().model, llm.config().api_key) == ("n", "secret")

    listed = AsyncMock(return_value=["a", "b"])
    monkeypatch.setattr(llm, "list_models", listed)
    r = await client.post(
        "/llm/models", json={"provider": "openai", "api_key": connection.MASK}
    )
    assert r.json() == {"models": ["a", "b"]}
    assert listed.call_args.args[0].api_key == "secret"
    # Not enough to ask anything yet: no models, no call.
    r = await client.post("/llm/models", json={"provider": "openai_compatible"})
    assert r.json() == {"models": []}


@pytest.mark.asyncio
async def test_probe_tells_no_server_from_a_text_only_model(monkeypatch):
    monkeypatch.setattr(llm, "model_id", AsyncMock(return_value="m"))
    monkeypatch.setattr(
        llm, "chat_model", lambda *a, **k: SimpleNamespace(profile=None)
    )
    cfg = llm.LlmConfig("openai_compatible", "m", "http://h/v1", "", "")
    # It answered, but not about the image: text only.
    monkeypatch.setattr(
        llm, "chat_json", AsyncMock(side_effect=llm.LlmError("no JSON"))
    )
    assert (await llm.probe(cfg, fresh=True))["vision"] is False
    # Nothing answered: an error, not a text-only model.
    monkeypatch.setattr(
        llm, "chat_json", AsyncMock(side_effect=llm.LlmUnreachable("Connection error."))
    )
    with pytest.raises(llm.LlmUnreachable):
        await llm.probe(cfg, fresh=True)


@pytest.mark.asyncio
async def test_chat_json_with_no_server_is_unreachable(monkeypatch):
    class APIConnectionError(Exception):
        pass

    model = _Model({"json_schema": APIConnectionError("Connection error.")})
    with pytest.raises(llm.LlmUnreachable):
        await _chat(monkeypatch, model)


@pytest.mark.asyncio
async def test_a_bad_certificate_path_is_a_status_not_a_crash(client):
    body = {
        "provider": "openai_compatible",
        "model": "m",
        "base_url": "https://127.0.0.1:9/v1",
        "ca_bundle": "/no/such/cert.pem",
    }
    await client.put("/llm/connection", json=body)
    r = await client.get("/llm/status", params={"fresh": True})
    assert r.status_code == 200
    assert r.json()["configured"] and not r.json()["ok"]


def test_the_masked_key_goes_only_where_it_was_saved_for():
    current = {
        "provider": "openai_compatible",
        "base_url": "https://mine/v1",
        "api_key": "secret",
    }
    same = connection.clean(
        {"base_url": "https://mine/v1/", "api_key": connection.MASK}, current
    )
    assert same["api_key"] == "secret"
    moved = connection.clean(
        {"base_url": "http://elsewhere/v1", "api_key": connection.MASK}, current
    )
    assert moved["api_key"] == ""
    other = connection.clean(
        {"provider": "openai", "api_key": connection.MASK}, current
    )
    assert other["api_key"] == ""


@pytest.mark.asyncio
async def test_a_half_filled_connection_is_not_saved(client):
    r = await client.put("/llm/connection", json={"provider": "openai", "api_key": "k"})
    assert r.status_code == 400
    assert (await client.get("/llm/connection")).json()["provider"] == ""


@pytest.mark.asyncio
async def test_run_tools_goes_on_without_tools_refused_mid_run(monkeypatch):
    asked = AIMessage("", tool_calls=[{"name": "look", "args": {}, "id": "t1"}])
    messages, (out, text, took) = await _tools(
        monkeypatch, _ToolModel([asked, _Err(400)]), AsyncMock(return_value={})
    )
    assert (out, text, took) == (messages, None, False)


@pytest.mark.asyncio
async def test_a_busy_server_is_no_verdict_on_vision(monkeypatch):
    monkeypatch.setattr(llm, "model_id", AsyncMock(return_value="m"))
    monkeypatch.setattr(
        llm, "chat_model", lambda *a, **k: SimpleNamespace(profile=None)
    )
    monkeypatch.setattr(
        llm,
        "chat_json",
        AsyncMock(side_effect=llm.LlmError("503: loading", status=503)),
    )
    cfg = llm.LlmConfig("openai_compatible", "busy", "http://h/v1", "", "")
    with pytest.raises(llm.LlmError):
        await llm.probe(cfg, fresh=True)
    assert (cfg, "busy") not in llm._probe_cache


def test_without_langchain_the_extra_is_what_to_install(monkeypatch):
    monkeypatch.setattr(llm, "has_langchain", lambda: False)
    assert not llm.installed("openai")
    assert {p["package"] for p in connection.providers()} == {llm.EXTRA}
    cfg = llm.LlmConfig(provider="openai", model="m", base_url="", api_key="k")
    with pytest.raises(llm.LlmUnreachable, match=r"moire-gallery\[llm\]"):
        llm.chat_model(cfg, "m", temperature=0, max_tokens=10)


async def test_a_model_that_refuses_a_temperature_is_asked_without(monkeypatch):
    from langchain_core.messages import AIMessage

    from moire.services.llm import client

    built: list = []

    class Fake:
        def __init__(self, temperature, tools=False):
            self.temperature = temperature
            self.tools = tools

        def with_structured_output(self, *a, **k):
            return self

        def bind_tools(self, *a, **k):
            return Fake(self.temperature, tools=True)

        async def ainvoke(self, msgs):
            await asyncio.sleep(0.01)
            if self.temperature is not None:
                raise RuntimeError(
                    "Error code: 400 - {'error': {'message': "
                    "'Unsupported parameter: temperature'}}"
                )
            if self.tools:
                return AIMessage(content="done")
            return {"raw": AIMessage(content='{"a": 1}'), "parsed": {"a": 1}}

    def build(cfg, model, temperature, max_tokens):
        built.append(temperature)
        return Fake(temperature)

    client.use(None)
    monkeypatch.setattr(client, "_build", build)
    monkeypatch.setattr(client, "installed", lambda p: True)
    monkeypatch.setattr(client, "model_id", AsyncMock(return_value="luna"))
    cfg = client.LlmConfig(provider="openai_compatible", model="luna", base_url="x")
    out = await client.chat_json(
        cfg, [{"role": "user", "content": "hi"}], schema={}, hint="{}"
    )
    assert out == {"a": 1}
    assert built == [0.2, None]
    # Remembered: the next call goes without at once.
    await client.chat_json(
        cfg, [{"role": "user", "content": "hi"}], schema={}, hint="{}"
    )
    assert built == [0.2, None]

    client.use(None)
    built.clear()
    _, text, took = await client.run_tools(
        cfg, [{"role": "user", "content": "hi"}], tools=[], call=AsyncMock()
    )
    assert (text, took) == ("done", True)
    assert built == [0.7, None]

    # Several at once, all on their way before the first is refused.
    ask = [{"role": "user", "content": "hi"}]
    client.use(None)
    got = await asyncio.gather(
        *(client.chat_json(cfg, ask, schema={}, hint="{}") for _ in range(3)),
        return_exceptions=True,
    )
    assert got == [{"a": 1}] * 3
    client.use(None)
    got = await asyncio.gather(
        *(client.run_tools(cfg, ask, tools=[], call=AsyncMock()) for _ in range(3))
    )
    assert [g[1:] for g in got] == [("done", True)] * 3
    client.use(None)


def test_no_row_is_no_profiles():
    assert connection.shape(None) == {"active": "", "model": "", "profiles": []}


@pytest.mark.asyncio
async def test_removing_a_new_profile_goes_back_to_the_one_in_use(client):
    home = {"provider": "openai_compatible", "base_url": "http://a/v1", "model": "one"}
    await client.put("/llm/connection", json={**home, "name": "home"})
    first = (await client.get("/llm/connection")).json()
    await client.put("/llm/connection/active", json={"id": first["id"], "model": "two"})
    work = (await client.post("/llm/connection/profiles", json={"name": "w"})).json()
    assert work["in_use"] == first["id"] and work["in_use_model"] == "two"
    r = (await client.delete(f"/llm/connection/profiles/{work['active']}")).json()
    assert r["active"] == first["id"] and r["in_use"] == first["id"]
    assert r["current_model"] == "two" and llm.config().model == "two"


@pytest.mark.asyncio
async def test_removing_the_fallback_leaves_nothing_in_use(client):
    home = {"provider": "openai_compatible", "base_url": "http://a/v1", "model": "one"}
    await client.put("/llm/connection", json={**home, "name": "home"})
    first = (await client.get("/llm/connection")).json()
    await client.post("/llm/connection/profiles", json={"name": "w"})
    r = (await client.delete(f"/llm/connection/profiles/{first['id']}")).json()
    assert r["in_use"] == "" and "fallback" not in await connection.read()


@pytest.mark.asyncio
async def test_max_parallel_is_kept_until_dropped(client):
    body = {"provider": "openai_compatible", "base_url": "http://a/v1", "model": "m"}
    saved = (
        await client.put("/llm/connection", json={**body, "max_parallel": 3})
    ).json()
    assert saved["max_parallel"] == 3 and llm._slots.size == 3
    # A save without it keeps it.
    saved = (await client.put("/llm/connection", json=body)).json()
    assert saved["max_parallel"] == 3 and llm._slots.size == 3
    saved = (
        await client.put("/llm/connection", json={**body, "max_parallel": 0})
    ).json()
    assert saved["max_parallel"] is None and llm._slots.size == llm.LOCAL_PARALLEL
    r = await client.put("/llm/connection", json={**body, "max_parallel": 33})
    assert r.status_code == 422
    assert connection.clean({"max_parallel": 50}, {})["max_parallel"] == 32
    assert "max_parallel" not in connection.clean({"max_parallel": "4"}, {})


@pytest.mark.asyncio
async def test_profiles_switch_with_a_model_for_now(client):
    local = {"provider": "openai_compatible", "base_url": "http://a/v1", "model": "one"}
    assert (
        await client.put(
            "/llm/connection", json={**local, "name": "home", "max_output_tokens": 4096}
        )
    ).status_code == 200
    first = (await client.get("/llm/connection")).json()
    r = await client.post("/llm/connection/profiles", json={"name": "work"})
    second = r.json()
    assert second["name"] == "work" and second["provider"] == ""
    assert [p["name"] for p in second["profiles"]] == ["home", "work"]
    # A new connection not set up yet leaves the one before it in use.
    assert llm.config().base_url == "http://a/v1"
    assert second["in_use"] == first["id"] and second["in_use_model"] == "one"

    other = {"provider": "openai_compatible", "base_url": "http://b/v1", "model": "two"}
    await client.put("/llm/connection", json=other)
    assert llm.config().model == "two"
    assert llm.config().max_output_tokens is None
    assert (await client.get("/llm/connection")).json()["in_use"] == second["id"]

    # Back to the first, with another of its models for now: its default stays.
    r = await client.put(
        "/llm/connection/active", json={"id": first["id"], "model": "three"}
    )
    assert r.json()["current_model"] == "three" and r.json()["model"] == "one"
    assert (llm.config().base_url, llm.config().model) == ("http://a/v1", "three")
    assert llm.config().max_output_tokens == 4096
    # Saving it from Settings brings its default back.
    await client.put("/llm/connection", json=local)
    assert llm.config().model == "one"
    assert llm.config().max_output_tokens == 4096
    saved = await client.put("/llm/connection", json={**local, "max_output_tokens": 0})
    assert saved.json()["max_output_tokens"] is None
    assert llm.config().max_output_tokens is None

    await client.patch(
        f"/llm/connection/profiles/{first['id']}", json={"name": "codex"}
    )
    r = await client.delete(f"/llm/connection/profiles/{first['id']}")
    assert [p["name"] for p in r.json()["profiles"]] == ["work"]
    assert r.json()["active"] == second["id"] and llm.config().model == "two"
    assert (
        await client.put("/llm/connection/active", json={"id": "nope"})
    ).status_code == 404


def test_a_pasted_certificate_is_trusted_as_text(monkeypatch):
    seen = {}
    monkeypatch.setattr(
        llm.ssl, "create_default_context", lambda **kw: seen.update(kw) or "ctx"
    )
    pem = "-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----"
    cfg = llm.LlmConfig(provider="openai_compatible", model="m", ca_bundle=pem)
    assert llm._verify(cfg) == "ctx" and seen == {"cadata": pem}
    seen.clear()
    llm._verify(llm.LlmConfig(provider="ollama", model="m", ca_bundle="/x.pem"))
    assert seen == {"cafile": "/x.pem"}
