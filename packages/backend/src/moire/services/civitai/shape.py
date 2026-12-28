"""What CivitAI answers, as the browser shows it. Pure: ``mask`` is the
levels that may show (:func:`mask_for`), always from the app's own
sensitivity filter."""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable
from datetime import datetime, timezone
from html.parser import HTMLParser
from typing import Any

from ..metadata import base_models
from .client import SITE

#: The kinds of model Moiré uses, and CivitAI's types for each.
TYPES: dict[str, tuple[str, ...]] = {
    "checkpoint": ("Checkpoint",),
    "lora": ("LORA", "LoCon", "DoRA"),
    "embedding": ("TextualInversion",),
}
_KIND = {t.lower(): kind for kind, types in TYPES.items() for t in types}

#: CivitAI's names for the base models known here (``base_models.KNOWN``).
BASES: dict[str, tuple[str, ...]] = {
    "SDXL": ("SDXL 1.0", "SDXL 0.9", "SDXL Lightning", "SDXL Hyper", "SDXL Turbo"),
    "Illustrious": ("Illustrious",),
    "NoobAI": ("NoobAI",),
    "Pony": ("Pony",),
    "Anima": ("Anima",),
    "SD 1.5": ("SD 1.5", "SD 1.4", "SD 1.5 LCM", "SD 1.5 Hyper"),
    "SD 2": ("SD 2.0", "SD 2.1", "SD 2.0 768", "SD 2.1 768"),
    "SD 3.5": ("SD 3.5", "SD 3.5 Large", "SD 3.5 Medium", "SD 3.5 Large Turbo"),
    "Flux.1": ("Flux.1 D", "Flux.1 S", "Flux.1 Krea", "Flux.1 Kontext"),
    "Flux.2": (
        "Flux.2 D",
        "Flux.2 Klein 9B",
        "Flux.2 Klein 9B-base",
        "Flux.2 Klein 4B",
        "Flux.2 Klein 4B-base",
    ),
    "Chroma": ("Chroma",),
    "Lumina": ("Lumina",),
    "Qwen-Image": ("Qwen", "Qwen 2"),
    "Z-Image": ("ZImageTurbo", "ZImageBase"),
    "HiDream": ("HiDream",),
}
_BASE = {name.lower(): base for base, names in BASES.items() for name in names}

#: CivitAI's browsing levels as bits, for each of ours (0 general .. 3).
_LEVEL_BITS = (1, 2, 4, 8 | 16)


def mask_for(max_level: int | None) -> int:
    """The browsing levels the sensitivity filter lets through; all while it
    is off."""
    top = 3 if max_level is None else max_level
    return sum(_LEVEL_BITS[: top + 1])


def base_of(name: str | None) -> str | None:
    """CivitAI's base model by our name; its own where we have none."""
    return (_BASE.get(name.lower()) or base_models.clean_name(name)) if name else None


def kind_of(civitai_type: str | None) -> str | None:
    return _KIND.get((civitai_type or "").lower())


def sized(url: str, width: int) -> str:
    """An image's address at about this width. Its original can be 10 MB."""
    if "/original=true/" in url or re.search(r"/width=\d+[^/]*/", url):
        return re.sub(r"/(?:original=true|width=\d+[^/]*)/", f"/width={width}/", url)
    head, _, tail = url.rpartition("/")
    return f"{head}/width={width}/{tail}" if "image.civitai.com" in url else url


def _shows(level: Any, mask: int) -> bool:
    # One it doesn't rate isn't known to be within the maximum.
    return isinstance(level, int) and level > 0 and not level & ~mask


def _image_id(url: str) -> int | None:
    """The image an address is of, which a version's own images don't say."""
    m = re.search(r"/(\d+)\.\w+$", url)
    return int(m[1]) if m else None


def pictures(images: Iterable[dict[str, Any]] | None, mask: int) -> list[dict]:
    """The still images that may show, of a version's own."""
    return [
        {
            "id": _image_id(i["url"]),
            "url": sized(i["url"], 1200),
            "thumb": sized(i["url"], 450),
            "width": i.get("width"),
            "height": i.get("height"),
            "blurhash": i.get("hash"),
        }
        for i in images or []
        if i.get("url")
        and i.get("type", "image") == "image"
        and _shows(i.get("nsfwLevel"), mask)
    ]


def stats(s: dict[str, Any] | None) -> dict[str, int]:
    s = s or {}
    return {
        "downloads": s.get("downloadCount") or 0,
        "likes": s.get("thumbsUpCount") or 0,
        "comments": s.get("commentCount") or 0,
    }


