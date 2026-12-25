"""How alike the characters in two pictures are, whatever they wear and
however they are drawn: a tie-break for an experiment towards reference images
(``services/llm/experiment.py``).

The model is CCIP (OpenRAIL, ``deepghs/ccip_onnx``), made for anime
characters: about 150 MB as ONNX, on the CPU with the onnxruntime the tagger
already uses. It is optional, like the face detector (:mod:`face_detect`):
nothing downloads until the user asks (setup, or Settings > Tagging).

It turns a picture into features, and two pictures' features into a distance:
0 is the same character, and :data:`SAME` is where its authors draw the line.
"""

from __future__ import annotations

import asyncio
import gc
import io
import os
import threading
from typing import Any

import numpy as np

from ...core import memory
from . import settings as ai_settings
from .face_detect import _session_options
from .tagger import resolved_model_target
from .tagger_download import RemoteFile, activity_item, get_download_manager, hf_url

REPO = "deepghs/ccip_onnx"
MODEL = REPO
FOLDER = "ccip-caformer-24-randaug-pruned"
FEATURES = "model_feat.onnx"
METRIC = "model_metrics.onnx"
#: The one version the numbers below were measured with: size and sha256.
REVISION = "eb2acdd29af1703388d3d0c04221add322bc9110"
FILES = {
    FEATURES: (
        150_248_245,
        "4ea118d16496274f4f6e08d3afc768cc592389e8f7f32f8732ce2215c228ac5f",
    ),
    METRIC: (1_649, "7e4646fdfbe369ad485b227ec47ac4092c98b8deef3af44e19fdbd8ba7bc25c1"),
}
#: The square a picture is scaled to, and how its colours are.
INPUT = 384
MEAN = np.array([0.48145466, 0.4578275, 0.40821073], np.float32)
STD = np.array([0.26862954, 0.26130258, 0.27577711], np.float32)
#: Under this distance two pictures show the same character.
SAME = 0.178
#: Kept loaded this long after the last look: a run looks once an image.
IDLE_SECONDS = 120


# --- Model files ---------------------------------------------------------------


def files(cache_dir: str) -> list[RemoteFile]:
    folder = os.path.join(cache_dir, REPO.replace("/", "_"))
    return [
        RemoteFile(
            name,
            hf_url(REPO, f"{FOLDER}/{name}", REVISION),
            os.path.join(folder, name),
            size,
            sha256,
        )
        for name, (size, sha256) in FILES.items()
    ]


async def model_cache_dir() -> str:
    return resolved_model_target(await ai_settings.get_ai_settings())[1]


def downloaded(cache_dir: str) -> bool:
    return all(f.there() for f in files(cache_dir))


async def ready() -> bool:
    """Whether it is asked: switched on and the model on disk."""
    s = await ai_settings.get_ai_settings()
    return bool(s.get("character_likeness")) and downloaded(await model_cache_dir())


async def start_download():
    folder = await model_cache_dir()
    return await get_download_manager().start(
        model_repo=MODEL,
        cache_dir=folder,
        files=files(folder),
        kind="likeness_download",
    )


async def cancel_download() -> bool:
    return await get_download_manager().cancel(
        model_repo=MODEL, cache_dir=await model_cache_dir()
    )


def download_state(cache_dir: str) -> dict[str, Any]:
    return (
        get_download_manager()
        .get_state(model_repo=MODEL, cache_dir=cache_dir)
        .as_dict()
    )


async def status() -> dict[str, Any]:
    """Switched on, downloaded, and the download's progress."""
    s = await ai_settings.get_ai_settings()
    cache_dir = resolved_model_target(s)[1]
    return {
        "model": MODEL,
        "enabled": bool(s.get("character_likeness")),
        "downloaded": downloaded(cache_dir),
        "download": download_state(cache_dir),
    }


def activity_items(cache_dir: str) -> list[dict[str, Any]]:
    """The model's download as an activity-list item, while it runs."""
    item = activity_item(
        "likeness-download", "likeness_download", download_state(cache_dir)
    )
    return [item] if item else []


# --- Inference -----------------------------------------------------------------

_session_lock = threading.Lock()
_sessions: tuple[str, Any, Any] | None = None


def _load(cache_dir: str):
    global _sessions
    features, metric = files(cache_dir)
    with _session_lock:
        if _sessions is None or _sessions[0] != features.dst_path:
            import onnxruntime as ort

            a, b = (
                ort.InferenceSession(
                    f.dst_path,
                    sess_options=_session_options(ort),
                    providers=["CPUExecutionProvider"],
                )
                for f in (features, metric)
            )
            _sessions = (features.dst_path, a, b)
        return _sessions[1], _sessions[2]


def unload() -> None:
    """Drop the model's sessions and give their host memory back."""
    global _sessions
    with _session_lock:
        if _sessions is None:
            return
        _sessions = None
    gc.collect()
    memory.trim()


def pixels(image: bytes) -> np.ndarray:
    """A picture as the model takes it, one in a batch. Pure."""
    from PIL import Image

    with Image.open(io.BytesIO(image)) as img:
        square = img.convert("RGB").resize((INPUT, INPUT), Image.Resampling.BILINEAR)
    x = (np.asarray(square, np.float32) / 255 - MEAN) / STD
    return x.transpose(2, 0, 1)[None]


def measure(
    references: list[bytes], images: list[bytes], cache_dir: str
) -> list[float]:
    """How far each image's character is from the ``references``', the mean
    over them. Blocking: run it in a thread."""
    encode, compare = _load(cache_dir)

    def run(session: Any, value: np.ndarray) -> np.ndarray:
        return session.run(None, {session.get_inputs()[0].name: value})[0]

    each = [run(encode, pixels(x))[0] for x in [*references, *images]]
    table = run(compare, np.stack(each))
    n = len(references)
    return [float(table[n + i, :n].mean()) for i in range(len(images))]


_idle: asyncio.TimerHandle | None = None


async def distances(references: list[bytes], images: list[bytes]) -> list[float]:
    """:func:`measure` off the event loop; the model is dropped once idle."""
    global _idle
    cache_dir = await model_cache_dir()
    _keep()
    try:
        return await asyncio.to_thread(measure, references, images, cache_dir)
    finally:
        _keep()
        loop = asyncio.get_running_loop()
        _idle = loop.call_later(
            IDLE_SECONDS, lambda: loop.run_in_executor(None, unload)
        )


def _keep() -> None:
    """Call off the unload that waits for the model to sit idle."""
    global _idle
    if _idle is not None:
        _idle.cancel()
        _idle = None


def reset_for_tests() -> None:
    """A timer belongs to the event loop that first used it."""
    global _sessions
    _keep()
    _sessions = None
