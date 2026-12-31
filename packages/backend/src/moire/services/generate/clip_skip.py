"""Clip skip: which of the text encoder's last layers a prompt is read from.
Pure.

Counted as ComfyUI does: -1 the last layer, -2 the one before (what A1111
calls 2). A graph that has the setting (a ``CLIPSetLastLayer``, or a loader's
own ``clip_skip``) is written there; one that doesn't gets a
``CLIPSetLastLayer`` right after the CLIP its prompts read, only when a value
is asked for. So every workflow with a sampler and a CLIP takes it with no
setup; one without (a remote workflow) names its input as the ``clip_skip``
slot. 0 is the model's own layer, which isn't the last one for every model
(SDXL's is already -2 in ComfyUI).
"""

from __future__ import annotations

from typing import Any

from .generator_discovery import (
    _encoder,
    _prompt_upstream,
    base_sampler,
)
from .generator_graph import Graph, is_link, node_inputs

_SET_LAYER = "stop_at_clip_layer"
_OWN = "clip_skip"


def _whole(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def find(graph: Graph) -> dict[str, Any]:
    """Where the base sampler's prompts can be given a clip skip:
    ``{"clip_skip": [node, input]}`` when the graph has the setting,
    ``{"clip_from": [node, output]}`` where one can be put in, else ``{}``."""
    sampler = base_sampler(graph)
    cond = node_inputs(graph, sampler).get("positive") if sampler else None
    if not is_link(cond):
        return {}
    encoder = _encoder(graph, cond)
    ref = node_inputs(graph, encoder).get("clip") if encoder else None
    root = None
    seen: set[str] = set()
    while is_link(ref):
        nid = str(ref[0])
        if nid in seen or nid not in graph:
            return {}
        seen.add(nid)
        root, inp = [nid, int(ref[1])], node_inputs(graph, nid)
        if _SET_LAYER in inp:
            # A linked one is decided at run time: the workflow's to set.
            return {"clip_skip": [nid, _SET_LAYER]} if _whole(inp[_SET_LAYER]) else {}
        ref = inp.get("clip")
    for nid in sorted(_prompt_upstream(graph, cond)):
        if _OWN in (inp := node_inputs(graph, nid)):
            return {"clip_skip": [nid, _OWN]} if _whole(inp[_OWN]) else {}
    return {"clip_from": root} if root else {}


def with_clip_skip(graph: Graph, slots: dict[str, Any]) -> dict[str, Any]:
    """A Generator's slots with where its clip skip goes: its own slot, else
    what :func:`find` finds. Never stored: it follows from the graph."""
    return slots if slots.get("clip_skip") else {**slots, **find(graph)}
