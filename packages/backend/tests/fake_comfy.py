"""A fake ComfyUI for tests: REST via ``httpx.MockTransport``, events via a
scripted websocket the test pushes into.

``FakeComfy.run(prompt_id)`` plays a prompt through to success: it emits the
websocket events and records the history entry with ``images`` outputs, the
way ComfyUI does once a SaveImage node finishes.
"""

from __future__ import annotations

import asyncio
import json
import re
from typing import Any

import httpx


class FakeComfy:
    def __init__(self) -> None:
        self.up = True
        self.checkpoints = ["illustriousXL_v01.safetensors", "sdxl/pony_v6.safetensors"]
        self.loras = ["styles/flat_color_xl.safetensors", "chars/hu_tao_v2.safetensors"]
        self.embedding_names = ["easynegative", "pos/aesthetic"]
        self.prompts: dict[str, dict[str, Any]] = {}  # prompt_id -> graph
        self.extras: dict[str, Any] = {}  # prompt_id -> extra_data sent
        self.order: list[str] = []
        self.history: dict[str, dict[str, Any]] = {}
        self.pending: list[str] = []
        self.running: list[str] = []
        # An older ComfyUI names every prompt itself.
        self.old = False
        self.reject_next: dict[str, Any] | None = None
        self.interrupted: list[Any] = []
        self.deleted: list[str] = []
        self.headers_seen: list[dict[str, str]] = []
        self.uploads: list[bytes] = []
        self.inputs: set[str] = set()  # names in its input folder
        self.upload_status = 200
        self._n = 0
        self.ws_queue: asyncio.Queue[str | None] = asyncio.Queue()

    # -- REST ----------------------------------------------------------------

    def transport(self, latency: float = 0.0) -> httpx.MockTransport:
        """``latency`` makes every call yield to the event loop, so a running
        poll loop and API calls interleave the way they do for real."""
        if not latency:
            return httpx.MockTransport(self._handle)

        async def slow(request: httpx.Request) -> httpx.Response:
            await asyncio.sleep(latency)
            return self._handle(request)

        return httpx.MockTransport(slow)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.headers_seen.append(dict(request.headers))
        if not self.up:
            raise httpx.ConnectError("connection refused", request=request)
        path = request.url.path
        if path == "/system_stats":
            return httpx.Response(
                200, json={"system": {"comfyui_version": "0.3.0"}, "devices": []}
            )
        if path == "/object_info/CheckpointLoaderSimple":
            return httpx.Response(
                200,
                json={
                    "CheckpointLoaderSimple": {
                        "input": {"required": {"ckpt_name": [self.checkpoints]}}
                    }
                },
            )
        if path == "/object_info/LoraLoader":
            return httpx.Response(
                200,
                json={
                    "LoraLoader": {"input": {"required": {"lora_name": [self.loras]}}}
                },
            )
        if path == "/object_info/UNETLoader":
            names = [["flow_base.safetensors"], {}]
            return httpx.Response(
                200, json={"UNETLoader": {"input": {"required": {"unet_name": names}}}}
            )
        if path == "/object_info/KSampler":
            return httpx.Response(
                200,
                json={
                    "KSampler": {
                        "input": {
                            "required": {
                                "sampler_name": [
                                    ["euler", "euler_ancestral", "dpmpp_2m"]
                                ],
                                "scheduler": [["normal", "karras"]],
                            }
                        }
                    }
                },
            )
        if path == "/embeddings":
            return httpx.Response(200, json=self.embedding_names)
        if path == "/prompt" and request.method == "POST":
            if self.reject_next is not None:
                body, self.reject_next = self.reject_next, None
                return httpx.Response(400, json=body)
            sent = json.loads(request.content)
            graph = sent["prompt"]
            self._n += 1
            pid = f"p{self._n}"
            if not self.old:
                pid = sent.get("prompt_id") or pid
            self.prompts[pid] = graph
            self.extras[pid] = sent.get("extra_data")
            self.order.append(pid)
            self.pending.append(pid)
            return httpx.Response(
                200, json={"prompt_id": pid, "number": self._n, "node_errors": {}}
            )
        if path == "/history":
            return httpx.Response(200, json={p: self._past(p) for p in self.history})
        if path.startswith("/history/"):
            pid = path.rsplit("/", 1)[-1]
            return httpx.Response(
                200, json={pid: self._past(pid)} if pid in self.history else {}
            )
        if path == "/queue" and request.method == "GET":
            return httpx.Response(
                200,
                json={
                    "queue_running": [self._item(p) for p in self.running],
                    "queue_pending": [self._item(p) for p in self.pending],
                },
            )
        if path == "/queue" and request.method == "POST":
            ids = json.loads(request.content).get("delete") or []
            self.deleted.extend(ids)
            self.pending = [p for p in self.pending if p not in ids]
            return httpx.Response(200)
        if path == "/view":
            name = request.url.params.get("filename", "")
            if request.url.params.get("type") == "input":
                return httpx.Response(200 if name in self.inputs else 404)
            return httpx.Response(200, content=b"PNG:" + name.encode())
        if path == "/upload/image":
            if self.upload_status != 200:
                return httpx.Response(self.upload_status)
            self.uploads.append(request.content)
            name = re.search(rb'filename="([^"]+)"', request.content)
            self.inputs.add(name[1].decode())
            return httpx.Response(
                200,
                json={"name": name[1].decode(), "subfolder": "moire", "type": "input"},
            )
        if path == "/interrupt":
            self.interrupted.append(
                json.loads(request.content or b"{}").get("prompt_id")
            )
            return httpx.Response(200)
        return httpx.Response(404)

    def _item(self, pid: str) -> list[Any]:
        """A prompt as ComfyUI's queue holds it, and its history after."""
        return [0, pid, {}, self.extras.get(pid) or {}, []]

    def _past(self, pid: str) -> dict[str, Any]:
        return {"prompt": self._item(pid), **self.history[pid]}

    # -- scripted prompt lifecycle --------------------------------------------

    def push(self, type_: str, data: dict[str, Any]) -> None:
        self.ws_queue.put_nowait(json.dumps({"type": type_, "data": data}))

    def start(self, pid: str) -> None:
        if pid in self.pending:
            self.pending.remove(pid)
        self.running.append(pid)
        self.push("execution_start", {"prompt_id": pid})
        self.push("progress", {"prompt_id": pid, "node": "3", "value": 1, "max": 4})

    def finish(
        self,
        pid: str,
        *,
        images: int | None = None,
        prefix: str = "moire/gen",
        seconds: float = 12.5,
        cached: list[str] | None = None,
    ) -> list[str]:
        """Complete ``pid`` with ``images`` outputs (default: the graph's
        batch_size), having run ``seconds``; ``cached`` lists the nodes
        ComfyUI reused (as its ``execution_cached`` message). Returns the
        output paths relative to the output folder."""
        if pid in self.pending:
            self.start(pid)
        if pid in self.running:
            self.running.remove(pid)
        graph = self.prompts[pid]
        if images is None:
            latent = next(
                (n for n in graph.values() if n["class_type"] == "EmptyLatentImage"),
                None,
            )
            images = int(latent["inputs"]["batch_size"]) if latent else 1
        sub, _, stem = prefix.rpartition("/")
        files = [
            {
                "filename": f"{stem}_{pid}_{i:05}_.png",
                "subfolder": sub,
                "type": "output",
            }
            for i in range(images)
        ]
        self.history[pid] = {
            "outputs": {"9": {"images": files}} if files else {},
            "status": {
                "status_str": "success",
                "completed": True,
                "messages": [
                    ["execution_start", {"prompt_id": pid, "timestamp": 1_000_000}],
                    *(
                        [["execution_cached", {"prompt_id": pid, "nodes": cached}]]
                        if cached is not None
                        else []
                    ),
                    [
                        "execution_success",
                        {
                            "prompt_id": pid,
                            "timestamp": 1_000_000 + int(seconds * 1000),
                        },
                    ],
                ],
            },
        }
        self.push(
            "executed", {"prompt_id": pid, "node": "9", "output": {"images": files}}
        )
        self.push("execution_success", {"prompt_id": pid})
        self.push(
            "status",
            {
                "status": {
                    "exec_info": {
                        "queue_remaining": len(self.pending) + len(self.running)
                    }
                }
            },
        )
        return [
            f"{f['subfolder']}/{f['filename']}" if f["subfolder"] else f["filename"]
            for f in files
        ]

    def fail(self, pid: str, message: str = "CUDA out of memory") -> None:
        if pid in self.pending:
            self.start(pid)
        if pid in self.running:
            self.running.remove(pid)
        data = {
            "prompt_id": pid,
            "node_id": "3",
            "node_type": "KSampler",
            "exception_type": "torch.OutOfMemoryError",
            "exception_message": message,
            "traceback": [],
        }
        self.history[pid] = {
            "outputs": {},
            "status": {
                "status_str": "error",
                "completed": False,
                "messages": [["execution_error", data]],
            },
        }
        self.push("execution_error", data)

    # -- websocket -------------------------------------------------------------

    def connect(self, url: str, additional_headers: Any = None):
        fake = self

        class _WS:
            def __aiter__(self):
                return self

            async def __anext__(self):
                msg = await fake.ws_queue.get()
                if msg is None:
                    raise StopAsyncIteration
                return msg

        class _Connect:
            def __aiter__(self):
                self._done = False
                return self

            async def __anext__(self):
                while not fake.up:
                    await asyncio.sleep(0.01)
                if self._done:
                    # A closed fake socket stays closed until the test reopens it.
                    await asyncio.sleep(3600)
                self._done = True
                return _WS()

        return _Connect()
