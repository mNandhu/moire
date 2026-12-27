"""Images added to a conversation that aren't in the library
(services/llm/pictures.py): made ready and stripped, shown to the model with
the request, and kept only while a turn saved here names them."""

from __future__ import annotations

import asyncio
import base64
import io
import json
from unittest.mock import AsyncMock

import pytest
from PIL import Image

from moire.core.config import settings
from moire.services.library import storage_fs
from moire.services.llm import client as llm, memory, pictures, clash, edit_prompts

KEY = "thread-key-0001"
URL = f"/llm/conversations/{KEY}"
SECRET = b"a quiet secret"


def png(size=(40, 30), color="teal", mode="RGB", fmt="PNG", **save) -> bytes:
    buf = io.BytesIO()
    Image.new(mode, size, color).save(buf, fmt, **save)
    return buf.getvalue()


async def ready(client, raw: bytes) -> tuple[str, bytes]:
    r = await client.post("/llm/conversations/images/prepare", content=raw)
    assert r.status_code == 200, r.text
    return r.json()["id"], base64.b64decode(r.json()["data"])


async def post(client, rev, parts, key=KEY):
    r = await client.post(
        f"/llm/conversations/{key}",
        json={"rev": rev, "last": 1, "parts": parts, "by": "page-a"},
    )
    return r.json()


def turn(picture=None, order=1, **kw) -> dict:
    own = {"attachments": [{"picture": picture}]} if picture else {}
    return {"order": order, "message": "like this", "reply": "", **own, **kw}


def files() -> list[str]:
    root = settings.thumb_root_path
    return sorted(p.name for p in root.rglob("*") if p.is_file())


async def test_prepared_upright_scaled_and_stripped_and_nothing_kept(client):
    # Wide as stored, tall as shown: the left half ends up on top.
    img = Image.new("RGB", (1600, 800), "red")
    img.paste("blue", (800, 0, 1600, 800))
    exif = img.getexif()
    exif[0x0112] = 6
    exif[0x010E] = SECRET.decode()
    buf = io.BytesIO()
    img.save(buf, "JPEG", exif=exif, comment=SECRET)
    pid, data = await ready(client, buf.getvalue())
    out = Image.open(io.BytesIO(data))
    assert (out.format, out.size) == ("WEBP", (384, 768))
    top, bottom = out.getpixel((190, 100)), out.getpixel((190, 700))
    assert top[0] > 200 > 100 > top[2] and bottom[2] > 200 > 100 > bottom[0]
    assert SECRET not in data and not out.getexif()
    assert pictures.id_of(data) == pid
    # Made ready already, it is taken as it is.
    assert pictures.checked(data) == data
    assert files() == []


@pytest.mark.parametrize(
    "raw",
    [
        png(mode="RGBA", color=(0, 0, 0, 0)),
        png(mode="P", color=1),
        png(mode="I;16", color=900),
        png(mode="CMYK", color=(0, 0, 0, 0), fmt="JPEG"),
        png(fmt="GIF", save_all=True, append_images=[Image.new("RGB", (40, 30))]),
        png(fmt="BMP"),
        png(fmt="WEBP"),
        png(fmt="AVIF"),
    ],
)
async def test_every_kind_of_image_becomes_one_plain_frame(client, raw):
    _, data = await ready(client, raw)
    out = Image.open(io.BytesIO(data))
    assert (out.mode, out.size, getattr(out, "n_frames", 1)) == ("RGB", (40, 30), 1)


async def test_transparent_is_shown_on_white(client):
    _, data = await ready(client, png(mode="RGBA", color=(0, 0, 0, 0)))
    assert min(Image.open(io.BytesIO(data)).getpixel((5, 5))) > 245


