"""Async facade over the blocking Kokoro engine: one worker thread, one lock, load on demand, unload on request."""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from typing import Callable, Optional

from .kokoro_engine import KokoroEngine, KokoroOnnxEngine, create_kokoro_engine, to_pcm16


class TextToSpeech:
    def __init__(
        self,
        engine_factory: Callable[[], KokoroEngine | KokoroOnnxEngine] = create_kokoro_engine,
    ) -> None:
        self._engine = engine_factory()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="voice-tts")
        self._lock = asyncio.Lock()

    async def synthesize_pcm16(self, text: str, voice: str, speed: float) -> bytes:
        """Return 24 kHz mono Int16 little-endian bytes for one sentence. Empty bytes mean nothing was speakable."""
        async with self._lock:
            loop = asyncio.get_running_loop()
            audio = await loop.run_in_executor(self._executor, self._engine.synthesize, text, voice, speed)
        return to_pcm16(audio) if audio.size else b""

    async def unload(self) -> None:
        async with self._lock:
            loop = asyncio.get_running_loop()
            await loop.run_in_executor(self._executor, self._engine.unload)

    def shutdown(self) -> None:
        self._executor.shutdown(wait=False)
