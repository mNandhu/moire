"""A fake OpenAI-compatible LLM server for the e2e suite.

Never a real model: replies are canned, keyed on the JSON schema the app
asks for (``response_format.json_schema.name``, else the schema's fields).

- The vision probe (a red square with a blue circle) is answered right
  unless vision is switched off.
- ``feedback``: of the prompted tags the tagger missed, the first is there
  after all and the rest are not drawn; one fix weights the first absent
  tag up. Neutral words only.
- Any other schema gets the smallest reply that fits it.

``POST /fake/mode`` switches behaviour for the specs that need it:
``vision`` (bool), ``fail`` (an HTTP status the next ``fail_count``
requests get), ``runaway`` (how many next replies are cut off at the token
limit). ``POST /fake/reset`` puts it back. ``GET /fake/calls`` lists the
schema names asked for, newest last.
"""

from __future__ import annotations

import json
import re
import time
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

MODEL = "fake-vision"
app = FastAPI()
DEFAULT = {"vision": True, "fail": 0, "fail_count": 0, "runaway": 0}
MODE: dict[str, Any] = dict(DEFAULT)
CALLS: list[str] = []


@app.post("/fake/mode")
async def set_mode(request: Request):
    MODE.update(await request.json())
    return MODE


@app.post("/fake/reset")
def reset():
    MODE.clear()
    MODE.update(DEFAULT)
    CALLS.clear()
    return MODE


@app.get("/fake/calls")
def calls():
    return CALLS


@app.get("/v1/models")
def models():
    return {
        "object": "list",
        "data": [{"id": MODEL, "object": "model", "owned_by": "fake"}],
    }


def _texts(messages: list[dict]) -> str:
    out = []
    for m in messages:
        c = m.get("content")
        if isinstance(c, str):
            out.append(c)
        elif isinstance(c, list):
            out += [
                p.get("text", "")
                for p in c
                if isinstance(p, dict) and p.get("type") == "text"
            ]
    return "\n".join(out)


def _minimal(schema: dict) -> Any:
    """The smallest value that fits ``schema``."""
    if "enum" in schema:
        return schema["enum"][0]
    kind = schema.get("type")
    if isinstance(kind, list):
        kind = next((k for k in kind if k != "null"), "null")
    if kind == "object":
        props = schema.get("properties") or {}
        return {
            k: _minimal(props.get(k) or {}) for k in schema.get("required") or props
        }
    if kind == "array":
        return []
    if kind in ("integer", "number"):
        return 0
    if kind == "boolean":
        return False
    if kind == "null":
        return None
    return "fake"


def _feedback(text: str) -> dict:
    m = re.search(r"MISSED \(prompted, tagger didn't see\): (.*)", text)
    missed = [
        t.strip()
        for t in (m.group(1) if m else "").split(",")
        if t.strip() and t.strip() != "none"
    ]
    verdicts = [
        {
            "tag": t,
            "verdict": "tagger_missed" if i == 0 else "absent",
            "note": "Seen in the picture" if i == 0 else "Not drawn",
        }
        for i, t in enumerate(missed)
    ]
    absent = [v["tag"] for v in verdicts if v["verdict"] == "absent"]
    return {
        "missed": verdicts,
        "unwanted": [],
        "fixes": [
            {
                "op": "weight_up",
                "tag": absent[0],
                "where": "positive",
                "why": "Not drawn yet",
            }
        ]
        if absent
        else [],
        "summary": "A plain test picture.",
    }


def _schema(body: dict) -> tuple[str, dict]:
    rf = body.get("response_format") or {}
    js = rf.get("json_schema") or {}
    if js:
        return js.get("name") or "", js.get("schema") or {}
    return "", {}


@app.post("/v1/chat/completions")
async def chat(request: Request):
    body = await request.json()
    messages = body.get("messages") or []
    text = _texts(messages)
    name, schema = _schema(body)
    props = set((schema.get("properties") or {}).keys())
    probe = props == {"background", "shape"} or "shape's colour" in text
    name = (
        "probe"
        if probe
        else name or ("feedback" if "MISSED (prompted" in text else "reply")
    )
    CALLS.append(name)
    if MODE["fail_count"] > 0 and MODE["fail"]:
        MODE["fail_count"] -= 1
        return JSONResponse(
            {"error": {"message": "fake failure"}}, status_code=int(MODE["fail"])
        )
    if probe:
        reply: Any = (
            {"background": "red", "shape": "blue"}
            if MODE["vision"]
            else {"background": "unknown", "shape": "unknown"}
        )
    elif name == "prompt" or {"title", "prompt"} <= props:
        reply = {"title": "Garden scene", "prompt": "garden, smile"}
        if "reply" in props:
            reply["reply"] = "A smiling figure in a garden."
    elif name == "edit_prompt" or "changes" in props:
        # Conversation asks for a reply too; a question is just answered.
        asked = text.lower().rsplit("request:", 1)[-1]
        # A library request: search first, then show the first image found.
        if "my best" in asked and "find_images" in props:
            found = re.findall(
                r'"id": "([^"]+)"', text.rsplit("Library search results", 1)[-1]
            )
            searched = "Library search results" in text
            return _answer(
                body,
                {
                    "reply": "Here is your best one." if searched else "",
                    "changes": [],
                    "negative_add": [],
                    "swaps": [],
                    "search": [],
                    "recommend_slot": 0,
                    "reason": "",
                    # Newest: an image this run made, so it has generation data to take.
                    "find_images": None if searched else {"sort": "newest"},
                    "show": found[:1],
                },
            )
        question = "how can we improve" in asked
        reply = {
            "changes": [] if question else [{"before": "smile", "after": ""}],
            "reason": "" if question else "Remove the smile",
            "negative_add": [],
            "swaps": [],
            "search": [],
            "recommend_slot": 0,
        }
        if "reply" in props:
            reply["reply"] = (
                "Softer light would help the face read better."
                if question
                else "It came out close to the prompt. The smile could go."
                if "just came in" in asked
                else "I took out the smile, as asked."
            )
    elif name == "feedback" or "MISSED (prompted" in text:
        reply = _feedback(text)
    else:
        reply = _minimal(schema) if schema else {}
    return _answer(body, reply)


def _answer(body: dict, reply: Any) -> dict:
    finish = "stop"
    content = json.dumps(reply)
    if MODE["runaway"] > 0:
        MODE["runaway"] -= 1
        finish, content = "length", "{" + " " * 200
    return {
        "id": f"fake-{len(CALLS)}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": body.get("model") or MODEL,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": content},
                "finish_reason": finish,
            }
        ],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
    }