def _creator(m: dict[str, Any]) -> dict[str, Any] | None:
    c = m.get("creator") or {}
    if not c.get("username"):
        return None
    image = c.get("image")
    return {"name": c["username"], "image": sized(image, 96) if image else None}


def main_file(v: dict[str, Any]) -> dict[str, Any] | None:
    files = [f for f in v.get("files") or [] if f.get("type") != "Training Data"]
    return next((f for f in files if f.get("primary")), files[0] if files else None)


def save_name(v: dict[str, Any]) -> str | None:
    """The file CivitAI's node pack will save a version as."""
    name = (main_file(v) or {}).get("name")
    return f"civitai_{v['id']}_{name}" if name else None


def _size(v: dict[str, Any]) -> int | None:
    kb = (main_file(v) or {}).get("sizeKB")
    return round(kb * 1024) if kb else None


def tile(
    m: dict[str, Any], mask: int, bases: Iterable[str], have: dict[int, str]
) -> dict[str, Any] | None:
    """A model in the list, by its newest version for ``bases`` (CivitAI's
    names; any when empty). ``have``: the installed versions."""
    versions = m.get("modelVersions") or []
    wanted = {b.lower() for b in bases}
    fitting = [
        v
        for v in versions
        if not wanted or (v.get("baseModel") or "").lower() in wanted
    ]
    kind = kind_of(m.get("type"))
    if not fitting or not kind:
        return None
    own = [p for v in [*fitting, *versions] for p in pictures(v.get("images"), mask)]
    upright = [p for p in own if (p["height"] or 0) > (p["width"] or 0)]
    return {
        "id": m["id"],
        "kind": kind,
        "name": m.get("name") or "",
        "creator": _creator(m),
        "stats": stats(m.get("stats")),
        "cover": next(iter(upright or own), None),
        "size": _size(fitting[0]),
        "early": bool(
            early_until(fitting[0])
            or (fitting[0].get("paidAccess") or {}).get("permanent")
        ),
        "have": next((v["name"] for v in versions if v["id"] in have), None),
    }


def early_until(v: dict[str, Any]) -> str | None:
    """Until when only who paid for a version can download it."""
    end = (v.get("paidAccess") or {}).get("endsAt")
    try:
        past = not end or datetime.fromisoformat(end) <= datetime.now(timezone.utc)
    except (TypeError, ValueError):
        return None
    return None if past else end


def words(v: dict[str, Any]) -> list[str]:
    """A version's trigger words, as its maker lists them."""
    return [w for w in v.get("trainedWords") or [] if isinstance(w, str)]


def version(v: dict[str, Any], mask: int, have: dict[int, str]) -> dict[str, Any]:
    return {
        "id": v["id"],
        "name": v.get("name") or "",
        "base": base_of(v.get("baseModel")),
        "published": v.get("publishedAt") or v.get("createdAt"),
        "stats": stats(v.get("stats")),
        "size": _size(v),
        "early_until": early_until(v),
        "words": words(v),
        "description": tree(v.get("description")),
        "images": pictures(v.get("images"), mask),
        #: The installed file it is, as ComfyUI names it.
        "file": have.get(v["id"]),
        #: What it will be called once downloaded.
        "save_as": save_name(v),
    }


def model(m: dict[str, Any], mask: int, have: dict[int, str]) -> dict[str, Any]:
    return {
        "id": m["id"],
        "kind": kind_of(m.get("type")),
        "name": m.get("name") or "",
        "creator": _creator(m),
        "stats": stats(m.get("stats")),
        "description": tree(m.get("description")),
        "versions": [version(v, mask, have) for v in m.get("modelVersions") or []],
        "url": f"{SITE}/models/{m['id']}",
    }


def image(
    i: dict[str, Any], mask: int, hidden: Callable[[str | None], list[list[int]]]
) -> dict[str, Any] | None:
    """One of the images people made, with what it says it was made with.
    ``hidden``: the words of a prompt the filter keeps out."""
    if i.get("type", "image") != "image" or not _shows(i.get("browsingLevel"), mask):
        return None
    meta = i.get("meta") or {}
    if isinstance(meta.get("meta"), dict):
        meta = meta["meta"]
    text = {
        "prompt": _text(meta.get("prompt")),
        "negative": _text(meta.get("negativePrompt")),
    }
    s = i.get("stats") or {}
    return {
        "id": i["id"],
        "url": sized(i["url"], 1600),
        "thumb": sized(i["url"], 450),
        "width": i.get("width"),
        "height": i.get("height"),
        "by": i.get("username"),
        "likes": s.get("likeCount") or 0,
        "hearts": s.get("heartCount") or 0,
        **text,
        "hidden_spans": {k: hidden(v) for k, v in text.items()},
        "settings": {
            "sampler": _text(meta.get("sampler")),
            "steps": _number(meta.get("steps")),
            "cfg": _number(meta.get("cfgScale")),
            "seed": _number(meta.get("seed")),
            "size": _stated_size(meta.get("Size")),
        },
        "resources": resources(meta),
        "page": f"{SITE}/images/{i['id']}",
    }