async def test_what_is_no_image_is_refused_in_plain_words(client, monkeypatch):
    at = "/llm/conversations/images/prepare"
    r = await client.post(at, content=b"<svg onload='x'/>")
    assert r.status_code == 422 and "can read" in r.json()["detail"]
    r = await client.post(at, content=png((900, 900))[:200])
    assert r.status_code == 422 and "damaged" in r.json()["detail"]
    monkeypatch.setattr(pictures, "MAX_PIXELS", 100)
    r = await client.post(at, content=png())
    assert r.status_code == 413 and "pixels" in r.json()["detail"]
    monkeypatch.setattr(pictures, "MAX_BYTES", 50)
    r = await client.post(at, content=png())
    assert r.status_code == 413 and "MB" in r.json()["detail"]


async def test_kept_while_a_turn_names_it(client):
    pid, data = await ready(client, png())
    at = f"{URL}/images/{pid}"
    # Not before a turn here names it: nothing could be left behind.
    assert (await client.put(at, content=data)).status_code == 404
    assert files() == []
    assert (await post(client, 0, {"turn:1": turn(pid)}))["missing"] == [pid]
    assert (await client.get(URL)).json()["missing"] == [pid]
    assert (await client.get(at)).status_code == 404
    assert (await client.put(at, content=data)).status_code == 200
    got = await client.get(at)
    assert got.content == data and got.headers["content-type"] == "image/webp"
    assert got.headers["cache-control"] == "no-store"
    head = await client.head(at)
    assert head.status_code == 200 and not head.content
    assert head.headers["content-length"] == str(len(data))
    assert "missing" not in (await client.get(URL)).json()
    # The answer asked for again: another turn, the same image.
    await post(client, 1, {"turn:1": None, "turn:2": turn(pid, 2)})
    assert files() == [f"{pid}.webp"]
    # Named only by the earlier turn a later one keeps.
    held = turn(order=3, reopens={"turn": turn(pid), "pending": {}})
    await post(client, 2, {"turn:2": None, "turn:3": held})
    assert files() == [f"{pid}.webp"]
    await post(client, 3, {"turn:3": turn(order=3)})
    assert files() == [] and (await client.get(at)).status_code == 404


async def test_gone_with_its_conversation_and_never_after(client):
    pid, data = await ready(client, png())
    other = "thread-key-0002"
    for key in (KEY, other):
        await post(client, 0, {"turn:1": turn(pid)}, key=key)
        at = f"/llm/conversations/{key}/images/{pid}"
        assert (await client.put(at, content=data)).status_code == 200
    await client.delete(URL)
    assert files() == [f"{pid}.webp"]
    assert (await client.put(f"{URL}/images/{pid}", content=data)).status_code == 404
    assert (await client.get(f"/llm/conversations/{other}/images/{pid}")).content
    # An upload and the delete at once: whichever is first, nothing stays.
    await asyncio.gather(
        client.delete(f"/llm/conversations/{other}"),
        client.put(f"/llm/conversations/{other}/images/{pid}", content=data),
    )
    assert files() == []


async def test_a_private_turns_image_is_never_kept(client):
    pid, data = await ready(client, png())
    at = f"{URL}/images/{pid}"
    place = {"private": True, "order": 1}
    got = await post(
        client,
        0,
        {
            "turn:1": place,
            "turn:2": {**place, "attachments": [{"picture": pid}]},
            "turn:3": turn(pid, 3, reopens={"turn": {"private": True}}),
        },
    )
    assert got["refused"] == ["turn:2", "turn:3"] and "missing" not in got
    assert (await client.put(at, content=data)).status_code == 404
    # One saved, then turned private: its image goes at once.
    await post(client, 1, {"turn:4": turn(pid, 4)})
    assert (await client.put(at, content=data)).status_code == 200
    await post(client, 2, {"turn:4": {"private": True, "order": 4}})
    assert files() == []


