import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from langchain_core.messages import AIMessage

from moire.core.config import settings
from moire.services.llm import client as llm


@pytest.fixture(autouse=True)
def _no_stored_connection():
    llm.use(None)
    yield
    llm.use(None)


# --- parse_json ---------------------------------------------------------------


def test_parse_json_reads_a_fenced_reply():
    assert llm.parse_json('```json\n{"a": 1}\n```') == {"a": 1}
    assert llm.parse_json('```\n{"a": [1, 2]}\n```') == {"a": [1, 2]}


def test_parse_json_finds_the_object_in_prose():
    text = 'Sure, here it is: {"a": {"b": 2}} Hope that helps.'
    assert llm.parse_json(text) == {"a": {"b": 2}}


def test_parse_json_wants_an_object():
    with pytest.raises(llm.LlmError, match="isn't a JSON object"):
        llm.parse_json("[1, 2]")


def test_parse_json_with_no_json():
    with pytest.raises(llm.LlmError, match="holds no JSON object"):
        llm.parse_json("I can't help with that.")
    with pytest.raises(llm.LlmError, match="isn't valid JSON"):
        llm.parse_json("{not json}")


# --- the limiter ----------------------------------------------------------------


async def _hold(slots, name, log, gate, background=False):
    async def run():
        async with slots.slot():
            log.append(name)
            await gate.wait()

    if background:
        with llm.background():
            return await run()
    return await run()


async def _settle():
    for _ in range(5):
        await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_slots_take_calls_in_order_up_to_the_size():
    slots = llm._Slots(2)
    log, gate = [], asyncio.Event()
    tasks = [asyncio.create_task(_hold(slots, n, log, gate)) for n in "abc"]
    await _settle()
    assert log == ["a", "b"] and slots.active == 2
    gate.set()
    await asyncio.gather(*tasks)
    assert log == ["a", "b", "c"] and slots.active == 0


@pytest.mark.asyncio
async def test_foreground_calls_go_ahead_of_background_ones():
    slots = llm._Slots(1)
    log = []
    first, rest = asyncio.Event(), asyncio.Event()
    a = asyncio.create_task(_hold(slots, "fg1", log, first))
    await _settle()
    bg = asyncio.create_task(_hold(slots, "bg", log, rest, background=True))
    await _settle()
    fg = asyncio.create_task(_hold(slots, "fg2", log, rest))
    await _settle()
    first.set()
    rest.set()
    await asyncio.gather(a, bg, fg)
    assert log == ["fg1", "fg2", "bg"]


@pytest.mark.asyncio
async def test_background_waits_while_a_foreground_call_runs_with_room_left():
    slots = llm._Slots(4)
    log, fg_gate, bg_gate = [], asyncio.Event(), asyncio.Event()
    fg = asyncio.create_task(_hold(slots, "fg", log, fg_gate))
    await _settle()
    bg = asyncio.create_task(_hold(slots, "bg", log, bg_gate, background=True))
    await _settle()
    assert log == ["fg"]
    fg_gate.set()
    await _settle()
    assert log == ["fg", "bg"]
    bg_gate.set()
    await asyncio.gather(fg, bg)


@pytest.mark.asyncio
async def test_a_cancelled_waiter_gives_its_turn_on():
    slots = llm._Slots(1)
    log, gate = [], asyncio.Event()
    a = asyncio.create_task(_hold(slots, "a", log, gate))
    await _settle()
    b = asyncio.create_task(_hold(slots, "b", log, gate))
    c = asyncio.create_task(_hold(slots, "c", log, gate, background=True))
    await _settle()
    b.cancel()
    gate.set()
    await asyncio.gather(a, c)
    assert log == ["a", "c"] and slots.active == 0 and slots.fg_active == 0


def test_the_size_comes_from_the_connection(monkeypatch):
    monkeypatch.setattr(settings, "llm_provider", "")
    monkeypatch.setattr(settings, "llm_base_url", "")
    llm.use({"provider": "openai_compatible", "base_url": "http://h/v1"})
    assert llm._slots.size == llm.LOCAL_PARALLEL
    llm.use({"provider": "openai", "model": "m", "api_key": "k"})
    assert llm._slots.size == llm.HOSTED_PARALLEL
    llm.use({"provider": "openai", "model": "m", "max_parallel": 2})
    assert llm._slots.size == 2
    llm.use(None)
    assert llm._slots.size == llm.LOCAL_PARALLEL


class _Slow:
    """A model whose calls wait on ``gate``, counting how many run at once."""

    def __init__(self, gate):
        self.gate, self.running, self.most = gate, 0, 0

    def with_structured_output(self, *a, **k):
        return self

    async def ainvoke(self, msgs):
        self.running += 1
        self.most = max(self.most, self.running)
        await self.gate.wait()
        self.running -= 1
        return {"raw": AIMessage("{}"), "parsed": {"ok": 1}}


