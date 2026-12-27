"""Base models: the ones Moiré knows by name, which is built on which, what a
model file's name and metadata say of its own, and whether two things fit.

What supports a base model supports all that is built on it: an SDXL workflow
runs Illustrious checkpoints, an Illustrious LoRA works on NoobAI ones, and
neither the other way round. A name not listed here (the user's own) stands
alone. Pure; the frontend's ``fits`` (features/generate/lib/baseModels.ts)
mirrors :func:`fits`."""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from typing import Any

#: Name -> the one it is built on, in the order a list shows them.
KNOWN: dict[str, str | None] = {
    "SDXL": None,
    "Illustrious": "SDXL",
    "NoobAI": "Illustrious",
    "Pony": "SDXL",
    "Anima": None,
    "SD 1.5": None,
    "SD 2": None,
    "SD 3.5": None,
    "Flux.1": None,
    "Flux.2": None,
    "Chroma": None,
    "Lumina": None,
    "Qwen-Image": None,
    "Z-Image": None,
    "HiDream": None,
}

#: What a file's name says, the most specific first. Lowercase, no folder.
_NAMES: list[tuple[str, str]] = [
    (r"noob", "NoobAI"),
    (
        r"illustrious|illuxl|(?<![a-z])ilxl|(?<![a-z])illu(?![a-z])|(?<![a-z])il(?![a-z])",
        "Illustrious",
    ),
    (r"pony(?!tail)|pdxl", "Pony"),
    (r"animagine", "SDXL"),
    (r"anima(?:v\d|(?![a-z]))", "Anima"),
    (r"flux[ ._-]?2", "Flux.2"),
    (r"flux", "Flux.1"),
    (r"chroma(?![a-z])", "Chroma"),
    (r"lumina", "Lumina"),
    (r"qwen", "Qwen-Image"),
    (r"z[ _-]?image", "Z-Image"),
    (r"hidream", "HiDream"),
    (r"sd[ _-]?3", "SD 3.5"),
    (r"sd[ _-]?1[._-]?5|v1-5", "SD 1.5"),
    (r"xl(?![a-z])", "SDXL"),
]
#: What a trainer writes for the architecture (``ss_base_model_version``,
#: ``modelspec.architecture``): surer than a name, seldom finer than SDXL.
_ARCHITECTURES: list[tuple[str, str]] = [
    (r"sdxl|stable-diffusion-xl", "SDXL"),
    (r"^sd_(?:v?1|1\.5)|stable-diffusion-v1", "SD 1.5"),
    (r"^sd_v?2|stable-diffusion-v2", "SD 2"),
    (r"^sd_?3|stable-diffusion-(?:v)?3", "SD 3.5"),
    (r"flux[._-]?2", "Flux.2"),
    (r"chroma", "Chroma"),
    (r"flux", "Flux.1"),
    (r"anima(?![a-z])", "Anima"),
    (r"lumina", "Lumina"),
    (r"qwen", "Qwen-Image"),
    (r"z[_-]?image", "Z-Image"),
    (r"hidream", "HiDream"),
]
_ARCHITECTURE_KEYS = ("ss_base_model_version", "modelspec.architecture")
_NAME_KEYS = ("ss_sd_model_name", "modelspec.title", "ss_output_name")
#: The metadata :func:`guess` reads: all that is kept of a file's.
META_KEYS = (
    *_ARCHITECTURE_KEYS,
    *_NAME_KEYS,
    # Not for the guess: which CivitAI version it is (civitai/links.py).
    "sshs_model_hash",
    "modelspec.hash_sha256",
)

MAX_NAME = 40


def clean_name(value: Any) -> str | None:
    """A base model's name as stored: a known one in its own spelling."""
    if not isinstance(value, str) or not (name := " ".join(value.split())[:MAX_NAME]):
        return None
    return next((k for k in KNOWN if k.lower() == name.lower()), name)


def lineage(base: str) -> list[str]:
    """``base`` and those it is built on, itself first."""
    out = [base]
    while (parent := KNOWN.get(out[-1])) is not None:
        out.append(parent)
    return out


def root(base: str) -> str:
    """The architecture ``base`` is of: what a workflow is made for."""
    return lineage(base)[-1]


def fits(supported: Iterable[str], base: str | None) -> bool:
    """Whether what supports these takes ``base``. Not known on either side:
    nothing says it doesn't."""
    supported = list(supported)
    return not supported or not base or any(b in supported for b in lineage(base))


def overlap(a: Iterable[str], b: Iterable[str]) -> bool:
    """Whether some checkpoint would take both (two LoRAs compete there).
    Unknown ones compete with everything."""
    a, b = list(a), list(b)
    return not a or not b or any(fits(a, y) for y in b) or any(fits(b, x) for x in a)


def _match(patterns: list[tuple[str, str]], text: str) -> str | None:
    return next((base for p, base in patterns if re.search(p, text)), None)


def guess(name: str, meta: Mapping[str, Any] | None = None) -> str | None:
    """The base model a file's metadata and names point to, or None. The
    architecture decides where it is said; the names only say which of its
    kind."""

    def said(key: str) -> str:
        v = (meta or {}).get(key)
        return v.lower() if isinstance(v, str) else ""

    arch = next(
        (b for k in _ARCHITECTURE_KEYS if (b := _match(_ARCHITECTURES, said(k)))), None
    )
    file = re.split(r"[\\/]", name)[-1].lower()
    for text in (file, *(re.split(r"[\\/]", said(k))[-1] for k in _NAME_KEYS)):
        # A bare "xl" in one name doesn't end the search for a finer one.
        base = _match(_NAMES, text)
        if base and base != "SDXL" and (arch is None or root(base) == arch):
            return base
    return arch or _match(_NAMES, file)
