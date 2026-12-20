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
        llm, "chat_json", AsyncMock(side_effect=llm.LlmError("503: loading"))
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
