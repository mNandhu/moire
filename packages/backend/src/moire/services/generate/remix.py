"""Remix: what the Generate composer starts from when an image is remixed.

A light read for the viewer's Workflow line and Remix menu (the image's
workflow, so the page can tell whether it is set up), and a full one when
Remix is clicked: the prompt (the AI tags when the file had none) split into
the characters it names and the rest,
and the run settings checked against what the connected ComfyUI has. An image
Moiré queued itself also returns the batch and request it came from, which
replay it exactly.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

import sqlalchemy as sa

from ...database import schema as t
from ...database.db import async_conn
from . import (
    batches as generation_batches,
    comfy_models,
    generator_setup,
    model_profiles,
    recipes,
)
from ..metadata import gen_raw
from ..characters import pages as characters
from ..tags import categories as tag_categories
from ..tags.kinds import is_manual, is_prompt
from ..metadata.prompt_parse import without_terms
from ..tags.image_tags import find_image
from .sampler_names import comfy_sampler
from .limits import CFG_RANGE, CLIP_SKIP_RANGE, MAX_CHARACTERS, STEPS_RANGE
from . import clip_skip
from .generator_discovery import base_settings
from .generator_graph import slot_value
from ..metadata import base_models
from ..metadata.model_names import ckpt_key, model_stem
from ..metadata.prompt_parse import parse_prompt
from ..tags.names import canonical_name, display_tag
from .compose import compose_parts


# A1111 extra networks written into the prompt (`<lora:name:0.7>`): ComfyUI
# would read them as words.
_NETWORK = re.compile(r"<(?:lora|lyco|hypernet):[^>]*>", re.IGNORECASE)
_WXH = re.compile(r"(\d+)\s*x\s*(\d+)")
_A1111_SIZE = re.compile(r"\bSize:\s*(\d+)\s*x\s*(\d+)", re.IGNORECASE)


def strip_networks(text: str) -> str:
    """``text`` without A1111 extra-network tags (each with the separator
    after it); the rest of the prompt stays as written. Pure."""
    if not _NETWORK.search(text):
        return text
    out: list[str] = []
    pos = 0
    for m in _NETWORK.finditer(text):
        out.append(text[pos : m.start()])
        pos = m.end() + re.match(r"[ \t]*,?[ \t]*", text[m.end() :]).end()
    out.append(text[pos:])
    return re.sub(r"^[\s,]+|[\s,]+$", "", "".join(out))


def prompt_characters(text: str, key_of: Mapping[str, str]) -> list[tuple[str, str]]:
    """The characters the prompt names, first seen first: each one's page key
    (``key_of``: name -> page key) and the name as the prompt spells it
    (canonical). A spelling with a series the library doesn't use
    (``raiden_shogun_(genshin_impact)`` for ``raiden_shogun``) is still that
    character. Pure."""
    out: list[tuple[str, str]] = []
    keys: set[str] = set()
    for p in parse_prompt(text, "comfyui"):
        if p.kind != "tag":
            continue
        c = canonical_name(p.text)
        key = key_of.get(c)
        if key is None and (parts := tag_categories.character_parts(c)):
            key = key_of.get(parts[0])
        if key is not None and key not in keys:
            keys.add(key)
            out.append((key, c))
    return out


def ai_prompt(tags: list[str]) -> str:
    """A prompt made of the image's AI tags, in their order, for an image
    whose own prompt wasn't found. Pure."""
    ai = [display_tag(tag) for tag in tags if not is_manual(tag) and not is_prompt(tag)]
    return compose_parts([ai])


def a1111_size(parameters: object) -> tuple[int, int] | None:
    """The base size an A1111 image was made at (before hires). Pure."""
    m = _A1111_SIZE.search(parameters) if isinstance(parameters, str) else None
    return (int(m.group(1)), int(m.group(2))) if m else None


def graph_settings(graph: dict[str, Any]) -> dict[str, Any]:
    """The latent size and sampling the base sampler ran with, from the
    graph's literal inputs (an upscaled output's own size is not it). Pure."""
    base = base_settings(graph)
    # The latent's literal size, or a ratio node's choice ("2:3 [832x1216
    # portrait]").
    m = _WXH.search(base["size"] or "")
    skip = slot_value(graph, clip_skip.find(graph).get("clip_skip"))
    return {
        "size": (int(m.group(1)), int(m.group(2))) if m else None,
        "sampling": base["sampling"]
        if skip is None
        else {**base["sampling"], "clip_skip": skip},
    }


