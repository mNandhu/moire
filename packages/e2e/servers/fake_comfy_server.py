import asyncio
import json
import os
import itertools
import time
from fake_civitai import router as civitai
from fastapi import FastAPI, Request, Response, WebSocket
from PIL import Image
from PIL.PngImagePlugin import PngInfo

OUT = os.environ.get("FAKE_COMFY_OUT", "out")
app = FastAPI()
app.include_router(civitai, prefix="/civitai")
hist, pending, running = {}, [], []
# The loop only holds tasks weakly: keep each run alive until it finishes.
tasks: set[asyncio.Task] = set()
n = itertools.count(1)
# Seconds each prompt runs; POST /fake/run?seconds=N changes it.
RUN = {"seconds": float(os.environ.get("FAKE_COMFY_RUN", "0.5"))}


# Prompts still to fail; POST /fake/fail?count=N makes the next N fail.
FAIL = {"count": 0}


@app.post("/fake/fail")
def set_fail(count: int):
    FAIL["count"] = count
    return FAIL


@app.post("/fake/run")
def set_run(seconds: float):
    RUN["seconds"] = seconds
    return RUN


@app.get("/system_stats")
def stats():
    return {"system": {"comfyui_version": "fake"}, "devices": []}


@app.get("/object_info/{cls}")
def info(cls: str):
    if cls == "CheckpointLoaderSimple":
        return {
            cls: {
                "input": {
                    # The first is the one a new prompt starts on.
                    "required": {
                        "ckpt_name": [
                            [
                                "illustriousXL_v01.safetensors",
                                "SDXL/hazel_mix_v2.safetensors",
                                "wild_anima_v1.safetensors",
                            ]
                        ]
                    }
                }
            }
        }
    if cls == "KSampler":
        return {
            cls: {
                "input": {
                    "required": {
                        "sampler_name": [["euler", "euler_ancestral", "dpmpp_2m"]],
                        "scheduler": [["normal", "karras"]],
                    }
                }
            }
        }
    return {
        cls: {
            "input": {
                "required": {
                    "lora_name": [
                        ["styles/flat_color_xl.safetensors", "ink_wash.safetensors"]
                    ]
                }
            }
        }
    }


@app.get("/view_metadata/{folder}")
def metadata(folder: str, filename: str):
    # Only its header says what the ink LoRA is for.
    if filename == "ink_wash.safetensors":
        return {"modelspec.architecture": "anima-preview/lora"}
    return Response(status_code=404)


@app.get("/embeddings")
def emb():
    return ["easynegative"]


async def run(pid, graph, fail=False):
    await asyncio.sleep(0.5)
    pending.remove(pid)
    running.append(pid)
    began = time.time() * 1000
    await asyncio.sleep(RUN["seconds"])
    if fail:
        running.remove(pid)
        hist[pid] = {
            "outputs": {},
            "status": {
                "status_str": "error",
                "completed": False,
                "messages": [
                    [
                        "execution_error",
                        {
                            "prompt_id": pid,
                            "node_id": "3",
                            "node_type": "KSampler",
                            "exception_type": "RuntimeError",
                            "exception_message": "fake failure",
                        },
                    ]
                ],
            },
        }
        return
    # Any graph: the first node with a literal size, else a small square; any saver.
    lat = next(
        (
            v["inputs"]
            for v in graph.values()
            if isinstance(v["inputs"].get("width"), int)
        ),
        {"width": 512, "height": 512, "batch_size": 1},
    )
    lat = {
        **lat,
        "batch_size": lat.get("batch_size")
        if isinstance(lat.get("batch_size"), int)
        else 1,
    }
    saver = next(
        v
        for v in graph.values()
        if "save" in v["class_type"].lower()
        and "preview" not in v["class_type"].lower()
    )
    save = saver["inputs"].get("filename_prefix")
    save = save if isinstance(save, str) else "fake/out"
    sub, _, stem = save.rpartition("/")
    os.makedirs(os.path.join(OUT, sub), exist_ok=True)
    files = []
    # Like ComfyUI, the graph rides along in the PNG, so Moiré reads the
    # prompt back (and groups same-prompt runs) the way it does a real output.
    info = PngInfo()
    info.add_text("prompt", json.dumps(graph))
    for i in range(int(lat["batch_size"])):
        fn = f"{stem}_{pid}_{i:05}_.png"
        Image.new(
            "RGB", (lat["width"] // 8, lat["height"] // 8), (40 * i % 255, 90, 160)
        ).save(os.path.join(OUT, sub, fn), pnginfo=info)
        files.append({"filename": fn, "subfolder": sub, "type": "output"})
    running.remove(pid)
    hist[pid] = {
        "outputs": {"9": {"images": files}},
        "status": {
            "status_str": "success",
            "completed": True,
            "messages": [
                ["execution_start", {"prompt_id": pid, "timestamp": began}],
                [
                    "execution_success",
                    {"prompt_id": pid, "timestamp": time.time() * 1000},
                ],
            ],
        },
    }


@app.post("/prompt")
async def prompt(req: Request):
    body = await req.json()
    pid = f"p{next(n)}"
    pending.append(pid)
    fail = FAIL["count"] > 0
    if fail:
        FAIL["count"] -= 1
    task = asyncio.create_task(run(pid, body["prompt"], fail))
    tasks.add(task)
    task.add_done_callback(tasks.discard)
    return {"prompt_id": pid, "number": 1, "node_errors": {}}


@app.get("/history/{pid}")
def history(pid: str):
    return {pid: hist[pid]} if pid in hist else {}


@app.get("/queue")
def queue():
    return {
        "queue_running": [[0, p, {}, {}, []] for p in running],
        "queue_pending": [[0, p, {}, {}, []] for p in pending],
    }


@app.post("/interrupt")
def interrupt():
    return {}


@app.websocket("/ws")
async def ws(w: WebSocket):
    await w.accept()
    while True:
        await asyncio.sleep(1)
        await w.send_json(
            {
                "type": "status",
                "data": {
                    "status": {
                        "exec_info": {"queue_remaining": len(pending) + len(running)}
                    }
                },
            }
        )
