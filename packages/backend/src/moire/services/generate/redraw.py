"""A graph started from a picture instead of an empty latent. Pure, no I/O.

Two kinds can: one with an ``image`` slot takes the picture itself (Moiré
writes its name there, and the strength at ``denoise``); any other whose base
sampler Moiré sees is rewired (:func:`rewired`), so the workflow an image was
made with redraws it with its own model, text encoder, VAE and LoRAs.
"""

from __future__ import annotations

from typing import Any

from .generator_discovery import base_sampler
from .generator_graph import (
    Graph,
    GraphError,
    is_link,
    is_save_image,
    next_ids,
    node_inputs,
    upstream,
)

_LATENTS = ("samples", "latent", "latent_image")
_IMAGES = ("images", "image")


def _parts(graph: Graph) -> tuple[str, int, list[Any], str] | None:
    """What :func:`rewired` needs: the base sampler, which of its outputs is
    the latent, the VAE that decodes it, and the save node it ends in. None
    when one is missing."""
    sampler = base_sampler(graph)
    if sampler is None:
        return None
    inp = node_inputs(graph, sampler)
    if "denoise" not in inp or not is_link(inp.get("latent_image")):
        return None
    after = [nid for nid in graph if nid != sampler and sampler in upstream(graph, nid)]
    # The nearest decode first: a later one may be another model's.
    decodes = sorted(
        (
            nid
            for nid in after
            if str(graph[nid].get("class_type", "")).startswith("VAEDecode")
            and is_link(node_inputs(graph, nid).get("vae"))
        ),
        key=lambda nid: len(upstream(graph, nid)),
    )
    save = next(
        (
            nid
            for nid in after
            if is_save_image(graph[nid].get("class_type"))
            and any(is_link(node_inputs(graph, nid).get(k)) for k in _IMAGES)
        ),
        None,
    )
    if not decodes or save is None:
        return None
    latent = next(
        (
            int(v[1])
            for nid in after
            for k in _LATENTS
            if is_link(v := node_inputs(graph, nid).get(k)) and str(v[0]) == sampler
        ),
        0,
    )
    return sampler, latent, list(node_inputs(graph, decodes[0])["vae"]), save


def starts(graph: Graph, slots: dict[str, Any]) -> str | None:
    """``"needs"`` a picture (it has a slot for one), ``"can"`` start from one
    (it is rewired), or None: it can't."""
    if slots.get("image"):
        return "needs"
    return "can" if _parts(graph) else None


def rewired(
    graph: Graph,
    picture: str,
    *,
    denoise: float,
    width: int,
    height: int,
    images: int | None,
) -> Graph:
    """``graph``, filled in, drawing over ``picture`` (a name in ComfyUI's
    input folder): scaled to the size, sampled at ``denoise`` and saved right
    after. What the workflow does past its base sampler (a face detailer, an
    upscaler) is left out: it was done to the picture already. Mutates and
    returns ``graph``."""
    parts = _parts(graph)
    if parts is None:
        raise GraphError("This workflow can't start from an image")
    sampler, latent, vae, save = parts
    ids = next_ids(graph)

    def add(class_type: str, **inputs: Any) -> list[Any]:
        nid = next(ids)
        graph[nid] = {"class_type": class_type, "inputs": inputs}
        return [nid, 0]

    loaded = add("LoadImage", image=picture)
    sized = add(
        "ImageScale",
        image=loaded,
        upscale_method="lanczos",
        width=width,
        height=height,
        # Another shape is cropped, never squashed.
        crop="center",
    )
    start = add("VAEEncode", pixels=sized, vae=list(vae))
    if images and images > 1:
        start = add("RepeatLatentBatch", samples=start, amount=images)
    graph[sampler]["inputs"].update(latent_image=start, denoise=denoise)
    drawn = add("VAEDecode", samples=[sampler, latent], vae=list(vae))
    saved = graph[save]["inputs"]
    saved[next(k for k in _IMAGES if is_link(saved.get(k)))] = drawn
    keep = upstream(graph, save)
    for nid in [n for n in graph if n not in keep]:
        del graph[nid]
    return graph