def _text(v: Any) -> str | None:
    return (v.strip() or None) if isinstance(v, str) else None


def _stated_size(v: Any) -> tuple[int, int] | None:
    m = (
        re.fullmatch(r"\s*(\d{2,5})\s*x\s*(\d{2,5})\s*", v)
        if isinstance(v, str)
        else None
    )
    return (int(m[1]), int(m[2])) if m else None


def _number(v: Any) -> int | float | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, str):
        try:
            v = float(v)
        except ValueError:
            return None
        v = int(v) if v.is_integer() else v
    return v if isinstance(v, (int, float)) else None


def resources(meta: dict[str, Any]) -> list[dict[str, Any]]:
    """The models an image's metadata names, by CivitAI version where it says
    which, else by the name its maker's program gave."""
    out: list[dict[str, Any]] = []
    for r in meta.get("civitaiResources") or []:
        if isinstance(r, dict) and isinstance(r.get("modelVersionId"), int):
            kind = kind_of(r.get("type"))
            weight = _number(r.get("weight"))
            out.append(
                {
                    "kind": kind,
                    "version_id": r["modelVersionId"],
                    "name": _text(r.get("modelName")),
                    "weight": None if kind == "checkpoint" else weight,
                }
            )
    if out:
        return out
    for r in meta.get("resources") or []:
        if not isinstance(r, dict) or not (name := _text(r.get("name"))):
            continue
        kind = "checkpoint" if r.get("type") == "model" else kind_of(r.get("type"))
        if kind:
            weight = None if kind == "checkpoint" else _number(r.get("weight"))
            out.append(
                {"kind": kind, "version_id": None, "name": name, "weight": weight}
            )
    if not any(r["kind"] == "checkpoint" for r in out) and (
        name := _text(meta.get("Model"))
    ):
        out.insert(
            0, {"kind": "checkpoint", "version_id": None, "name": name, "weight": None}
        )
    return out


# -- Descriptions -------------------------------------------------------------

#: What a description keeps of its HTML; anything else leaves its text only.
_KEPT = {"p", "ul", "ol", "li", "strong", "em", "code", "pre", "a", "br", "h"}
_AS = {"b": "strong", "i": "em", **{f"h{n}": "h" for n in range(1, 7)}}
_GONE = {"script", "style", "iframe", "svg", "template"}
_MAX_DEPTH = 24


class _Tree(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root: dict[str, Any] = {"tag": "root", "children": []}
        self.open = [self.root]
        self.gone = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _GONE:
            self.gone += 1
            return
        tag = _AS.get(tag, tag)
        if self.gone or tag not in _KEPT or len(self.open) > _MAX_DEPTH:
            return
        node: dict[str, Any] = {"tag": tag, "children": []}
        if tag == "a":
            href = (dict(attrs).get("href") or "").strip()
            if href.startswith("/"):
                href = SITE + href
            # Only an ordinary web address is a link.
            if not re.match(r"https?://", href, re.IGNORECASE):
                return
            node["href"] = href
        self.open[-1]["children"].append(node)
        if tag != "br":
            self.open.append(node)

    def handle_endtag(self, tag: str) -> None:
        if tag in _GONE:
            self.gone = max(0, self.gone - 1)
            return
        tag = _AS.get(tag, tag)
        for i in range(len(self.open) - 1, 0, -1):
            if self.open[i]["tag"] == tag:
                del self.open[i:]
                return

    def handle_data(self, data: str) -> None:
        if not self.gone and data:
            self.open[-1]["children"].append(data.replace("\xa0", " "))


def _tidy(children: list[Any]) -> list[Any]:
    """Without the empty paragraphs its editor leaves for spacing."""
    out = []
    for c in children:
        if isinstance(c, str):
            out.append(c)
            continue
        c["children"] = _tidy(c["children"])
        if c["tag"] == "br" or any(
            not isinstance(x, str)
            and x["tag"] != "br"
            or isinstance(x, str)
            and x.strip()
            for x in c["children"]
        ):
            out.append(c)
    return out


def tree(html: str | None) -> list[Any]:
    """A description as text and ``{tag, children, href?}`` nodes, which the
    browser builds itself: no HTML of anyone's is ever put on the page."""
    if not html:
        return []
    p = _Tree()
    p.feed(html)
    p.close()
    return [c for c in _tidy(p.root["children"]) if not isinstance(c, str) or c.strip()]
