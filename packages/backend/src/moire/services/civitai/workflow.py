"""The ComfyUI workflow that downloads a model from CivitAI: the built-in one,
on CivitAI's own node pack, or the user's (its API format), which says where
the model goes in with ``{names}`` in its texts. Pure.
"""

from __future__ import annotations

import json
import re
from typing import Any

#: Where the built-in one's node comes from.
PACK_URL = "https://github.com/civitai/civitai-comfy-nodes"
#: What a workflow can ask for. One of these says which model. ``link`` is
#: the file's own address, asked for when it is sent (``client.file_link``).
TELLS = ("air", "version_id", "url", "link")
MAX_BYTES = 200_000

#: The path output is what makes the node download.
BUILTIN: dict[str, Any] = {
    "1": {"class_type": "CivitaiModelSelector", "inputs": {"air": "{air}"}},
    "2": {"class_type": "PreviewAny", "inputs": {"source": ["1", 1]}},
}

#: ComfyUI's folder for a kind of model.
FOLDERS = {
    "checkpoint": "checkpoints",
    "diffusion_model": "diffusion_models",
    "lora": "loras",
    "embedding": "embeddings",
}


class WorkflowError(ValueError):
    pass


def asks(graph: Any, name: str) -> bool:
    """Whether it has a place for ``{name}``."""
    return f"{{{name}}}" in json.dumps(graph)


def check_shape(graph: Any) -> None:
    """Raises :class:`WorkflowError` for what is no workflow ComfyUI runs."""
    if (
        not isinstance(graph, dict)
        or not graph
        or not all(
            isinstance(n, dict)
            and isinstance(n.get("class_type"), str)
            and isinstance(n.get("inputs"), dict)
            for n in graph.values()
        )
    ):
        raise WorkflowError(
            "That isn't a workflow in API format. In ComfyUI, use Export (API)"
        )
    if len(json.dumps(graph)) > MAX_BYTES:
        raise WorkflowError("That workflow is too large")


def check(graph: Any) -> None:
    """Raises :class:`WorkflowError` for what can't download a model."""
    check_shape(graph)
    if not any(asks(graph, k) for k in TELLS):
        raise WorkflowError("Nothing in it says which model: put {air} where it goes")


def names_files(graph: dict[str, Any]) -> bool:
    """Whether it saves the file under the name it is given."""
    return asks(graph, "file_name")


def classes(graph: dict[str, Any]) -> set[str]:
    return {n["class_type"] for n in graph.values()}


def values(v: dict[str, Any], kind: str, file: str) -> dict[str, str]:
    """What fills a workflow in for this version, saved as ``file``."""
    model_id, version_id = v.get("modelId"), v["id"]
    url = f"https://civitai.com/api/download/models/{version_id}"
    return {
        "air": v.get("air") or f"urn:air:other:{kind}:civitai:{model_id}@{version_id}",
        "version_id": str(version_id),
        "url": url,
        "model_id": str(model_id or ""),
        "type": kind,
        "folder": FOLDERS[kind],
        "file_name": file,
    }


_FILL = re.compile(r"\{(\w+)\}")


def filled(graph: Any, by: dict[str, str]) -> Any:
    """With its ``{names}`` replaced by what ``by`` has for them."""
    if isinstance(graph, str):
        return _FILL.sub(lambda m: by.get(m[1], m[0]), graph)
    if isinstance(graph, list):
        return [filled(x, by) for x in graph]
    if isinstance(graph, dict):
        return {k: filled(x, by) for k, x in graph.items()}
    return graph
