"""A chat message that asks for a calibration or for tests: the app says
where to start one, and nothing is started."""

from __future__ import annotations

import ast
import dataclasses
from pathlib import Path

import pytest
import sqlalchemy as sa

from moire.database import schema as t
from moire.database.db import async_conn
from moire.services.llm import client as llm, run_words, writer
from moire.services.llm.run_words import CALIBRATE, EXPERIMENT
from moire.services.tags import categories


@pytest.mark.parametrize(
    "message, said",
    [
        ("Should I calibrate this checkpoint?", CALIBRATE),
        ("you could run a few tests", EXPERIMENT),
        ("Can you run some tests to find a better fog weight?", EXPERIMENT),
        ("Start an experiment for more fog.", EXPERIMENT),
        ("Try a few different CFG values", CALIBRATE),
        ("Run a sweep over the samplers please", CALIBRATE),
        ("Ok. Could you experiment with it for me?", EXPERIMENT),
        ("How do I calibrate this model?", CALIBRATE),
        ("I'd like you to run a few experiments", EXPERIMENT),
        ("Calibrate it, and run a few experiments on the fog.", CALIBRATE),
    ],
)
def test_asked_alone_the_app_answers(message, said):
    assert run_words.said(message) == said
    assert run_words.only_asks(message)


@pytest.mark.parametrize(
    "message",
    [
        "more fog",
        "Add a test pattern on the television.",
        "She is running in the rain.",
        "Don't run any tests, just add rain.",
        "What did the last test show?",
        "a colour calibration chart on the wall",
        "Try rain instead.",
        "Did the experiment run?",
        "What does 'run tests' mean in this screenshot?",
        'The sign should read "RUN TESTS BEFORE OPENING"',
        "What does it mean to calibrate a monitor?",
        "How do I calibrate my monitor?",
        "How do I calibrate monitors?",
        "Can you run unit tests?",
        "A scientist running tests in a bright lab",
        "Make it look like she is doing experiments.",
        "An engineer calibrating a telescope",
        "The sign says run tests",
    ],
)
def test_other_messages_are_left_alone(message):
    assert run_words.said(message) == ""


def test_an_edit_asked_beside_it_is_still_made():
    message = "Add rain and run a few tests."
    assert run_words.said(message) == EXPERIMENT
    assert not run_words.only_asks(message)


@pytest.fixture
def ai(monkeypatch):
    calls = []

    async def chat_json(cfg, messages, *, name="reply", **_):
        calls.append(name)
        return {
            "changes": [], "negative_add": [], "cast_changes": [], "search": [],
            "recommend_slot": 0, "reason": "", "find_images": {}, "show": [],
            "reply": "I've started the tests for you.",
        }  # fmt: skip

    monkeypatch.setattr(llm, "chat_json", chat_json)
    llm.use({"provider": "openai_compatible", "model": "m", "base_url": "http://x"})
    yield calls
    llm.use(None)


async def test_chat_starts_nothing_and_says_where(client, ai):
    body = {"text": "you could run a few tests", "chat": True}
    edit = {**body, "current": "street, fog", "tags": ["street", "fog"], "layers": ""}
    for path, sent in (("edit", edit), ("write", body)):
        r = await client.post(f"/llm/{path}", json=sent)
        assert r.status_code == 200, r.text
        (v,) = r.json()["variants"]
        assert v["reply"] == EXPERIMENT
    assert ai == []
    # Beside something else the model is asked, and its word isn't taken.
    sent = {**edit, "text": "Is the fog too thick? Run a few tests."}
    (v,) = (await client.post("/llm/edit", json=sent)).json()["variants"]
    assert ai and v["reply"] == EXPERIMENT and "started" not in v["reply"]
    async with async_conn() as conn:
        for table in (t.runs, t.generation_batches):
            assert (await conn.execute(sa.select(table))).first() is None


async def test_the_edit_beside_it_comes_through(client, monkeypatch):
    async def vocab():
        return dataclasses.replace(
            categories.EMPTY, general=frozenset({"street", "fog", "rain"})
        )

    async def chat_json(cfg, messages, **_):
        return {
            "changes": [{"before": "", "after": "rain"}], "negative_add": [],
            "cast_changes": [], "search": [], "recommend_slot": 0, "reason": "",
            "find_images": {}, "show": [],
            "reply": "I added rain and started the tests for you.",
        }  # fmt: skip

    monkeypatch.setattr(categories, "load", vocab)
    monkeypatch.setattr(llm, "chat_json", chat_json)
    llm.use({"provider": "openai_compatible", "model": "m", "base_url": "http://x"})
    try:
        sent = {
            "text": "Add rain and run a few tests.", "chat": True, "layers": "",
            "current": "street, fog", "tags": ["street", "fog"],
        }  # fmt: skip
        (v,) = (await client.post("/llm/edit", json=sent)).json()["variants"]
    finally:
        llm.use(None)
    assert [c["after"] for c in v["changes"]] == ["rain"]
    assert EXPERIMENT in v["reply"] and "started" not in v["reply"]
    async with async_conn() as conn:
        for table in (t.runs, t.generation_batches):
            assert (await conn.execute(sa.select(table))).first() is None


def test_only_the_planner_knows_the_engine():
    """No module of the chat can start a run: the planner alone, with the
    modules it is made of, imports the runs, and nothing but startup imports it. A deleted conversation ends its
    own runs, which is all ``conversations.py`` has them for."""
    root = Path(writer.__file__).parent
    own = ("search_steps.py", "compare_images.py")
    for path in root.glob("*.py"):
        if path.name in ("experiment.py", *own):
            continue
        text = path.read_text(encoding="utf-8")
        for node in ast.walk(ast.parse(text)):
            if isinstance(node, ast.ImportFrom):
                named = {f"{node.module or ''}.{a.name}" for a in node.names}
                if path.name != "conversations.py":
                    assert not any("generate.runs" in n for n in named), path.name
                planner = (".experiment", ".search_steps", ".compare_images")
                assert not any(n.endswith(planner) for n in named), path.name
        if path.name == "conversations.py":
            assert "run_engine.start" not in text and ".start(" not in text
