"""What an image was made with, as values to set beside another image's: the
Compare view's reading of a library image.

The file's own metadata comes first, so two images are read the same way
whether Moiré queued them or not, and the values match the viewer's
Generation tab. The batch fills in what a file doesn't say (the scheduler,
the image's place in its request). What neither records is None, never a
guess: the view says "not recorded" rather than claim a difference.
"""

from __future__ import annotations

from typing import Any

from ...database.db import async_conn
from ..metadata.model_names import model_stem
from ..metadata.prompt_parse import parse_prompt
from ..tags import sensitivity_filter
from ..tags.image_tags import find_image
from ..tags.names import canonical_name
from . import batches as generation_batches, generator_setup, recipe_diff
from .generators_store import load_generator

#: The settings read from the file, else from the batch.
_SETTINGS = ("sampler", "scheduler", "steps", "cfg", "clip_skip")


def terms(text: str | None, source: str | None) -> list[dict[str, Any]]:
    """A prompt's tags and sentences as compared, each once (the first one
    counts), in order: its text, its weight as ``source`` reads it, and
    whether the sensitivity filter hides it (the view blurs it). Networks and
    leaked settings are left out. Pure but for the filter."""
    out: dict[str, dict[str, Any]] = {}
    for p in parse_prompt(text, source):
        if p.kind not in ("tag", "prose") or not p.text:
            continue
        name = canonical_name(p.text) if p.kind == "tag" else p.text
        if name and name not in out:
            out[name] = {
                "text": name,
                "weight": p.weight(source),
                "hidden": p.kind == "tag" and sensitivity_filter.blurred(name),
            }
    return list(out.values())


def loras(items: Any) -> list[dict[str, Any]]:
    """Each LoRA once, by stem, with its strength (None when unknown). Pure."""
    out: dict[str, dict[str, Any]] = {}
    for lo in items if isinstance(items, list) else []:
        if not isinstance(lo, dict) or not isinstance(lo.get("name"), str):
            continue
        stem = model_stem(lo["name"])
        s = lo.get("strength")
        if stem and stem.lower() not in out:
            known = isinstance(s, (int, float)) and not isinstance(s, bool)
            out[stem.lower()] = {
                "name": stem,
                "strength": round(float(s), 4) if known else None,
            }
    return list(out.values())


def _sent_loras(snapshot: dict[str, Any]) -> list[dict[str, Any]] | None:
    """The LoRAs of a batch's snapshot (``flat:0.7``)."""
    if snapshot.get("lora") is None or "lora" in snapshot.get("missing", []):
        return None
    out = []
    for x in snapshot["lora"]:
        name = recipe_diff.term_name(x)
        out.append(
            {"name": name, "strength": 1.0 if name == x else float(x[len(name) + 1 :])}
        )
    return out


async def _workflow(
    image_id: str, sig: str | None, gen_row: dict | None
) -> dict | None:
    """The workflow that ran: the Generator's name, else what the user calls
    the image's workflow or the file it came from."""
    if gen_row:
        return {"name": gen_row.get("name"), "sig": sig}
    if not sig:
        return None
    try:
        _, source = await generator_setup.image_source(image_id)
    except generator_setup.SetupError:
        return {"name": None, "sig": sig}
    return {"name": source["family_name"] or source["file_name"], "sig": sig}


async def compared(image_id: str) -> dict[str, Any] | None:
    """The image's recipe for the Compare view; None when there is no such
    image, or the sensitivity filter hides it."""
    img = await find_image(image_id, ["gen", "width", "height"])
    if img is None:
        return None
    gen = img["gen"] if isinstance(img.get("gen"), dict) else {}
    async with async_conn() as conn:
        batch = await generation_batches.batch_of_image(conn, img["_id"])
    sent: dict[str, Any] = {}
    inputs: dict[str, Any] = {}
    generator = None
    if batch:
        inputs = batch["inputs"]
        generator = await load_generator(batch["generator_id"])
        sent = recipe_diff.from_batch(
            inputs,
            generator,
            seed=batch["seed"],
            index=batch["index"],
            images=batch["images"],
            generator_id=batch["generator_id"],
            created_at=batch["created_at"],
        )
    source = gen.get("source")
    file = recipe_diff.from_metadata(gen)
    model = gen.get("model")
    checkpoint = model_stem(model) if isinstance(model, str) and model else None

    def prompt(field: str, sent_as: str) -> list[dict[str, Any]] | None:
        if isinstance(gen.get(field), str):
            return terms(gen[field], source)
        if isinstance(inputs.get(sent_as), str):
            return terms(inputs[sent_as], "comfyui")
        return None

    images = batch["images"] if batch else None
    return {
        # As asked for: the caller's key, whichever slashes it used.
        "id": image_id,
        "recorded": bool(source or batch),
        "workflow": await _workflow(img["_id"], gen.get("workflow_sig"), generator),
        "checkpoint": checkpoint or sent.get("checkpoint"),
        "loras": loras(gen.get("loras")) if source else _sent_loras(sent),
        "width": img.get("width"),
        "height": img.get("height"),
        "seed": file["seed"] if file["seed"] is not None else sent.get("seed"),
        # Images of one request share its seed: their place tells them apart.
        "place": batch["index"] + 1 if batch and (images or 1) > 1 else None,
        **{k: file[k] if file.get(k) is not None else sent.get(k) for k in _SETTINGS},
        "prompt": prompt("prompt", "positive_text"),
        "negative": prompt("negative", "negative_text"),
    }
