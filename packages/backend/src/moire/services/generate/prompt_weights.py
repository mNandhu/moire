"""Whether a workflow reads tag weights, ``(fog:1.2)``, told from its graph.

:func:`unread` follows the prompt from its slot to the nodes that encode it,
and each of those back to the text encoder it uses. Pure, no I/O. What it
can't follow or doesn't know counts as reading them; the workflow's setup has
a switch for one that doesn't.

ComfyUI parses weights in the tokenizer, not in the node: every
``CLIPTextEncode`` variant passes its text to the CLIP it is given, and some
CLIPs read ``(fog:1.2)`` as plain characters. Which do was read from its
source: docs/dev/llm-memory.md, Weight edits.
"""

from __future__ import annotations

import re
from typing import Any

from ..metadata import text_eval
from ..metadata.model_names import model_stem
from .generator_discovery import base_sampler
from .generator_graph import Graph, is_link, node_inputs, upstream

#: Why weights would do nothing, as a reply says it.
MISSING = "this workflow has no {side} prompt"
UNUSED = "this workflow does not use its {side} prompt"
UNREAD = "this workflow does not read tag weights"
#: The graph doesn't say (:func:`told`); taken as read.
UNKNOWN = "unknown"

#: Nodes that hand their text to the CLIP they are given, as it is.
_ENCODERS = {
    "CLIPTextEncode",
    "CLIPTextEncodeFlux",
    "CLIPTextEncodeLumina2",
    "CLIPTextEncodePixArtAlpha",
    "CLIPTextEncodeSD3",
    "CLIPTextEncodeSDXL",
    "CLIPTextEncodeSDXLRefiner",
    "ImpactWildcardEncode",
}
#: Model families whose encoder reads no weights, and those not known to, as a
#: checkpoint with its own text encoder names them. Any other is taken for one
#: of the CLIP or T5 families, which do.
_UNREAD_MODELS = re.compile(
    r"z_?image|qwen|flux_?[23]|klein|hidream_o1|longcat|ovis|pixeldit|ideogram"
    r"|krea_?2|boogu|joyimage|ernie|fibo|(?:^|_)lens(?:_|$)"
)
_UNKNOWN_MODELS = re.compile(
    r"hidream|omnigen|hunyuan|newbie|sensenova|moss_image|mage_flow"
)
#: One text encoder file (its name) and the loader types it reads weights with
#: (None: any). A loader picks the tokenizer by what is in the file.
_READ_FILES: list[tuple[re.Pattern[str], set[str] | None]] = [
    (re.compile(r"(?:^|_)clip_?[lg](?:_|$)"), {"stable_diffusion", "sd3"}),
    (re.compile(r"(?:^|_)t5_?xxl(?:_|$)"), {"sd3", "pixart", "chroma"}),
    # Anima: its T5 half carries the weights. Whatever follows the size:
    # "qwen306BBaseAnima" is one too.
    (re.compile(r"(?:^|_)qwen_?3_?0_?6b"), None),
    (re.compile(r"(?:^|_)gemma_?2_?2b(?:_|$)"), {"lumina2"}),
]
#: Files known not to read them, whatever the type.
_UNREAD_FILES = re.compile(r"qwen|mistral|ministral|gemma_?[34]|gpt_oss|llama")
_CLIP_LOADERS = {"CLIPLoader", "CLIPLoaderGGUF"}
_DUAL_LOADERS = {"DualCLIPLoader", "DualCLIPLoaderGGUF"}
_READ_PAIRS = {"sdxl", "sd3", "flux"}

_PROBE = "(probe:1.2)"


def _name(file: Any) -> str:
    """A model file's name to match on: ``Qwen3-0.6B-Q8`` as ``qwen3_0_6b_q8``."""
    return re.sub(r"[^a-z0-9]+", "_", model_stem(str(file or "")).lower())


