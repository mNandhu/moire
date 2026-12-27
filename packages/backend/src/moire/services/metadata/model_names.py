"""The one rule for naming a model file (LoRA, checkpoint, embedding) by its
stem, and the key a checkpoint's evidence is kept under. Pure; the frontend's ``stemOf`` (features/metadata/lib/modelNames.ts) mirrors it."""

from __future__ import annotations

import re
from typing import Any

_MODEL_EXT = re.compile(r"\.(?:safetensors|ckpt|pt|pth|bin)$", re.IGNORECASE)


def model_stem(name: str) -> str:
    """``"styles/flat_color_xl.safetensors"`` -> ``"flat_color_xl"``: no folder,
    no extension (only a real model extension, so ``"v1.5_style"`` keeps its
    dot), trimmed. The key that matches ``image_loras.name``."""
    base = re.split(r"[\\/]", name.strip())[-1]
    return _MODEL_EXT.sub("", base).strip()


#: How CivitAI's own node pack names what it saves.
_SAVED = re.compile(r"^civitai_(\d+)_(?=.)", re.IGNORECASE)


def saved_version(name: str) -> int | None:
    """The CivitAI version id in ``civitai_<id>_<name>``, or None."""
    m = _SAVED.match(re.split(r"[\\/]", name.strip())[-1])
    return int(m[1]) if m else None


_CKPT_EXT = (".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".sft")


def ckpt_key(name: str | None) -> str:
    """``SDXL/anima_v1.safetensors`` and ``anima_v1`` are one checkpoint.
    Keying a key changes nothing."""
    if not name:
        return ""
    key = re.split(r"[\\/]", name)[-1].strip().lower()
    # A name that is only an extension stays as it is.
    while ext := next((e for e in _CKPT_EXT if key.endswith(e) and key != e), None):
        key = key[: -len(ext)]
    return key


def key_of(kind: str, name: str) -> str:
    """What a checkpoint's, LoRA's or embedding's own rows are kept under."""
    return ckpt_key(name) if kind == "checkpoint" else model_stem(name)


# -- Files renamed since ----------------------------------------------------------

#: kind -> the key a file had -> the stem it has now, and since when another
#: file has the old name, if one does (``model_aliases``).
Renamed = dict[str, dict[str, tuple[str, float | None]]]

_ANY_EXT = re.compile(r"\.(?:safetensors|ckpt|pth|pt|bin|gguf|sft)$", re.IGNORECASE)


def has_ext(name: str) -> bool:
    return bool(_ANY_EXT.search(name))


def with_stem(name: str, stem: str) -> str:
    """``name`` with another stem, in its folder and with its extension."""
    cut = max(name.rfind("/"), name.rfind("\\")) + 1
    ext = _ANY_EXT.search(name)
    return name[:cut] + stem + (ext[0] if ext else "")


def made_before(made_at: float | None, until: float | None) -> bool:
    """Whether an old name in an image of ``made_at`` is the renamed file's,
    not that of another that took the name ``until``."""
    return until is None or made_at is None or made_at < until


def name_now(
    gen: dict[str, Any], renamed: Renamed, made_at: float | None = None
) -> None:
    """The checkpoint, LoRAs and embeddings of a derived ``gen`` by the names
    their files have now, in place. ``made_at``: the image file's time. An
    image that used one file under both names has it once."""

    def now(kind: str, name: Any) -> Any:
        old = renamed.get(kind)
        if not old or not isinstance(name, str):
            return name
        stem, until = old.get(key_of(kind, name), (None, None))
        return with_stem(name, stem) if stem and made_before(made_at, until) else name

    gen["model"] = now("checkpoint", gen.get("model"))
    for kind, field in (("lora", "loras"), ("embedding", "embeddings")):
        if not renamed.get(kind) or not gen.get(field):
            continue
        out: dict[tuple[Any, Any], dict[str, Any]] = {}
        for item in gen[field]:
            item = {**item, "name": now(kind, item.get("name"))}
            out.setdefault((item["name"], item.get("negative")), item)
        gen[field] = list(out.values())
