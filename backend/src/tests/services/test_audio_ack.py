"""The native client keeps unacknowledged audio and replays it after a reconnect, so the acknowledgment must be exact, opt-in, and quiet."""

import asyncio
import json
import uuid
import wave
from pathlib import Path
from types import SimpleNamespace

import pytest

from api.services.live_transcription.audio_ack import (
    AUDIO_ACK_TYPE,
    AudioAcknowledger,
    audio_ack_requested,
)
from api.services.live_transcription.live_stream_session import LiveStreamSession
from api.services.live_transcription.whisper_live_service import WhisperLiveService
from api.services.meetings import meeting_search_indexer


class FakeClock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


def make_session(durable: int = 0):
    return SimpleNamespace(durable_audio_bytes=durable)


def run(coroutine):
    return asyncio.run(coroutine)


def test_opt_in_is_explicit() -> None:
    assert audio_ack_requested({"audio_ack": "true"}) is True
    assert audio_ack_requested({"audio_ack": "TRUE"}) is True
    assert audio_ack_requested({"audio_ack": "false"}) is False
    assert audio_ack_requested({"audio_ack": ""}) is False
    assert audio_ack_requested({}) is False


def test_sends_the_durable_count_when_it_has_moved() -> None:
    sent = []

    async def send_json(payload):
        sent.append(payload)

    session = make_session(64000)
    acknowledger = AudioAcknowledger(session, send_json, clock=FakeClock())

    assert run(acknowledger.maybe_send()) is True
    assert sent == [{"type": AUDIO_ACK_TYPE, "bytes_received": 64000}]


def test_does_not_repeat_an_unchanged_count_or_send_inside_the_interval() -> None:
    sent = []
    clock = FakeClock()

    async def send_json(payload):
        sent.append(payload["bytes_received"])

    session = make_session(32000)
    acknowledger = AudioAcknowledger(session, send_json, interval_seconds=1.0, clock=clock)

    async def scenario():
        assert await acknowledger.maybe_send() is True
        session.durable_audio_bytes = 64000
        clock.now += 0.5
        assert await acknowledger.maybe_send() is False  # inside the interval
        clock.now += 0.6
        assert await acknowledger.maybe_send() is True  # interval passed and the count moved
        clock.now += 5.0
        assert await acknowledger.maybe_send() is False  # count unchanged, so stay quiet during silence

    run(scenario())
    assert sent == [32000, 64000]


def test_nothing_is_sent_before_any_audio_is_durable() -> None:
    sent = []

    async def send_json(payload):
        sent.append(payload)

    acknowledger = AudioAcknowledger(make_session(0), send_json, clock=FakeClock())

    assert run(acknowledger.maybe_send()) is False
    assert sent == []


def test_a_closed_socket_is_not_an_error_and_is_retried_next_time() -> None:
    calls = []
    clock = FakeClock()

    async def send_json(payload):
        calls.append(payload)
        if len(calls) == 1:
            raise RuntimeError("socket closed")

    acknowledger = AudioAcknowledger(make_session(100), send_json, interval_seconds=1.0, clock=clock)

    async def scenario():
        assert await acknowledger.maybe_send() is False
        assert await acknowledger.maybe_send() is True

    run(scenario())
    assert len(calls) == 2


def test_durable_bytes_exclude_audio_the_live_processor_has_not_recorded() -> None:
    session = LiveStreamSession.__new__(LiveStreamSession)
    session.bytes_received = 96000
    session._pending_byte = b""
    session.processor = SimpleNamespace(pcm_buffer=bytearray(b"\x00" * 32000))

    assert session.durable_audio_bytes == 64000


def test_durable_bytes_exclude_a_dangling_odd_byte_in_record_only_mode() -> None:
    session = LiveStreamSession.__new__(LiveStreamSession)
    session.bytes_received = 6401
    session._pending_byte = b"\x01"
    session.processor = None

    assert session.durable_audio_bytes == 6400


def test_durable_bytes_never_go_negative() -> None:
    session = LiveStreamSession.__new__(LiveStreamSession)
    session.bytes_received = 10
    session._pending_byte = b""
    session.processor = SimpleNamespace(pcm_buffer=bytearray(b"\x00" * 50))

    assert session.durable_audio_bytes == 0


class FakeWebSocket:
    def __init__(self, params, messages) -> None:
        self.query_params = params
        self._messages = list(messages)
        self.sent = []

    async def accept(self) -> None:
        return None

    async def receive(self):
        if self._messages:
            return self._messages.pop(0)
        return {"type": "websocket.disconnect"}

    async def send_json(self, payload) -> None:
        self.sent.append(payload)

    async def close(self, code: int = 1000, reason=None) -> None:
        return None


@pytest.fixture
def isolated_home(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(meeting_search_indexer, "reindex", lambda meeting_id: None)
    return tmp_path


def record_only_params(extra=None):
    params = {
        "client": "native",
        "live_transcription": "false",
        "meeting_id": f"ack-{uuid.uuid4()}",
        "meeting_name": "Ack test",
    }
    params.update(extra or {})
    return params


def socket_messages():
    return [
        {"type": "websocket.receive", "text": json.dumps({"type": "native_stream_timing", "stream_offset_seconds": 0.0})},
        {"type": "websocket.receive", "bytes": b"\x01\x00" * 3200},
        {"type": "websocket.receive", "bytes": b"\x02\x00" * 3200},
    ]


def test_socket_acknowledges_recorded_audio_when_the_client_opts_in(isolated_home) -> None:
    params = record_only_params({"audio_ack": "true"})
    websocket = FakeWebSocket(params, socket_messages())

    asyncio.run(WhisperLiveService()._handle_websocket(websocket))

    acks = [payload for payload in websocket.sent if payload.get("type") == AUDIO_ACK_TYPE]
    assert acks, websocket.sent
    assert acks[0]["bytes_received"] == 6400
    with wave.open(str(isolated_home / ".basil" / "meetings" / params["meeting_id"] / "audio.wav"), "rb") as recorded:
        assert recorded.getnframes() == 6400


def test_socket_sends_no_acknowledgment_unless_asked(isolated_home) -> None:
    websocket = FakeWebSocket(record_only_params(), socket_messages())

    asyncio.run(WhisperLiveService()._handle_websocket(websocket))

    assert [payload for payload in websocket.sent if payload.get("type") == AUDIO_ACK_TYPE] == []
