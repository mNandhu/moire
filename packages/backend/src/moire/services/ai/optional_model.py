"""A small ONNX model a part of the app can do without: the face detector, the
outline model, the character likeness model. Nothing downloads until the user
asks (setup, or Settings), and it runs on the CPU, on the onnxruntime the
tagger already uses. A module of one keeps what it makes of a picture.
"""

from __future__ import annotations

import asyncio
import gc
import os
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any

from ...core import memory
from . import settings as ai_settings
from .tagger import resolved_model_target
from .tagger_download import (
    ModelDownloadState,
    RemoteFile,
    activity_item,
    get_download_manager,
)

# A few intra-op threads run a small model as fast as all of them, and
# ORT's workers spin-wait between ops by default: with every core spinning
# the face detector took ~12 cores for the same 41 ms per image and starved
# the scan and tagger.
_THREADS = 4


def session_options(ort: Any) -> Any:
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = min(_THREADS, os.cpu_count() or 1)
    opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
    opts.add_session_config_entry("session.inter_op.allow_spinning", "0")
    return opts


def open_session(file: RemoteFile) -> Any:
    """One ``.onnx`` file, loaded."""
    import onnxruntime as ort

    return ort.InferenceSession(
        file.dst_path,
        sess_options=session_options(ort),
        providers=["CPUExecutionProvider"],
    )


class OptionalModel:
    def __init__(
        self,
        name: str,
        *,
        kind: str,
        setting: str,
        files: Callable[[str], list[RemoteFile]],
        load: Callable[[list[RemoteFile]], tuple] | None = None,
        idle_seconds: float | None = None,
    ) -> None:
        """``kind`` names its download in the activity list
        (``face_download``) and ``setting`` is the AI setting that switches it
        on. ``files`` says what to fetch into a model folder, ``load`` makes
        what :meth:`loaded` gives of them: a session of each, unless said.
        ``idle_seconds``: dropped this long after the last :meth:`in_use`."""
        self.name = name
        self.kind = kind
        self.setting = setting
        self.files = files
        self.idle_seconds = idle_seconds
        self._load = load or (lambda files: tuple(open_session(f) for f in files))
        self._lock = threading.Lock()
        #: The folder it was loaded from, and what was.
        self._loaded: tuple[str, tuple] | None = None
        self._idle: asyncio.TimerHandle | None = None

    # -- its files -------------------------------------------------------------

    async def cache_dir(self) -> str:
        return resolved_model_target(await ai_settings.get_ai_settings())[1]

    def downloaded(self, cache_dir: str) -> bool:
        return all(f.there() for f in self.files(cache_dir))

    async def enabled(self) -> bool:
        return bool((await ai_settings.get_ai_settings()).get(self.setting))

    async def ready(self) -> bool:
        """Whether it is used: switched on and on disk."""
        return await self.enabled() and self.downloaded(await self.cache_dir())

    async def start_download(
        self, on_done: Callable[[], None] | None = None
    ) -> ModelDownloadState:
        folder = await self.cache_dir()
        return await get_download_manager().start(
            model_repo=self.name,
            cache_dir=folder,
            files=self.files(folder),
            kind=self.kind,
            on_done=on_done,
        )

    async def cancel_download(self) -> bool:
        return await get_download_manager().cancel(
            model_repo=self.name, cache_dir=await self.cache_dir()
        )

    def download_state(self, cache_dir: str) -> dict[str, Any]:
        return (
            get_download_manager()
            .get_state(model_repo=self.name, cache_dir=cache_dir)
            .as_dict()
        )

    async def status(self) -> dict[str, Any]:
        """Switched on, downloaded, and the download's progress."""
        cache_dir = await self.cache_dir()
        return {
            "model": self.name,
            "enabled": await self.enabled(),
            "downloaded": self.downloaded(cache_dir),
            "download": self.download_state(cache_dir),
        }

    def activity_items(self, cache_dir: str) -> list[dict[str, Any]]:
        """Its download as an activity-list item, while it runs."""
        key = self.kind.replace("_", "-")
        item = activity_item(key, self.kind, self.download_state(cache_dir))
        return [item] if item else []

    # -- in memory -------------------------------------------------------------

    def loaded(self, cache_dir: str) -> tuple:
        """The model, loaded once. Blocking."""
        with self._lock:
            if self._loaded is None or self._loaded[0] != cache_dir:
                self._loaded = (cache_dir, self._load(self.files(cache_dir)))
            return self._loaded[1]

    def unload(self) -> None:
        """Drop it and give its host memory back."""
        with self._lock:
            if self._loaded is None:
                return
            self._loaded = None
        gc.collect()
        memory.trim()

    @contextmanager
    def in_use(self) -> Iterator[None]:
        """Kept loaded inside, and dropped once idle after."""
        self._keep()
        try:
            yield
        finally:
            self._keep()
            if self.idle_seconds is not None:
                loop = asyncio.get_running_loop()
                self._idle = loop.call_later(
                    self.idle_seconds, lambda: loop.run_in_executor(None, self.unload)
                )

    def _keep(self) -> None:
        """Call off the unload that waits for it to sit idle."""
        if self._idle is not None:
            self._idle.cancel()
            self._idle = None

    def reset_for_tests(self) -> None:
        """A timer belongs to the event loop that first used it."""
        self._keep()
        self._loaded = None
