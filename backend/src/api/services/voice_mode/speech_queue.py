"""Plays queued text as sentence-pipelined speech through the client, with interruption and polite timing for proactive items."""

from __future__ import annotations

import asyncio
import struct
import time
from collections import deque
from dataclasses import dataclass
from typing import Awaitable, Callable, Optional

from .speech_text import normalize_for_speech, split_sentences

CHUNK_BYTES = 9600
BYTES_PER_SECOND = 48000
QUIET_BEFORE_PROACTIVE_SECONDS = 1.5
PROACTIVE_EXPIRY_SECONDS = 900.0
PLAYBACK_IDLE_GRACE_SECONDS = 5.0
AUDIO_TAG = b"\x02"

PRIORITY_REPLY = 0
PRIORITY_PROACTIVE = 1


@dataclass
class SpeechItem:
    speech_id: int
    text: str
    priority: int
    expires_at: Optional[float]


class SpeechQueue:
    def __init__(
        self,
        *,
        synthesize: Callable[[str, str, float], Awaitable[bytes]],
        send_json: Callable[[dict], Awaitable[None]],
        send_bytes: Callable[[bytes], Awaitable[None]],
        voice_and_rate: Callable[[], tuple[str, float]],
        remember: Callable[[str], None],
        user_quiet_seconds: Callable[[], float],
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._synthesize = synthesize
        self._send_json = send_json
        self._send_bytes = send_bytes
        self._voice_and_rate = voice_and_rate
        self._remember = remember
        self._user_quiet_seconds = user_quiet_seconds
        self._clock = clock
        self._items: deque[SpeechItem] = deque()
        self._wake = asyncio.Event()
        self._worker: Optional[asyncio.Task] = None
        self._current: Optional[asyncio.Task] = None
        self._idle_events: dict[int, asyncio.Event] = {}
        self._next_id = 1
        self._speaking = False
        self._producing_done = False
        self._prefetched: dict[int, tuple[str, str, float, asyncio.Task]] = {}

    @property
    def is_speaking(self) -> bool:
        return self._speaking

    @property
    def has_pending(self) -> bool:
        return bool(self._items) or self._speaking

    def start(self) -> None:
        if self._worker is None:
            self._worker = asyncio.get_running_loop().create_task(self._run())

    async def close(self) -> None:
        current = self._current
        await self.interrupt(notify=False)
        if self._worker is not None:
            self._worker.cancel()
            await asyncio.gather(self._worker, return_exceptions=True)
            self._worker = None
        if current is not None:
            await asyncio.gather(current, return_exceptions=True)

    def enqueue(self, text: str, *, priority: int = PRIORITY_REPLY) -> int:
        speech_id = self._next_id
        self._next_id += 1
        expires_at = self._clock() + PROACTIVE_EXPIRY_SECONDS if priority >= PRIORITY_PROACTIVE else None
        item = SpeechItem(speech_id, text, priority, expires_at)
        if priority == PRIORITY_REPLY:
            position = next((index for index, queued in enumerate(self._items) if queued.priority >= PRIORITY_PROACTIVE), len(self._items))
            self._items.insert(position, item)
        else:
            self._items.append(item)
        self._wake.set()
        if self._speaking and self._producing_done:
            self._prefetch_next()
        return speech_id

    def on_playback_idle(self, speech_id: int) -> None:
        event = self._idle_events.get(speech_id)
        if event is not None:
            event.set()

    async def interrupt(self, *, notify: bool = True) -> None:
        """Stop the current item, drop everything queued, and tell the client to flush its player."""
        self._items.clear()
        self._cancel_prefetches()
        current = self._current
        if current is not None and not current.done():
            current.cancel()
        for event in self._idle_events.values():
            event.set()
        if notify:
            await self._send_json({"type": "stop_playback"})

    async def _run(self) -> None:
        while True:
            while not self._items:
                self._wake.clear()
                await self._wake.wait()
            item = self._items.popleft()
            if item.expires_at is not None and self._clock() > item.expires_at:
                self._drop_prefetch(item.speech_id)
                continue
            if item.priority >= PRIORITY_PROACTIVE and not await self._wait_for_quiet(item):
                continue
            self._speaking = True
            self._producing_done = False
            self._current = asyncio.get_running_loop().create_task(self._play(item))
            try:
                await asyncio.wait({self._current})
            finally:
                self._speaking = False
                self._current = None

    async def _wait_for_quiet(self, item: SpeechItem) -> bool:
        while self._user_quiet_seconds() < QUIET_BEFORE_PROACTIVE_SECONDS:
            if item.expires_at is not None and self._clock() > item.expires_at:
                return False
            await asyncio.sleep(0.25)
        return True

    def _prefetch_next(self) -> None:
        """Start synthesizing the first sentence of the next queued reply so it can follow the current audio without a gap."""
        if not self._items:
            return
        upcoming = self._items[0]
        if upcoming.priority != PRIORITY_REPLY or upcoming.speech_id in self._prefetched:
            return
        sentences = split_sentences(normalize_for_speech(upcoming.text))
        if not sentences:
            return
        voice, rate = self._voice_and_rate()
        task = asyncio.get_running_loop().create_task(self._synthesize(sentences[0], voice, rate))
        task.add_done_callback(lambda finished: finished.cancelled() or finished.exception())
        self._prefetched[upcoming.speech_id] = (sentences[0], voice, rate, task)

    def _drop_prefetch(self, speech_id: int) -> None:
        entry = self._prefetched.pop(speech_id, None)
        if entry is not None:
            entry[3].cancel()

    def _cancel_prefetches(self) -> None:
        for speech_id in list(self._prefetched):
            self._drop_prefetch(speech_id)

    async def _first_pcm(self, item: SpeechItem, sentence: str, voice: str, rate: float) -> bytes:
        """Use the prefetched audio for an item's first sentence when it matches, and synthesize normally when it does not or failed."""
        entry = self._prefetched.pop(item.speech_id, None)
        if entry is not None:
            cached_sentence, cached_voice, cached_rate, task = entry
            if (cached_sentence, cached_voice, cached_rate) == (sentence, voice, rate):
                try:
                    return await asyncio.shield(task)
                except asyncio.CancelledError:
                    if not task.cancelled():
                        task.cancel()
                        raise
                except Exception:
                    pass
            else:
                task.cancel()
        return await self._synthesize(sentence, voice, rate)

    async def _play(self, item: SpeechItem) -> None:
        plain = normalize_for_speech(item.text)
        sentences = split_sentences(plain)
        if not sentences:
            self._drop_prefetch(item.speech_id)
            return
        voice, rate = self._voice_and_rate()
        idle = asyncio.Event()
        self._idle_events[item.speech_id] = idle
        pcm_queue: asyncio.Queue[Optional[bytes]] = asyncio.Queue(maxsize=2)

        async def produce() -> None:
            try:
                for index, sentence in enumerate(sentences):
                    pcm = await (self._first_pcm(item, sentence, voice, rate) if index == 0 else self._synthesize(sentence, voice, rate))
                    await pcm_queue.put(pcm)
                self._producing_done = True
                self._prefetch_next()
            finally:
                await pcm_queue.put(None)

        producer = asyncio.get_running_loop().create_task(produce())
        total_bytes = 0
        try:
            self._remember(plain)
            await self._send_json({"type": "speech_start", "speech_id": item.speech_id, "text": plain})
            header = AUDIO_TAG + struct.pack("<I", item.speech_id)
            while True:
                pcm = await pcm_queue.get()
                if pcm is None:
                    break
                if not pcm:
                    continue
                total_bytes += len(pcm)
                for offset in range(0, len(pcm), CHUNK_BYTES):
                    await self._send_bytes(header + pcm[offset : offset + CHUNK_BYTES])
            await self._send_json({"type": "speech_end", "speech_id": item.speech_id})
            try:
                await asyncio.wait_for(idle.wait(), timeout=total_bytes / BYTES_PER_SECOND + PLAYBACK_IDLE_GRACE_SECONDS)
            except asyncio.TimeoutError:
                pass
        finally:
            producer.cancel()
            await asyncio.gather(producer, return_exceptions=True)
            self._drop_prefetch(item.speech_id)
            self._idle_events.pop(item.speech_id, None)