def _loader(graph: Graph, node_id: str, checkpoint: str | None) -> str | None:
    """Why the CLIP that ``node_id`` loads reads no weights."""
    kind = str((graph.get(node_id) or {}).get("class_type", ""))
    inp = node_inputs(graph, node_id)
    if isinstance(inp.get("ckpt_name"), str):
        name = _name(checkpoint or inp["ckpt_name"])
        if _UNREAD_MODELS.search(name):
            return UNREAD
        return UNKNOWN if _UNKNOWN_MODELS.search(name) else None
    if kind == "TripleCLIPLoader":
        return None
    if kind in _DUAL_LOADERS:
        return None if inp.get("type") in _READ_PAIRS else UNKNOWN
    if kind in _CLIP_LOADERS:
        name = _name(inp.get("clip_name"))
        for file, types in _READ_FILES:
            if file.search(name):
                return None if not types or inp.get("type") in types else UNKNOWN
        return UNREAD if _UNREAD_FILES.search(name) else UNKNOWN
    return UNKNOWN


def _clip(graph: Graph, encoder: str, slots: dict, checkpoint: str | None):
    """Why the CLIP an encoder is given reads no weights: its loader, through
    the LoRAs and settings between."""
    ref, seen = node_inputs(graph, encoder).get("clip"), set()
    while is_link(ref) and str(ref[0]) not in seen:
        node_id = str(ref[0])
        seen.add(node_id)
        before = node_inputs(graph, node_id).get("clip")
        if not is_link(before):
            picked = slots.get("checkpoint")
            mine = bool(picked) and str(picked[0]) == node_id
            return _loader(graph, node_id, checkpoint if mine else None)
        ref = before
    return UNKNOWN


def unread(
    graph: Graph,
    slots: dict[str, Any],
    side: str = "positive",
    checkpoint: str | None = None,
) -> str | None:
    """Why a weight in the ``side`` prompt would do nothing, to say to the
    user; None when it is read, or when that can't be told.
    ``slots["reads_weights"]``, when set, is the user's own word for it and
    settles it."""
    if slots.get(side) and isinstance(slots.get("reads_weights"), bool):
        return None if slots["reads_weights"] else UNREAD
    why = told(graph, slots, side, checkpoint)
    return None if why == UNKNOWN else why


def told(
    graph: Graph,
    slots: dict[str, Any],
    side: str = "positive",
    checkpoint: str | None = None,
) -> str | None:
    """What the graph itself says of :func:`unread`, :data:`UNKNOWN` when it
    doesn't. ``checkpoint``: the one picked, when the workflow lets the user."""
    slot = slots.get(side)
    if not slot:
        return MISSING.format(side=side)
    sampler = base_sampler(graph)
    start, key = str(slot[0]), slot[1]
    if sampler is None or start not in graph:
        return UNKNOWN
    # What reaches the sampler: a side zeroed out on the way doesn't.
    live = {
        n: v for n, v in graph.items() if v.get("class_type") != "ConditioningZeroOut"
    }
    ref = node_inputs(graph, sampler).get(side)
    way = ref if is_link(ref) else sampler
    reaching = upstream(live, way)
    if start not in reaching and start in upstream(graph, way):
        return UNUSED.format(side=side)
    # The graph with a weighted tag as the prompt and any other text empty:
    # whether a joining or replacing node passes it on is then computed.
    after = {n for n in graph if start in upstream(graph, n)}
    probed: Graph = {
        n: v
        if n in after
        else {"class_type": "String Literal", "inputs": {"string": ""}}
        for n, v in graph.items()
    }
    probed[start] = {
        **graph[start],
        "inputs": {**node_inputs(graph, start), key: _PROBE},
    }
    encoders: set[str] = set()
    todo, seen = [start], set()
    while todo:
        node_id = todo.pop()
        if node_id in seen or node_id not in reaching:
            continue
        seen.add(node_id)
        if graph[node_id].get("class_type") in _ENCODERS:
            encoders.add(node_id)
            continue
        for n in reaching:
            for value in node_inputs(probed, n).values():
                if is_link(value) and str(value[0]) == node_id:
                    if _PROBE not in (text_eval.evaluate(probed, value) or ""):
                        return UNKNOWN
                    todo.append(n)
    if not encoders:
        return UNKNOWN
    whys = [_clip(graph, n, slots, checkpoint) for n in sorted(encoders)]
    return next((w for w in whys if w), None)