async def test_only_what_it_says_it_is_and_only_ready_ones(client):
    pid, data = await ready(client, png())
    await post(client, 0, {"turn:1": turn(pid)})
    at = f"{URL}/images/{pid}"
    _, wrong = await ready(client, png(color="red"))
    extra = b"EXIF" + len(SECRET).to_bytes(4, "little") + SECRET
    tagged = (
        b"RIFF" + (len(data) - 8 + len(extra)).to_bytes(4, "little") + data[8:] + extra
    )
    for bad in (wrong, png(), data + SECRET, tagged, data[:-20], b""):
        assert (await client.put(at, content=bad)).status_code == 422
    assert files() == []
    # A turn names an image: it never holds one, nor a path.
    for x in ({"picture": "../../x"}, {"picture": "data:image/png"}, {}, "x"):
        got = await post(client, 1, {"turn:9": turn(order=9, attachments=[x])})
        assert got["refused"] == ["turn:9"]
        if not got.get("behind"):
            break
    assert (await client.get(f"{URL}/images/..%2F..%2Fx")).status_code == 404


async def test_what_a_stop_left_behind_goes_at_the_next_start(client):
    pid, data = await ready(client, png())
    await post(client, 0, {"turn:1": turn(pid)})
    await client.put(f"{URL}/images/{pid}", content=data)
    root = settings.thumb_root_path / "_conversations"
    (root / KEY / f"{'a' * 32}.webp").write_bytes(data)
    (root / KEY / f"{'a' * 32}.webp.tmp.1.x").write_bytes(data)
    (root / "thread-key-0009").mkdir()
    (root / "thread-key-0009" / f"{pid}.webp").write_bytes(data)
    await pictures.sweep()
    assert files() == [f"{pid}.webp"]
    assert [p.name for p in root.iterdir()] == [KEY]


@pytest.fixture
def seen(monkeypatch):
    """What the model was sent, one entry a request, with each guard run."""
    cfg = llm.LlmConfig(
        provider="openai_compatible", base_url="http://127.0.0.1:1", model="m"
    )
    monkeypatch.setattr(llm, "config", lambda: cfg)
    monkeypatch.setattr(llm, "probe", AsyncMock(return_value=dict(PROBE)))
    monkeypatch.setattr(clash, "clashes", AsyncMock(return_value=[]))
    sent: list = []

    async def chat_json(_cfg, messages, **_):
        if guard := llm.before_send.get():
            await guard()
        sent.append(messages)
        return {"reply": "Nice light.", "changes": [], "title": "T", "prompt": "rain"}

    async def run_tools(_cfg, messages, **_):
        return messages, "", True

    monkeypatch.setattr(llm, "chat_json", chat_json)
    monkeypatch.setattr(llm, "run_tools", run_tools)
    return sent


PROBE = {"model": "m", "provider": "openai_compatible", "vision": True}


def body(route: str, data: bytes, **kw) -> dict:
    got = {"text": "Like this one", "chat": True, "capture": False, **kw}
    got["attachments"] = [{"picture": base64.b64encode(data).decode()}]
    if route == "edit":
        got |= {"current": "rain", "tags": ["rain"], "layers": ""}
    return got


def shown(messages) -> list[bytes]:
    return [
        base64.b64decode(p["base64"])
        for m in messages
        if isinstance(m["content"], list)
        for p in m["content"]
        if p["type"] == "image"
    ]


@pytest.mark.parametrize("route", ["write", "edit"])
@pytest.mark.parametrize("private", [False, True])
async def test_the_model_sees_it_and_the_server_keeps_nothing(
    client, seen, route, private
):
    _, data = await ready(client, png())
    r = await client.post(f"/llm/{route}", json=body(route, data, private=private))
    assert r.status_code == 200, r.text
    assert shown(seen[0]) == [data]
    assert pictures.NOTE in str(seen[0]) and edit_prompts.COMPARE not in str(seen[0])
    assert files() == []


