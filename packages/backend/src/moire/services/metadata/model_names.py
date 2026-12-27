"""The one rule for naming a model file (LoRA, checkpoint, embedding) by its
stem, and the key a checkpoint's evidence is kept under. Pure; the frontend's ``stemOf`` (features/metadata/lib/modelNames.ts) mirrors it."""

from __future__ import annotations

import re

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
