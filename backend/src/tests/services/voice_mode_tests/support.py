"""Scripted fakes shared by the Voice Mode session tests."""

import asyncio
import json as _json
from types import SimpleNamespace

import numpy as np


class FakeClock:
    def __init__(self, now=1000.0):
        self.now = now

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


class FakeWebSocket:
    def __init__(self):
        self.sent_json = []
        self.sent_bytes = []
        self.closed_code = None
        self.fail_sends = False
        self.incoming = asyncio.Queue()

    async def send_json(self, payload):
        if self.fail_sends:
            raise RuntimeError("socket closed")
        self.sent_json.append(payload)

    async def send_bytes(self, data):
        if self.fail_sends:
            raise RuntimeError("socket closed")
        self.sent_bytes.append(data)

    async def close(self, code=1000):
        self.closed_code = code

    async def receive(self):
        return await self.incoming.get()

    def push_text(self, payload):
        self.incoming.put_nowait({"type": "websocket.receive", "text": payload if isinstance(payload, str) else _json.dumps(payload)})

    def push_bytes(self, data):
        self.incoming.put_nowait({"type": "websocket.receive", "bytes": data})

    def push_disconnect(self):
        self.incoming.put_nowait({"type": "websocket.disconnect"})

    def types(self):
        return [message.get("type") for message in self.sent_json]


class FakeTTS:
    async def synthesize_pcm16(self, sentence, voice, rate):
        return b"\x01\x00" * 1200


class FakeRecognizer:
    def __init__(self):
        self.script = []
        self.available = (True, None)
        self.local_available = (True, None)
        self.transcribe_local_only = []
        self.availability_calls = []
        self.warmed_up = 0

    def availability(self, local_only=False):
        self.availability_calls.append(local_only)
        return self.local_available if local_only else self.available

    async def warm_up(self):
        self.warmed_up += 1

    async def transcribe(self, audio, local_only=False):
        self.transcribe_local_only.append(local_only)
        if not self.script:
            return ""
        item = self.script.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


class FakeGate:
    def __init__(self):
        self.enrolled = False
        self.scores = []
        self.embeddings = []
        self.saved = None

    def is_enrolled(self):
        return self.enrolled

    def score(self, audio):
        return self.scores.pop(0) if self.scores else 0.9

    def embed(self, audio):
        return np.ones(4, dtype=np.float32)

    def save_profile(self, embeddings, seconds):
        self.saved = (len(embeddings), seconds)
        self.enrolled = True


class FakeClassifier:
    """Scripted listening check. Each call pops the next verdict, and the default is that the speech is meant for Basil."""

    def __init__(self):
        self.verdicts = []
        self.calls = []

    async def is_addressed(self, utterance, model, *, assistant_speaking, recent_exchange):
        self.calls.append(SimpleNamespace(utterance=utterance, model=model, assistant_speaking=assistant_speaking, recent_exchange=recent_exchange))
        if self.verdicts:
            return self.verdicts.pop(0)
        return True


class FakeRecapGenerator:
    def __init__(self):
        self.calls = []

    async def generate(self, task, sections, model):
        from api.services.voice_mode.recap import Recap

        self.calls.append(SimpleNamespace(task=task, sections=sections, model=model))
        title = getattr(task, "title", None) or "a task"
        return Recap(title=title, spoken_text=f"{title} is summarized.", options=["Share it"], detail_excerpt="")


class FakeSegmenter:
    def __init__(self):
        self.in_speech = False
        self.audio_clock_seconds = 0.0
        self.next_segments = []
        self.resets = 0

    def feed(self, pcm):
        self.audio_clock_seconds += len(pcm) / 16000
        produced, self.next_segments = self.next_segments, []
        return produced

    def reset(self):
        self.resets += 1


class FakeWakeListener:
    def __init__(self):
        self.available = True
        self.fire_next = False
        self.resets = 0

    def feed(self, pcm):
        fired, self.fire_next = self.fire_next, False
        return fired

    def reset(self):
        self.resets += 1


class FakeWakeService:
    def __init__(self):
        self.calls = []

    def hold_for_voice_mode(self):
        self.calls.append("hold")

    def release_voice_mode_hold(self):
        self.calls.append("release")


class FakeKnowledge:
    def __init__(self):
        self.tasks = {}
        self.callbacks = []
        self.archived = []
        self.agent_task_service = self

    def register_agent_task_callback(self, callback):
        self.callbacks.append(callback)

    def unregister_agent_task_callback(self, callback):
        self.callbacks.remove(callback)

    async def search_agent_tasks(self, limit):
        return list(self.tasks.values())[:limit]

    async def list_recent_agent_task_summaries(self, limit=50, offset=0, status_filter=None, archived=None, filters=None):
        if getattr(self, "summaries_error", None) is not None:
            raise self.summaries_error
        return [
            {
                "id": task.id, "title": task.title, "original_prompt": task.original_prompt, "result_preview": task.result,
                "status": task.status, "timestamp": getattr(task, "timestamp", None),
            }
            for task in list(self.tasks.values())[:limit]
        ]

    async def get_agent_task(self, task_id):
        return self.tasks.get(task_id)


def make_task(task_id, *, title=None, status="completed", origin_type=None, request="do the thing", result="Done.", timestamp=None):
    return SimpleNamespace(
        id=task_id, title=title or f"Task {task_id}", status=status, origin_type=origin_type,
        transcribed_prompt=request, original_prompt=request, result=result, timestamp=timestamp,
    )


def make_segment(start=0.0, seconds=2.0):
    from api.services.voice_mode.speech_segmenter import SpeechSegment

    return SpeechSegment(audio=np.zeros(int(16000 * seconds), dtype=np.float32), start_seconds=start, end_seconds=start + seconds, speech_seconds=seconds)