def checked_sampling(
    sampling: dict[str, Any], have: dict[str, list[str]]
) -> dict[str, Any]:
    """Sampling values the connected ComfyUI accepts: A1111's names ("DPM++
    2M Karras") by its own, a sampler or scheduler it doesn't list left out;
    before the first connection (no lists) nothing is judged. Pure."""
    out: dict[str, Any] = {}
    name = sampling.get("sampler")
    if isinstance(name, str) and have.get("sampler") and name not in have["sampler"]:
        sampler, scheduler = comfy_sampler(name)
        named = (
            {"scheduler": scheduler} if scheduler in have.get("scheduler", ()) else {}
        )
        sampling = {**sampling, "sampler": sampler, **named}
    for key in ("sampler", "scheduler"):
        v = sampling.get(key)
        if isinstance(v, str) and (not have.get(key) or v in have[key]):
            out[key] = v
    steps = sampling.get("steps")
    if isinstance(steps, int) and STEPS_RANGE[0] <= steps <= STEPS_RANGE[1]:
        out["steps"] = steps
    cfg = sampling.get("cfg")
    if isinstance(cfg, (int, float)) and CFG_RANGE[0] <= cfg <= CFG_RANGE[1]:
        out["cfg"] = float(cfg)
    skip = sampling.get("clip_skip")
    if isinstance(skip, int) and CLIP_SKIP_RANGE[0] <= skip <= CLIP_SKIP_RANGE[1]:
        out["clip_skip"] = skip
    return out


def matched_loras(
    used: list[dict[str, Any]], table: dict[str, str | None]
) -> list[dict[str, Any]]:
    """The image's LoRAs as installed files (by stem); one ComfyUI lacks keeps
    its own name, for the Style layer to flag. Pure."""
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for lo in used:
        name = lo.get("name")
        if not isinstance(name, str) or not name:
            continue
        stem = model_stem(name)
        if stem in seen:
            continue
        seen.add(stem)
        strength = lo.get("strength")
        out.append(
            {
                "name": table.get(stem) or name,
                "strength": float(strength)
                if isinstance(strength, (int, float))
                else 1.0,
                "installed": table.get(stem) is not None,
            }
        )
    return out


async def _lora_table(stems: list[str], installed: list[str]) -> dict[str, str | None]:
    """Stem -> the installed file Moiré sends, for these stems only."""
    if not stems:
        return {}
    async with async_conn() as conn:
        rows = (
            await conn.execute(
                sa.select(t.lora_choices.c.stem, t.lora_choices.c.name).where(
                    t.lora_choices.c.stem.in_(stems)
                )
            )
        ).fetchall()
    choices = {r.stem: r.name for r in rows}
    table = comfy_models.match_table([(s, 0) for s in stems], installed, choices)
    return {m["stem"]: m["name"] for m in table}


async def _info(
    image_id: str, *, bare: bool = False
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any] | None, list[str]] | None:
    """The light read, plus the image's ``gen``, ComfyUI graph and tags for
    the full one; None when it has no generation data, unless ``bare``."""
    img = await find_image(image_id)
    if not img:
        return None
    gen = img.get("gen")
    if not isinstance(gen, dict) or not gen.get("source"):
        if not bare:
            return None
        gen = {}
    image_id = img["_id"]
    async with async_conn() as conn:
        batch = await generation_batches.batch_of_image(conn, image_id)
        private = await generation_batches.private_image(conn, image_id)
        start = await generation_batches.start_of_image(conn, batch)

    workflow = None
    graph = None
    if gen.get("source") == "comfyui":
        try:
            graph, source = await generator_setup.image_source(image_id)
        except generator_setup.SetupError:
            source = None
        if source is not None:
            workflow = {
                k: source.get(k)
                for k in ("family", "family_name", "file_name", "workflow_sig")
            }
    out: dict[str, Any] = {
        "image_id": image_id,
        "source": gen.get("source"),
        "workflow": workflow,
        "seed": gen.get("seed") if isinstance(gen.get("seed"), int) else None,
        "batch": batch,
        # Made by a private batch, whether or not one still lists it.
        "private": private,
        # The image it was drawn over (Hires, Image to image).
        "start": start,
    }
    return out, gen, graph, list(img.get("tags") or [])


async def remix_info(image_id: str) -> dict[str, Any] | None:
    """What the viewer shows before Remix is clicked (the workflow, the
    batch), none of the heavier reads; None without generation data."""
    found = await _info(image_id)
    return found[0] if found else None


async def _base_settings(
    gen: dict[str, Any], graph: dict[str, Any] | None, image_id: str
) -> tuple[tuple[int, int] | None, dict[str, Any]]:
    """The base size and sampling the image was made with: the graph's
    literal values over what the scan read, or an A1111 image's size line."""
    size = None
    sampling: dict[str, Any] = {
        k: gen.get(k) for k in ("sampler", "steps", "cfg") if gen.get(k) is not None
    }
    if graph is not None:
        found = graph_settings(graph)
        size = found["size"]
        # The graph's literal values win; linked ones keep what the scan read.
        sampling = {**sampling, **found["sampling"]}
    elif gen.get("source") == "a1111":
        async with async_conn() as conn:
            raw = await gen_raw.raw_for(conn, image_id)
        size = a1111_size(raw.get("parameters") if isinstance(raw, dict) else None)
    return size, sampling


