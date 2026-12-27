"""An image on CivitAI as Generate starts from it: its prompt, the settings
ComfyUI takes, and its models as files here. One that isn't installed goes by
the name CivitAI's node pack will save it under, so the draft holds once it is
downloaded.
"""

from __future__ import annotations

import re
from typing import Any

from ..generate import comfy_models, remix
from ..generate.sampler_names import comfy_sampler
from ..metadata.model_names import model_stem
from . import catalogue, links

#: The most pixels a first pass is asked for; an image larger than this was
#: upscaled after, and its own size is not it.
_MAX_PIXELS = 1_600_000
_AREA = 1024 * 1024


def base_size(
    stated: tuple[int, int] | None, width: int | None, height: int | None
) -> tuple[int, int] | None:
    """The size to generate at: what its settings say, else the image's own,
    brought down to a first pass's when it was upscaled. Pure."""
    if stated and stated[0] * stated[1] <= _MAX_PIXELS:
        return stated
    w, h = stated or (width or 0, height or 0)
    if w <= 0 or h <= 0:
        return None
    by = min(1.0, (_AREA / (w * h)) ** 0.5) if w * h > _MAX_PIXELS else 1.0
    step = 64 if by < 1 else 8
    return max(step, round(w * by / step) * step), max(
        step, round(h * by / step) * step
    )


def with_embedding(text: str, words: list[str], file: str) -> str:
    """``text`` with an embedding's own word written as ComfyUI loads it.
    Pure."""
    stem = model_stem(file)
    if f"embedding:{stem}" in text:
        return text
    for word in sorted({w for w in words if w}, key=len, reverse=True):
        # Not inside another word, nor one written that way already.
        found = re.compile(
            rf"(?:embedding:)?(?<![\w-]){re.escape(word)}(?![\w-])", re.IGNORECASE
        )
        if found.search(text):
            return found.sub(lambda _: f"embedding:{stem}", text)
    return text


async def recipe(image: dict[str, Any]) -> dict[str, Any]:
    """``image``: as the catalogue lists it (``shape.image``), with the
    version it was listed under as ``version``. Models it names that neither
    ComfyUI nor CivitAI has are in ``lost``, by name."""
    resources = image["resources"]
    listed = image.get("version")
    ids = [r["version_id"] for r in resources if r.get("version_id")]
    if listed and listed not in ids:
        ids.append(listed)
    known = await catalogue.versions(ids[: catalogue.MAX_VERSIONS])
    have = await comfy_models.installed()
    have.update(await comfy_models.sampling())

    checkpoint: str | None = None
    loras: list[dict[str, Any]] = []
    embeddings: list[tuple[list[str], str]] = []
    lost: list[str] = []
    wanted: list[int] = []

    def take(kind: str | None, file: str, words: list[str], weight: Any) -> None:
        nonlocal checkpoint
        if kind == "checkpoint":
            checkpoint = checkpoint or file
        elif kind == "embedding":
            embeddings.append((words, file))
        elif kind == "lora" and all(x["name"] != file for x in loras):
            strength = 1.0 if weight is None else max(-2.0, min(2.0, float(weight)))
            loras.append({"name": file, "strength": strength})

    def of_version(vid: int, kind: str | None, weight: Any) -> bool:
        v = known.get(str(vid))
        file = v and (v["file"] or v["save_as"])
        if not v or not file:
            return False
        if not v["file"]:
            wanted.append(vid)
        words = [*v["words"], model_stem(v["original"] or "")]
        take(v["kind"] or kind, file, words, weight)
        return True

    page = known.get(str(listed)) if listed else None
    seen_page = listed in [r.get("version_id") for r in resources]
    for r in resources:
        kind, vid, name = r.get("kind"), r.get("version_id"), r.get("name")
        if vid:
            if not of_version(vid, kind, r.get("weight")) and kind:
                lost.append(name or f"{kind} {vid}")
            continue
        stem = model_stem(name or "").lower()
        # By name only: the version its page is of, else an installed file.
        if (
            page
            and kind == page["kind"]
            and stem == model_stem(page["original"] or "").lower()
        ):
            seen_page = True
            of_version(listed, kind, r.get("weight"))
        elif file := next(
            (f for f in have.get(kind, []) if model_stem(f).lower() == stem), None
        ):
            take(kind, file, [name], r.get("weight"))
        elif name:
            lost.append(name)
    # It was listed as made with this one, whatever its settings leave out.
    if page and not seen_page and (page["kind"] != "checkpoint" or not checkpoint):
        if of_version(listed, None, None) and page["kind"] == "checkpoint":
            lost = [n for n in lost if n != _named(resources, "checkpoint")]

    text = {k: remix.strip_networks(image.get(k) or "") for k in ("prompt", "negative")}
    for words, file in embeddings:
        text = {k: with_embedding(v, words, file) for k, v in text.items()}
    cast, text["prompt"] = await remix.split_characters(text["prompt"])

    s = image["settings"]
    steps = s.get("steps")
    sampling: dict[str, Any] = {
        "steps": int(steps) if steps else None,
        "cfg": s.get("cfg"),
    }
    if s.get("sampler"):
        sampling["sampler"], scheduler = comfy_sampler(s["sampler"])
        if scheduler:
            sampling["scheduler"] = scheduler
    size = base_size(s.get("size"), image.get("width"), image.get("height"))
    # Their names and base models, for Generate to know them by.
    await links.expect(wanted)
    return {
        **text,
        "characters": cast,
        "width": size[0] if size else None,
        "height": size[1] if size else None,
        "sampling": remix.checked_sampling(sampling, have),
        "checkpoint": checkpoint,
        "loras": loras,
        "lost": lost,
    }


def _named(resources: list[dict[str, Any]], kind: str) -> str | None:
    return next((r.get("name") for r in resources if r.get("kind") == kind), None)
