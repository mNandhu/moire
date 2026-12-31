"""Start a throwaway Moiré for the e2e suite.

Wipes `packages/e2e/.sandbox` (`.sandbox-<E2E_HALF>` when set), lays out a fixture library in it, then execs
uvicorn with every data path pointed inside the sandbox, so a run never reads
or writes the developer's own DB, thumbnails or models.

Run from the backend env (Playwright's webServer does this):
    uv --directory packages/backend run python ../e2e/servers/start_backend.py
"""

import json
import os
import shutil
import sys
import time
from pathlib import Path

from PIL import Image
from PIL.PngImagePlugin import PngInfo

E2E = Path(__file__).resolve().parent.parent
REPO = E2E.parent.parent
# A half of the suite run beside the other has a sandbox of its own.
_half = os.environ.get("E2E_HALF", "")
if _half and not _half.isalnum():
    sys.exit("E2E_HALF must be a plain word")
SANDBOX = E2E / (f".sandbox-{_half}" if _half else ".sandbox")
HOME = SANDBOX / "home"
IMAGES = SANDBOX / "images"
PORT = os.environ.get("E2E_BACKEND_PORT", "8020")

# More than one feed page (PAGE_LIMIT is 100), so paging is exercised.
FILLER = 120

# An A1111-style prompt with known weights, for the viewer specs.
WEIGHTED = (
    "1girl, solo, (red_scarf:1.3), [blurry], smile, snow\n"
    "Negative prompt: lowres\n"
    "Steps: 20, Sampler: Euler a, CFG scale: 7, Seed: 1234, Size: 96x128, Model: e2e_model, "
    "Clip skip: 2"
)


# A ComfyUI image whose editor workflow carries an id: a workflow family
# (unnamed until a spec names it). Neutral words only.
FLOW_ID = "e2e-flow-0001"
FLOW_PROMPT = {
    "1": {
        "class_type": "CheckpointLoaderSimple",
        "inputs": {"ckpt_name": "e2e_model.safetensors"},
    },
    "2": {
        "class_type": "CLIPTextEncode",
        "inputs": {"text": "scenery, lake", "clip": ["1", 1]},
    },
    "3": {
        "class_type": "CLIPTextEncode",
        "inputs": {"text": "lowres", "clip": ["1", 1]},
    },
    "4": {
        "class_type": "EmptyLatentImage",
        "inputs": {"width": 96, "height": 128, "batch_size": 1},
    },
    "5": {
        "class_type": "KSampler",
        "inputs": {
            "seed": 7,
            "steps": 20,
            "cfg": 6.0,
            "sampler_name": "euler",
            "scheduler": "normal",
            "denoise": 1.0,
            "model": ["1", 0],
            "positive": ["2", 0],
            "negative": ["3", 0],
            "latent_image": ["4", 0],
        },
    },
    "6": {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}},
    "7": {
        "class_type": "SaveImage",
        "inputs": {"filename_prefix": "flow", "images": ["6", 0]},
    },
}


def lay_out_library() -> int:
    """The six generated SFW images (prompt metadata, one folder per
    character; furina_63 keeps a prompt escaped twice, as an edge case), a
    weighted A1111 one and a ComfyUI one with an editor workflow, plus plain
    filler. Fixed mtimes: the feed is newest first, so
    the real images lead and the filler pages after them."""
    base = time.time() - 86400
    real = sorted((REPO / "test_images").rglob("*.png"))
    if not real:
        sys.exit("test_images/ has no PNGs")
    for i, src in enumerate(real):
        dest = IMAGES / src.relative_to(REPO / "test_images")
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dest)
        t = base - i * 60
        os.utime(dest, (t, t))
    weighted = IMAGES / "weighted" / "weighted.png"
    weighted.parent.mkdir(parents=True)
    info = PngInfo()
    info.add_text("parameters", WEIGHTED)
    Image.new("RGB", (96, 128), (200, 60, 60)).save(weighted, pnginfo=info)
    t = base - 1800
    os.utime(weighted, (t, t))
    filler = IMAGES / "filler"
    filler.mkdir(parents=True)
    for i in range(FILLER):
        dest = filler / f"filler_{i:03}.png"
        shade = (i * 37) % 200 + 30
        Image.new("RGB", (96, 128), (shade, 90, 255 - shade)).save(dest)
        t = base - 3600 - i * 60
        os.utime(dest, (t, t))
    # Oldest of all, so the feed's order above is unchanged.
    flow = IMAGES / "flow" / "flow.png"
    flow.parent.mkdir(parents=True)
    info = PngInfo()
    info.add_text("prompt", json.dumps(FLOW_PROMPT))
    info.add_text("workflow", json.dumps({"id": FLOW_ID, "nodes": []}))
    Image.new("RGB", (96, 128), (60, 160, 90)).save(flow, pnginfo=info)
    t = base - 3600 - (FILLER + 1) * 60
    os.utime(flow, (t, t))
    return len(real) + 2 + FILLER


def model_cache() -> Path:
    """The tagger model is big (~360 MB): kept between runs, outside the
    wiped sandbox. Never the checkout's own cache, which `pnpm dev` may be
    using; a model already there is copied over once instead of downloaded."""
    cache = Path(os.environ.get("E2E_MODEL_CACHE_DIR") or E2E / ".models")
    cache.mkdir(parents=True, exist_ok=True)
    dev = REPO / ".cache/moire/models"
    for src in dev.glob("*_wd-*"):
        dest = cache / src.name
        if src.is_file() and not dest.exists():
            part = dest.with_name(f".{dest.name}.part")
            shutil.copyfile(src, part)
            os.replace(part, dest)
    return cache


def main() -> None:
    if not (REPO / "packages/backend/src/moire/web/index.html").is_file():
        sys.exit("No built UI: run `pnpm build` first (the backend serves it).")
    shutil.rmtree(SANDBOX, ignore_errors=True)
    HOME.mkdir(parents=True)
    # The specs read what was laid out rather than counting it themselves.
    # Where the fake ComfyUI saves: Generate's output folder in the specs.
    # The config passes the same path to both servers.
    Path(os.environ.get("E2E_COMFY_OUT") or SANDBOX / "comfy-out").mkdir(parents=True)
    manifest = {"images": lay_out_library(), "dir": str(IMAGES)}
    (SANDBOX / "manifest.json").write_text(json.dumps(manifest))
    # An empty dotenv of its own: the checkout's packages/backend/.env would
    # otherwise apply on top (config.py reads it in a checkout).
    (HOME / ".env").touch()
    env = {
        **os.environ,
        "MOIRE_HOME": str(HOME),
        "MOIRE_ENV_FILE": str(HOME / ".env"),
        "SQLITE_PATH": str(HOME / "data/moire.db"),
        "THUMB_ROOT": str(HOME / "data/thumbs"),
        "MODEL_CACHE_DIR": str(model_cache()),
        "WATCH_ENABLED_DEFAULT": "false",
        "LOG_TO_FILE": "false",
        # The fake one (fake_civitai.py); started by hand without it, nowhere.
        "CIVITAI_URL": os.environ.get("CIVITAI_URL", "http://127.0.0.1:9"),
        # No model server in the sandbox, whatever the shell has set.
        **{
            f"LLM_{k}": ""
            for k in ("PROVIDER", "BASE_URL", "MODEL", "API_KEY", "CA_BUNDLE")
        },
    }
    args = [sys.executable, "-m", "uvicorn", "moire.main:app"]
    args += ["--host", "127.0.0.1", "--port", PORT]
    os.execve(sys.executable, args, env)


if __name__ == "__main__":
    main()