async def image_sampling(image_id: str) -> dict[str, Any]:
    """The sampling the image's file says it was made with, as the connected
    ComfyUI takes it."""
    found = await _info(image_id)
    if found is None:
        return {}
    _, gen, graph, _ = found
    _, sampling = await _base_settings(gen, graph, image_id)
    return checked_sampling(sampling, await comfy_models.sampling())


def bare_names(
    text: str, vocab: tag_categories.Vocab, key_of: Mapping[str, str]
) -> dict[str, str]:
    """The names without their series in the prompt (``hu_tao``) that are
    surely a listed character: each one's full name. Sure when the series is
    in the prompt too, or when the library has them and the name is of
    several words, also run together (``hutao``); one word alone may mean
    anything (``sunny``). Pure."""
    words = {
        canonical_name(p.text).lower()
        for p in parse_prompt(text, "comfyui")
        if p.kind == "tag"
    }
    out = {}
    for bare, c in vocab.candidates.items():
        here = {bare, bare.replace("_", "")} & words if "_" in bare else {bare} & words
        if here and (c.series in words or ("_" in bare and c.full in key_of)):
            out.update(dict.fromkeys(here, c.full))
    return out


async def named_characters(prompt: str) -> list[tuple[dict[str, Any], set[str]]]:
    """The characters the prompt names, at most what a prompt takes: each
    one's recipe, and the words the Character block says instead of the
    prompt: their name (as the prompt spells it, and every other name they go
    by) and the identity tags it adds back."""
    vocab = await tag_categories.load()
    _, key_of, rows = await characters.grouped()
    # One made by hand, or on the tagger's list, has a recipe with no image too.
    key_of = {
        **{
            bare: key_of.get(n, n)
            for bare, n in bare_names(prompt, vocab, key_of).items()
        },
        **{n: n for n in (*vocab.names, *await characters.made_tags(rows))},
        **key_of,
    }
    out: list[tuple[dict[str, Any], set[str]]] = []
    for name, spelled in prompt_characters(prompt, key_of):
        if len(out) >= MAX_CHARACTERS:
            break
        r = await recipes.recipe(name)
        if r is None or any(r["tag"] == had["tag"] for had, _ in out):
            continue
        words = {name, spelled, r["tag"], *r.get("aliases", ())}
        words.update(
            canonical_name(c["tag"]) for c in r["identity"] if not c["dropped"]
        )
        out.append((r, words))
    return out


async def split_characters(prompt: str) -> tuple[list[str], str]:
    """Characters the prompt names move to Character blocks, and what those
    say leaves the prompt. Worn things stay (the Outfit block comes later)."""
    named = await named_characters(prompt)
    if named:
        drop = set().union(*(words for _, words in named))
        prompt = without_terms(prompt, drop, canonical_name)
    return [r["tag"] for r, _ in named], prompt


def _match_checkpoint(model: object, installed: list[str]) -> str | None:
    """The installed checkpoint the image's ``model`` names (same file or
    stem), else None. Pure."""
    if not isinstance(model, str) or not model:
        return None
    return next(
        (c for c in installed if c == model or model_stem(c) == model_stem(model)),
        None,
    )


async def remix_doc(image_id: str, *, bare: bool = False) -> dict[str, Any] | None:
    """What Remix, Hires and Image to image start the composer from for
    ``image_id``: the light read plus prompt, characters, size, sampling,
    checkpoint and LoRAs. None without generation data; with ``bare`` such an
    image has its AI tags."""
    found = await _info(image_id, bare=bare)
    if found is None:
        return None
    out, gen, graph, tags = found
    size, sampling = await _base_settings(gen, graph, out["image_id"])

    have = await comfy_models.installed()
    have.update(await comfy_models.sampling())
    used = [lo for lo in gen.get("loras") or [] if isinstance(lo.get("name"), str)]
    table = await _lora_table(
        list(dict.fromkeys(model_stem(lo["name"]) for lo in used)), have["lora"]
    )
    # No prompt was found in the file: the AI tags say what is in it.
    prompt = strip_networks(gen.get("prompt") or "")
    prompt_from = "image" if prompt else "ai_tags"
    if not prompt:
        prompt = ai_prompt(tags)
    cast, prompt = await split_characters(prompt)
    model = gen.get("model") if isinstance(gen.get("model"), str) else None
    known = (await model_profiles.bases())[0] if model else {}

    return {
        **out,
        "prompt": prompt,
        "prompt_from": prompt_from,
        "negative": strip_networks(gen.get("negative") or ""),
        "characters": cast,
        "width": size[0] if size else None,
        "height": size[1] if size else None,
        "sampling": checked_sampling(sampling, have),
        "checkpoint": _match_checkpoint(model, have["checkpoint"]),
        # What the file calls it, installed or not, and its base model.
        "model": model,
        "base": model and (known.get(ckpt_key(model)) or base_models.guess(model)),
        "loras": matched_loras(used, table),
    }