@pytest.mark.parametrize("route", ["write", "edit"])
async def test_one_the_model_cant_have_is_said_never_left_out(
    client, seen, route, monkeypatch
):
    _, data = await ready(client, png())
    monkeypatch.setattr(llm, "probe", AsyncMock(return_value={**PROBE, "vision": 0}))
    r = await client.post(f"/llm/{route}", json=body(route, data))
    assert r.status_code == 502 and "cannot see images" in r.json()["detail"]
    monkeypatch.setattr(llm, "probe", AsyncMock(return_value=dict(PROBE)))
    await memory.put_settings({"pixels_local": False})
    r = await client.post(f"/llm/{route}", json=body(route, data))
    assert r.status_code == 502 and "provider is off" in r.json()["detail"]
    r = await client.post(f"/llm/{route}", json=body(route, png(), stream=True))
    assert r.status_code == 422 and "Add it again" in r.json()["detail"]
    assert seen == []


GONE = "The attached image is no longer here. Remove it, or add it again."


def library_body(route: str, image: str, attachment=False, **kw) -> dict:
    """``attachment``: added by hand; else the output being viewed."""
    got = body(route, b"", **kw)
    del got["attachments"]
    own = (
        {"attachments": [{"library": image}]} if attachment else {"reference_id": image}
    )
    return got | own


@pytest.mark.parametrize("route", ["write", "edit"])
async def test_several_go_in_order_or_none_does(client, seed, seen, route):
    _, first = await ready(client, png())
    key = storage_fs.put_thumb("L1", "L1:a.png", png(fmt="WEBP"))
    seed("L1:a.png", thumb_key=key)
    _, last = await ready(client, png(color="red"))
    got = body(route, first)
    got["attachments"] += [
        {"library": "L1:a.png"}, {"picture": base64.b64encode(last).decode()}
    ]  # fmt: skip
    r = await client.post(f"/llm/{route}", json=got)
    assert r.status_code == 200, r.text
    assert shown(seen[0]) == [first, png(fmt="WEBP"), last]
    said = str(seen[0])
    assert pictures.NOTE_MANY.format(n=3) in said
    assert said.index("Attached image 1:") < said.index("Attached image 3:")
    seen.clear()
    got["attachments"][1] = {"library": "L1:gone.png"}
    r = await client.post(f"/llm/{route}", json=got)
    assert r.status_code == 422 and "no longer here" in r.json()["detail"]
    got["attachments"] = [got["attachments"][0]] * (pictures.MAX_ATTACHED + 1)
    assert (await client.post(f"/llm/{route}", json=got)).status_code == 422
    assert seen == []


@pytest.mark.parametrize("route", ["write", "edit"])
@pytest.mark.parametrize("stream", [False, True])
async def test_a_library_image_added_by_hand_goes_or_is_said(
    client, seed, seen, route, stream
):
    def row(image: str, **kw) -> None:
        key = storage_fs.put_thumb("L1", image, png(fmt="WEBP"))
        seed(image, thumb_key=key, **kw)

    row("L1:here.png", rating="general", rating_manual=True)
    row("L1:hidden.png", rating="explicit", rating_manual=True)
    row("L1:rejected.png", quarantined=True)
    seed("L1:new.png")

    async def said(image: str, **kw) -> str | None:
        r = await client.post(
            f"/llm/{route}", json=library_body(route, image, stream=stream, **kw)
        )
        got = r.json() if not stream else json.loads(r.text.splitlines()[-1])
        if "result" in got or "variants" in got:
            return None
        assert (got["status"] if stream else r.status_code) == 422
        return got["error" if stream else "detail"]

    assert await said("L1:here.png", attachment=True) is None
    assert len(shown(seen[0])) == 1
    seen.clear()
    assert (await said("L1:new.png", attachment=True)).endswith("in a moment.")
    await client.post("/sensitivity", json={"max_level": "general"})
    for image in ("L1:hidden.png", "L1:rejected.png", "L1:deleted.png"):
        assert await said(image, attachment=True) == GONE
    await memory.put_settings({"pixels_local": False})
    assert "provider is off" in await said("L1:here.png", attachment=True)
    assert seen == []
    # One the app attaches by itself is left out, as ever.
    assert await said("L1:hidden.png") is None
    assert seen and not any(shown(m) for m in seen)
