"""A fake OpenAI-compatible LLM server for the e2e suite.

Never a real model: replies are canned, keyed on the JSON schema the app
asks for (``response_format.json_schema.name``; the vision probe by its
fields).

- The vision probe (a red square with a blue circle) is answered right
  unless vision is switched off.
- ``feedback``: of the prompted tags the tagger missed, the first is there
  after all and the rest are not drawn; one fix weights the first absent
  tag up. Neutral words only.
- ``edit_prompt``: a request with "outdoors" adds snow and lake on the
  first answer and scenery on the next two (so three drafts are Option 1
  and two alike); "frozen" adds snow and lake too. With a suggestion still
  open, "instead" refines it to frost alone. "what do we keep" says whether
  the request's brief keeps film grain. Where it is asked for weights, "the
  fog is barely there" turns fog up and "the fog back to normal" resets it.
- ``prompt`` (a written one): "garden, smile"; refining an open one gives
  the prompt it was sent back with rain added.
- ``brief_capture`` (the working brief's own call): "keep the grain" adds
  film grain, with one entry quoting nothing the user said (the app drops
  it); any other message adds nothing.
- ``read_back`` (the clash check): with "frozen" in the request, lake
  clashes and goes, and so does garden, a tag already in the prompt.
- Any other schema gets the smallest reply that fits it.

``POST /fake/mode`` switches behaviour for the specs that need it:
``vision`` (bool), ``fail`` (an HTTP status the next ``fail_count``
requests get), ``delay`` (seconds each answer takes). ``POST /fake/reset`` puts it back. ``GET /fake/calls``
lists the schema names asked for, newest last, and ``GET /fake/images`` the
images each of those requests carried but the probe's (data URLs).
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

MODEL = "fake-vision"
app = FastAPI()
DEFAULT = {"vision": True, "fail": 0, "fail_count": 0, "delay": 0}
MODE: dict[str, Any] = dict(DEFAULT)
CALLS: list[str] = []
IMAGES: list[list[str]] = []
# "outdoors" edits answered so far: the first of each three differs.
OUTDOORS = [0]


@app.post("/fake/mode")
async def set_mode(request: Request):
    MODE.update(await request.json())
    return MODE


@app.post("/fake/reset")
def reset():
    MODE.clear()
    MODE.update(DEFAULT)
    CALLS.clear()
    IMAGES.clear()
    OUTDOORS[0] = 0
    return MODE


@app.get("/fake/calls")
def calls():
    return CALLS


@app.get("/fake/images")
def images():
    return IMAGES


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


def _images(messages: list[dict]) -> list[str]:
    return [
        p["image_url"]["url"]
        for m in messages
        if isinstance(m.get("content"), list)
        for p in m["content"]
        if isinstance(p, dict) and p.get("type") == "image_url"
    ]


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
            "boxes": [[220, 135, 560, 480]] if i == 0 else [],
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
    if not probe:
        IMAGES.append(_images(messages))
    if MODE["fail_count"] > 0 and MODE["fail"]:
        MODE["fail_count"] -= 1
        return JSONResponse(
            {"error": {"message": "fake failure"}}, status_code=int(MODE["fail"])
        )
    if MODE["delay"] and not probe:
        await asyncio.sleep(float(MODE["delay"]))
    if probe:
        reply: Any = (
            {"background": "red", "shape": "blue"}
            if MODE["vision"]
            else {"background": "unknown", "shape": "unknown"}
        )
    elif name == "prompt":
        reply = {"title": "Garden scene", "prompt": "garden, smile"}
        current = re.search(r"Current prompt:\n(.*)\n", text)
        if current and "still open (not applied) when" in text:
            reply = {"title": "Rainy scene", "prompt": f"{current.group(1)}, rain"}
        if "reply" in props:
            reply["reply"] = "A smiling figure in a garden."
    elif name == "read_back":
        reply = (
            {
                "picture": "A frozen lake under snow",
                "conflicts": ["a lake beside snow on frozen ground"],
                "remove": ["lake", "garden"],
            }
            if "frozen" in text.lower()
            else {"picture": "One plain picture", "conflicts": [], "remove": []}
        )
    elif name == "brief_capture":
        latest = text.rsplit("Latest message:", 1)[-1].lower()
        reply = {k: [] for k in ("keep", "change", "avoid", "concerns", "drop")}
        if "keep the grain" in latest:
            reply["keep"] = [
                {"text": "film grain", "said": "keep the grain"},
                {"text": "crowds", "said": "words the user never wrote"},
            ]
    elif name == "edit_prompt":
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
                    "cast_changes": [],
                    "search": [],
                    "recommend_slot": 0,
                    "reason": "",
                    # Newest: an image this run made, so it has generation data to take.
                    "find_images": {} if searched else {"sort": "newest"},
                    "show": found[:1],
                },
            )
        if "still open (not applied)" in text and "instead" in asked:
            # An edit of the prompt with the suggestion in it.
            reply = {
                "changes": [
                    {"before": "snow", "after": "frost"},
                    {"before": "lake", "after": ""},
                ],
                "reason": "",
                "negative_add": [],
                "cast_changes": [],
                "search": [],
                "recommend_slot": 0,
                "reply": "Frost alone, then.",
            }
            return _answer(body, reply)
        # The working brief: "keep the grain" is answered (the brief's own
        # call adds it); "what do we keep" answers from the brief the
        # request carries.
        if "find_images" in props and "keep the grain" in asked:
            return _answer(body, {**_EMPTY_EDIT, "reply": "I'll keep the grain."})
        if "find_images" in props and "what do we keep" in asked:
            held = "Keep: film grain" in text
            return _answer(
                body,
                {
                    **_EMPTY_EDIT,
                    "reply": "The brief keeps the film grain."
                    if held
                    else "Nothing is kept yet.",
                },
            )
        named = re.search(r"the (\w+) (is barely there|back to normal)", asked)
        if named and "weights" in props:
            up = named[2] == "is barely there"
            weight = {
                "tag": named[1],
                "in": "prompt",
                "to": "up" if up else "reset",
                "number": 0,
            }
            said = (
                f"I'll turn the {named[1]} up."
                if up
                else f"The {named[1]} is back to normal."
            )
            return _answer(body, {**_EMPTY_EDIT, "weights": [weight], "reply": said})
        added = _added(asked)
        if added:
            reply = {
                "changes": [{"before": "", "after": t} for t in added],
                "reason": "For the setting",
                "negative_add": [],
                "cast_changes": [],
                "search": [],
                "recommend_slot": 0,
            }
            if "reply" in props:
                reply["reply"] = "Some " + " and ".join(added) + " would set the scene."
            return _answer(body, reply)
        question = "how can we improve" in asked
        reply = {
            "changes": [] if question else [{"before": "smile", "after": ""}],
            "reason": "" if question else "Remove the smile",
            "negative_add": [],
            "cast_changes": [],
            "search": [],
            "recommend_slot": 0,
        }
        if "reply" in props:
            reply["reply"] = (
                "Softer light would help the face read better."
                if question
                else "It came out close to the prompt. The smile could go."
                if "just judged" in asked
                else "I took out the smile, as asked."
            )
    elif name == "feedback":
        reply = _feedback(text)
    else:
        reply = _minimal(schema) if schema else {}
    return _answer(body, reply)


#: An edit answer that changes nothing.
_EMPTY_EDIT = {
    "changes": [],
    "reason": "",
    "negative_add": [],
    "cast_changes": [],
    "search": [],
    "recommend_slot": 0,
    "find_images": {},
}


def _added(asked: str) -> list[str]:
    """The tags an additive edit request gets, none for any other."""
    if "frozen" in asked:
        return ["snow", "lake"]
    if "outdoors" not in asked:
        return []
    first = OUTDOORS[0] % 3 == 0
    OUTDOORS[0] += 1
    return ["snow", "lake"] if first else ["scenery"]


def _answer(body: dict, reply: Any) -> dict:
    return {
        "id": f"fake-{len(CALLS)}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": body.get("model") or MODEL,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": json.dumps(reply)},
                "finish_reason": "stop",
            }
        ],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
    }