@pytest.mark.asyncio
async def test_chat_json_calls_wait_for_a_slot(monkeypatch):
    gate = asyncio.Event()
    model = _Slow(gate)
    monkeypatch.setattr(llm, "chat_model", lambda *a, **k: model)
    cfg = llm.LlmConfig("openai_compatible", "m", "http://h/v1")
    msgs = [{"role": "user", "content": "hi"}]
    calls = [
        asyncio.create_task(llm.chat_json(cfg, msgs, schema={}, hint="{}"))
        for _ in range(3)
    ]
    await _settle()
    assert model.running == 1 and len(llm._slots.fg_waiting) == 2
    gate.set()
    assert await asyncio.gather(*calls) == [{"ok": 1}] * 3
    assert model.most == 1


@pytest.mark.asyncio
async def test_a_replaced_connection_closes_its_clients_after_its_calls():
    old = llm._slots
    closed = []
    old.clients.append(
        SimpleNamespace(aclose=AsyncMock(side_effect=lambda: closed.append(1)))
    )
    with old.pinned():
        llm.use(None)
        await _settle()
        assert old.retired and closed == []
    await _settle()
    assert len(closed) == 1 and old.clients == []


# --- probe ------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_concurrent_probes_send_one_image(monkeypatch):
    monkeypatch.setattr(llm, "model_id", AsyncMock(return_value="m"))
    monkeypatch.setattr(
        llm, "chat_model", lambda *a, **k: SimpleNamespace(profile=None)
    )
    gate = asyncio.Event()

    async def answer(*a, **k):
        await gate.wait()
        return {"background": "red", "shape": "blue"}

    asked = AsyncMock(side_effect=answer)
    monkeypatch.setattr(llm, "chat_json", asked)
    cfg = llm.LlmConfig("openai_compatible", "m", "http://h/v1")
    probes = [asyncio.create_task(llm.probe(cfg)) for _ in range(3)]
    await _settle()
    gate.set()
    got = await asyncio.gather(*probes)
    assert [g["vision"] for g in got] == [True] * 3
    assert asked.await_count == 1
    # A fresh ask after that probes again.
    await llm.probe(cfg, fresh=True)
    assert asked.await_count == 2


# --- plain failures and usage ------------------------------------------------


def _sdk(status=None, name="APIError", text="boom"):
    return type(name, (Exception,), {"status_code": status})(text)


@pytest.mark.parametrize(
    "exc, words",
    [
        (_sdk(401, text="Incorrect API key sk-abc"), "credentials"),
        (_sdk(429, text='{"error":"quota"}'), "rate limit"),
        (_sdk(503), "overloaded"),
        (_sdk(500), "server had a problem"),
        (_sdk(name="ConnectError", text="[Errno 111]"), "reach"),
        (_sdk(name="ReadTimeout", text="x"), "too long"),
        (
            _sdk(name="OutputParserException", text="Invalid json output at 3"),
            "didn't make sense",
        ),
    ],
)
def test_failures_reach_the_person_in_plain_words(exc, words):
    err = llm._fail(exc)
    assert words in llm.plain(err)
    assert "sk-abc" not in llm.plain(err) and "{" not in llm.plain(err)


def test_the_provider_text_stays_in_the_error_for_telling_a_busy_server():
    assert str(llm._fail(_sdk(429, text="slow down"))).startswith("429:")


def test_a_bad_json_reply_hides_the_parser_offset():
    with pytest.raises(llm.LlmError) as e:
        llm.parse_json("{not json at all}")
    assert "char" not in llm.plain(e.value)


def test_usage_logs_cached_tokens(caplog):
    msg = AIMessage(
        content="x",
        usage_metadata={
            "input_tokens": 100,
            "output_tokens": 5,
            "total_tokens": 105,
            "input_token_details": {"cache_read": 80},
        },
    )
    with caplog.at_level("DEBUG", logger=llm.log.name):
        llm._log_usage("m", msg)
    assert "cached 80" in caplog.text and "input 100" in caplog.text


@pytest.mark.asyncio
@pytest.mark.parametrize("cap, expected", [(None, 1500), (4096, 4096)])
async def test_connection_output_tokens(monkeypatch, cap, expected):
    gate = asyncio.Event()
    gate.set()
    seen = []

    def model(*args, **kwargs):
        seen.append(kwargs["max_tokens"])
        return _Slow(gate)

    monkeypatch.setattr(llm, "chat_model", model)
    cfg = llm.LlmConfig("openai_compatible", "m", "http://h/v1", max_output_tokens=cap)
    await llm.chat_json(cfg, [{"role": "user", "content": "hi"}], schema={}, hint="{}")
    assert seen == [expected]
