"""A stand-in for CivitAI's API (`CIVITAI_URL`), served by the fake ComfyUI:
a few made-up models, their versions and images. ``GET /civitai/fake/asked``
says what it was asked."""

import io

from fastapi import APIRouter, Request, Response
from PIL import Image

router = APIRouter()
asked: list[str] = []


def picture(base: str, n: int, level: int = 1) -> dict:
    return {
        "url": f"{base}/picture/{n}/original=true/{n}.png",
        "nsfwLevel": level,
        "width": 800,
        "height": 1200,
        "type": "image",
    }


WORDS = {108: ["harbour_light", "soft glow"], 401: ["ink_wash, wet paper"]}
TAGS = {1: ["harbour view", "anime"], 3: ["boats at sea"], 4: ["style", "ink drawing"]}


def version(base: str, vid: int, name: str, family: str, level: int = 1) -> dict:
    return {
        "id": vid,
        "name": name,
        "baseModel": family,
        "publishedAt": "2026-04-23T13:02:02Z",
        "trainedWords": WORDS.get(vid, []),
        "description": None,
        "stats": {"downloadCount": vid * 10, "thumbsUpCount": vid},
        "files": [{"primary": True, "sizeKB": 50 * 1024, "name": f"{vid}.safetensors"}],
        "images": [picture(base, vid, level), picture(base, vid + 500, level)],
    }


def model(base: str, mid: int, name: str, kind: str, versions: list, about="") -> dict:
    return {
        "id": mid,
        "name": name,
        "type": kind,
        "description": about,
        "tags": TAGS.get(mid, []),
        "creator": {"username": "lamp_maker", "image": None},
        "stats": {
            "downloadCount": 1676273,
            "thumbsUpCount": 87647,
            "commentCount": 2157,
        },
        "modelVersions": versions,
    }


ABOUT = (
    "<h2>How to use</h2><p>Steps <strong>20</strong>, see "
    '<a href="https://example.com/a/very/long/address/that/goes/on/and/on">'
    "https://example.com/a/very/long/address/that/goes/on/and/on</a></p>"
    '<img src="x" onerror="document.title=1">' + "<p>More about the harbour.</p>" * 30
)


def unnumbered(base: str, v: dict) -> dict:
    """With a picture whose address doesn't say which image it is."""
    cover = picture(base, 7)
    cover["url"] = cover["url"].replace("7.png", "cover.png")
    return {**v, "images": [*v["images"], cover]}


def models(base: str) -> list[dict]:
    v = [
        version(base, 100 + n, f"v{n}.0", "Illustrious") for n in (8, 7, 6, 5, 4, 3, 2)
    ]
    return [
        model(base, 1, "Harbour Light", "Checkpoint", v, ABOUT),
        model(
            base,
            2,
            "Night Tram",
            "Checkpoint",
            [version(base, 201, "v1", "Illustrious", 16)],
        ),
        model(
            base,
            3,
            "Paper Boats",
            "Checkpoint",
            [unnumbered(base, version(base, 301, "v1", "Anima"))],
        ),
        model(base, 4, "Ink Wash", "LORA", [version(base, 401, "v1", "Anima")]),
        # What an installed file goes by: illustriousXL_v01.
        model(
            base,
            5,
            "Illustrious XL",
            "Checkpoint",
            [version(base, 501, "v0.1", "SDXL 1.0")],
        ),
    ]


def here(req: Request) -> str:
    return str(req.base_url).rstrip("/") + "/civitai"


@router.get("/fake/asked")
def what_was_asked():
    return asked


@router.get("/picture/{n}/{size}/{name}")
def a_picture(n: int, size: str, name: str):
    out = io.BytesIO()
    Image.new("RGB", (80, 120), (n * 53 % 200, 90, n * 29 % 200)).save(out, "PNG")
    return Response(out.getvalue(), media_type="image/png")


@router.get("/api/v1/models")
def get_models(req: Request):
    asked.append(str(req.url.query))
    q = req.query_params
    kinds, bases = q.getlist("types"), q.getlist("baseModels")
    found = [
        m
        for m in models(here(req))
        if (not kinds or m["type"] in kinds)
        and (not bases or any(v["baseModel"] in bases for v in m["modelVersions"]))
        and q.get("query", "").lower() in m["name"].lower()
        and (not q.get("tag") or q["tag"] in m["tags"])
        and q.get("username", "lamp_maker") == "lamp_maker"
        and q.get("checkpointType") != "Merge"
    ]
    return {"items": found, "metadata": {}}


@router.get("/api/v1/models/{mid}")
def get_model(mid: int, req: Request):
    asked.append(f"model {mid}")
    found = next((m for m in models(here(req)) if m["id"] == mid), None)
    return found or Response(status_code=404)


@router.get("/api/v1/model-versions/{vid}")
def get_version(vid: int, req: Request):
    asked.append(f"version {vid}")
    for m in models(here(req)):
        for v in m["modelVersions"]:
            if v["id"] == vid:
                about = {"name": m["name"], "type": m["type"]}
                return {**v, "modelId": m["id"], "model": about}
    return Response(status_code=404)


@router.get("/api/v1/images")
def get_images(req: Request):
    asked.append(str(req.url.query))
    level = int(req.query_params.get("browsingLevel", 1))
    first = not req.query_params.get("cursor")
    base = here(req)
    if req.query_params.get("username") == "lamp_maker":
        # A version's own images, with what they were made with.
        vid = int(req.query_params["modelVersionId"])
        own = [
            {
                **picture(base, n),
                "id": n,
                "browsingLevel": 1,
                "username": "lamp_maker",
                "stats": {},
                "meta": {"prompt": f"the maker's own, {n}"},
            }
            for n in (vid, vid + 500)
        ]
        return {"items": own, "metadata": {}}
    items = [
        {
            **picture(base, n),
            "id": n,
            "browsingLevel": 1 if n % 10 else 16,
            "username": f"painter_{n}",
            "stats": {"likeCount": 6951 - n, "heartCount": 486},
            "meta": {
                # One names a character (civitai.spec.ts makes them).
                "prompt": f"{'e2e keeper' if n == 3 else 'scenery'}, lighthouse, take {n}",
                "negativePrompt": "lowres",
                "sampler": "Euler a",
                "steps": 19,
                "cfgScale": 4,
                "seed": n,
                "civitaiResources": [
                    {"type": "checkpoint", "modelVersionId": 108},
                    {"type": "lora", "modelVersionId": 401, "weight": 0.8},
                ],
            },
        }
        for n in (range(1, 21) if first else range(21, 25))
    ]
    shown = [i for i in items if i["browsingLevel"] & level]
    return {"items": shown, "metadata": {"nextCursor": "more"} if first else {}}


@router.get("/api/download/models/{vid}")
def download(vid: int, request: Request):
    """Where the file is, for whoever has a key."""
    if request.headers.get("authorization") != "Bearer lamp-key":
        return Response(status_code=401)
    to = f"https://files.example.com/{vid}?signed=1"
    return Response(status_code=307, headers={"Location": to})
