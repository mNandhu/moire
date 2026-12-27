"""How alike the characters in two pictures are, whatever they wear and
however they are drawn: a tie-break for an experiment towards reference images
(``services/llm/matching.py``).

The model is CCIP (OpenRAIL, ``deepghs/ccip_onnx``), made for anime
characters: about 150 MB as ONNX. It is optional (:mod:`.optional_model`): nothing
downloads until the user asks (setup, or Settings > Tagging).

It turns a picture into features, and two pictures' features into a distance:
0 is the same character, and :data:`SAME` is where its authors draw the line.
"""

from __future__ import annotations

import asyncio
import io
import os
from typing import Any

import numpy as np

from .optional_model import OptionalModel
from .tagger_download import RemoteFile, hf_url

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


model = OptionalModel(
    MODEL,
    kind="likeness_download",
    setting="character_likeness",
    files=files,
    idle_seconds=IDLE_SECONDS,
)


# --- Inference -----------------------------------------------------------------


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
    encode, compare = model.loaded(cache_dir)

    def run(session: Any, value: np.ndarray) -> np.ndarray:
        return session.run(None, {session.get_inputs()[0].name: value})[0]

    each = [run(encode, pixels(x))[0] for x in [*references, *images]]
    table = run(compare, np.stack(each))
    n = len(references)
    return [float(table[n + i, :n].mean()) for i in range(len(images))]


async def distances(references: list[bytes], images: list[bytes]) -> list[float]:
    """:func:`measure` off the event loop."""
    cache_dir = await model.cache_dir()
    with model.in_use():
        return await asyncio.to_thread(measure, references, images, cache_dir)
