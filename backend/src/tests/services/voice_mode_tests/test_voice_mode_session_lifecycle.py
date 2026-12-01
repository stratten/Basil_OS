import asyncio
import json

import numpy as np
import pytest

from api.services.voice_mode import session as session_module

from .support import make_segment

HELLO = {"type": "hello", "protocol": 1, "output_route": "headphones"}


def frame(samples=1280, first_byte=1):
    return bytes([first_byte]) + (np.zeros(samples, dtype="<i2")).tobytes()


async def run_session(harness, *, mode="session", hello=HELLO, then=("stop",), settings=None):
    session = harness.build(mode=mode, **(settings or {}))
    if hello is not None:
        harness.websocket.push_text(hello)
    for item in then:
        harness.websocket.push_text({"type": item} if isinstance(item, str) else item)
    await asyncio.wait_for(session.run(), timeout=5.0)
    return session


@pytest.mark.asyncio
async def test_a_session_starts_holds_the_wake_word_service_and_shuts_everything_down(harness):
    seen = {}
    session = harness.build()
    harness.websocket.push_text(HELLO)

    async def stop_after_ready():
        while "ready" not in harness.websocket.types():
            await asyncio.sleep(0.01)
        seen["callbacks"] = len(harness.knowledge.callbacks)
        seen["hold"] = list(harness.wake_service.calls)
        from api.services.websocket_connection_manager import active_connections

        seen["tap"] = session._tap in active_connections
        harness.websocket.push_text({"type": "stop"})

    helper = asyncio.get_running_loop().create_task(stop_after_ready())
    await asyncio.wait_for(session.run(), timeout=5.0)
    await helper
    assert seen == {"callbacks": 1, "hold": ["hold"], "tap": True}
    ready = next(message for message in harness.websocket.sent_json if message["type"] == "ready")
    assert ready == {"type": "ready", "protocol": 1, "mode": "session", "entry_mode": "wake_word", "voice": "af_heart"}
    assert harness.websocket.sent_json[-1] == {"type": "closed", "reason": "client_stopped"} and harness.websocket.closed_code == 1000
    assert harness.wake_service.calls == ["hold", "release"] and harness.knowledge.callbacks == [] and session._output_route == "headphones"
    from api.services.websocket_connection_manager import active_connections

    assert session._tap not in active_connections and session._background == set()


@pytest.mark.asyncio
async def test_the_hello_must_arrive_in_time_and_be_valid(harness, monkeypatch):
    monkeypatch.setattr(session_module, "HELLO_TIMEOUT_SECONDS", 0.05)
    await run_session(harness, hello=None, then=())
    assert harness.websocket.sent_json == [{"type": "closed", "reason": "hello_timeout"}] and harness.websocket.closed_code == 4408
    for bad in ("not json", "[1]", {"type": "other", "protocol": 1}, {"type": "hello", "protocol": 2}):
        harness.websocket.sent_json.clear()
        await run_session(harness, hello=bad, then=())
        assert harness.websocket.types() == ["error", "closed"] and harness.websocket.sent_json[0]["code"] == "protocol"
        assert harness.websocket.closed_code == 4400
    assert harness.wake_service.calls == []


@pytest.mark.asyncio
async def test_a_disconnect_before_hello_ends_quietly_and_unknown_routes_are_normalized(harness):
    session = harness.build()
    harness.websocket.push_disconnect()
    await asyncio.wait_for(session.run(), timeout=5.0)
    assert harness.websocket.sent_json == []
    await run_session(harness, hello={"type": "hello", "protocol": 1, "output_route": "bluetooth"})
    assert harness.session._output_route == "unknown"


@pytest.mark.parametrize(
    "setup,code",
    [
        ("pack", "pack_missing"),
        ("asr", "asr_unavailable"),
        ("wake", "internal"),
        ("reasoning", "local_reasoning_required"),
        ("orchestrator", "orchestrator_model_required"),
    ],
)
@pytest.mark.asyncio
async def test_preconditions_are_reported_before_anything_starts(harness, monkeypatch, setup, code):
    settings = {}
    if setup == "pack":
        monkeypatch.setattr(session_module, "pack_is_installed", lambda: False)
    elif setup == "asr":
        harness.recognizer.available = (False, "No local model.")
    elif setup == "wake":
        monkeypatch.setattr(session_module.WakeListener, "available", False, raising=False)
        settings = {}
    elif setup == "reasoning":
        settings = {"entry_mode": "ambient"}
        monkeypatch.setattr(session_module, "local_reasoning_installed", lambda usage: False)
    elif setup == "orchestrator":
        monkeypatch.setattr(session_module, "local_reasoning_installed", lambda usage: False)
    session = harness.build(**settings)
    if setup == "wake":
        session._wake.available = False
    harness.websocket.push_text(HELLO)
    await asyncio.wait_for(session.run(), timeout=5.0)
    assert harness.websocket.sent_json[0]["type"] == "error" and harness.websocket.sent_json[0]["code"] == code
    assert harness.websocket.types() == ["error", "closed"] and harness.websocket.closed_code == 4400
    assert harness.wake_service.calls == [] and harness.knowledge.callbacks == []


@pytest.mark.parametrize("enrolled", [False, True])
def test_ambient_listening_starts_with_or_without_a_voiceprint(harness, monkeypatch, enrolled):
    monkeypatch.setattr(session_module, "local_reasoning_installed", lambda usage: True)
    harness.gate.enrolled = enrolled
    assert harness.build(entry_mode="ambient")._preflight() is None


@pytest.mark.asyncio
async def test_an_unexpected_failure_is_reported_as_internal_and_still_cleans_up(harness, monkeypatch):
    session = harness.build()
    monkeypatch.setattr(session, "_preflight", lambda: (_ for _ in ()).throw(RuntimeError("boom")))
    harness.websocket.push_text(HELLO)
    await asyncio.wait_for(session.run(), timeout=5.0)
    assert harness.websocket.types() == ["error", "closed"] and harness.websocket.sent_json[0]["code"] == "internal"
    assert harness.websocket.closed_code == 4500


@pytest.mark.asyncio
async def test_a_dropped_connection_closes_the_session(harness):
    session = harness.build()
    harness.websocket.push_text(HELLO)
    harness.websocket.push_disconnect()
    await asyncio.wait_for(session.run(), timeout=5.0)
    assert harness.websocket.sent_json[-1] == {"type": "closed", "reason": "client_disconnected"}
    assert harness.wake_service.calls == ["hold", "release"]


@pytest.mark.asyncio
async def test_a_failing_socket_requests_a_close(harness):
    session = harness.build()
    harness.websocket.fail_sends = True
    await session._send_json({"type": "state", "state": "idle"})
    assert session._close_reason == "send_failed"
    session._close_event.clear()
    session._close_reason = None
    await session._send_bytes(b"x")
    assert session._close_reason == "send_failed"
    await session._finish(1000, "x")


@pytest.mark.asyncio
async def test_audio_frames_are_validated_gated_by_suspension_and_fed_to_the_segmenter(harness):
    session = harness.build()
    for bad in (b"", b"\x01\x00", frame(first_byte=2), b"\x01\x00\x00\x00"):
        await session._on_audio(bad)
    assert session._dropped_frames == 4
    await session._on_audio(frame())
    assert session._dropped_frames == 4 and session._segmenter.audio_clock_seconds == pytest.approx(0.08)
    session._suspended = True
    await session._on_audio(frame())
    assert session._segmenter.audio_clock_seconds == pytest.approx(0.08)


@pytest.mark.asyncio
async def test_a_wake_detection_plays_an_earcon_opens_the_window_and_cues_the_matching_segment(harness):
    session = harness.build()
    session._output_route = "headphones"
    session._queue._speaking = True
    session._wake.fire_next = True
    await session._on_audio(frame())
    await harness.settle()
    assert {"type": "earcon", "name": "listening"} in harness.websocket.sent_json and "stop_playback" in harness.websocket.types()
    assert session._engaged_until > harness.clock.now and len(session._wake_marks) == 1
    session._queue._speaking = False
    mark = session._wake_marks[0]
    session._enqueue_segment(make_segment(start=mark - 1.0, seconds=2.0))
    session._enqueue_segment(make_segment(start=mark + 20.0, seconds=2.0))
    first, second = session._segments.get_nowait(), session._segments.get_nowait()
    assert first.cued is True and second.cued is False


@pytest.mark.asyncio
async def test_wake_detection_does_not_cut_off_speech_on_a_speaker_route(harness):
    session = harness.build()
    session._output_route = "speaker"
    session._queue._speaking = True
    await session._on_wake()
    assert "stop_playback" not in harness.websocket.types()


@pytest.mark.asyncio
async def test_the_segment_queue_drops_the_oldest_when_full_and_marks_playback_overlap(harness):
    session = harness.build()
    for index in range(session_module.SEGMENT_QUEUE_MAX + 2):
        session._enqueue_segment(make_segment(start=index * 3.0))
    assert session._segments.qsize() == session_module.SEGMENT_QUEUE_MAX
    assert session._segments.get_nowait().segment.start_seconds == 6.0
    session._playback_ended_at = harness.clock.now - 0.5
    session._enqueue_segment(make_segment(start=100.0))
    while session._segments.qsize() > 1:
        session._segments.get_nowait()
    assert session._segments.get_nowait().during_playback is True


@pytest.mark.asyncio
async def test_client_messages_update_route_playback_and_suspension(harness):
    session = harness.build()
    assert await session._on_text("not json") is True and harness.websocket.sent_json[-1]["code"] == "protocol"
    assert await session._on_text("[1]") is True
    await session._on_text(json.dumps({"type": "output_route", "route": "speaker"}))
    await session._on_text(json.dumps({"type": "output_route", "route": "radio"}))
    assert session._output_route == "speaker"
    speech_id = session._queue.enqueue("Hello.")
    session._queue._idle_events[speech_id] = asyncio.Event()
    await session._on_text(json.dumps({"type": "playback_idle", "speech_id": speech_id}))
    assert session._queue._idle_events[speech_id].is_set() and session._playback_ended_at == harness.clock.now
    assert session._engaged_until > harness.clock.now
    await session._on_text(json.dumps({"type": "playback_idle", "speech_id": "7"}))
    await session._on_text(json.dumps({"type": "suspend", "reason": "meeting"}))
    await harness.settle()
    assert session._suspended and session._segmenter.resets == 1 and session._wake.resets == 1 and session._segments.empty()
    assert {"type": "state", "state": "suspended"} in harness.websocket.sent_json and "stop_playback" in harness.websocket.types()
    await session._on_text(json.dumps({"type": "suspend"}))
    assert session._segmenter.resets == 1
    await session._on_text(json.dumps({"type": "resume"}))
    await harness.settle()
    assert not session._suspended and harness.websocket.sent_json[-1] == {"type": "state", "state": "engaged"}
    assert await session._on_text(json.dumps({"type": "ping"})) is True
    assert await session._on_text(json.dumps({"type": "stop"})) is False


@pytest.mark.asyncio
async def test_state_follows_speaking_thinking_engagement_and_is_only_sent_on_change(harness):
    session = harness.build()
    assert session._derive_state() == "idle"
    session._extend_engagement()
    assert session._derive_state() == "engaged"
    session._turns_in_flight = 1
    assert session._derive_state() == "thinking"
    session._queue._speaking = True
    assert session._derive_state() == "speaking"
    session._suspended = True
    assert session._derive_state() == "suspended"
    session._suspended = False
    session._queue._speaking = False
    session._turns_in_flight = 0
    harness.clock.advance(1000)
    session._refresh_state()
    session._refresh_state()
    await harness.settle()
    assert [m for m in harness.websocket.sent_json if m["type"] == "state"] == [{"type": "state", "state": "idle"}]


@pytest.mark.asyncio
async def test_enrollment_collects_segments_reports_progress_and_saves_the_profile(harness):
    session = harness.build(mode="enrollment")
    await session._process_enrollment_segment(make_segment(seconds=0.8))
    assert harness.websocket.sent_json[-1]["segments"] == 0
    for _ in range(4):
        await session._process_enrollment_segment(make_segment(seconds=6.0))
    progress = [m for m in harness.websocket.sent_json if m["type"] == "enrollment_progress"]
    assert [m["segments"] for m in progress] == [0, 1, 2, 3]
    assert harness.websocket.sent_json[-1] == {"type": "enrollment_complete", "seconds": 24.0, "segments": 4}
    assert harness.gate.saved == (4, 24.0) and session._close_reason == "enrollment_complete"


@pytest.mark.asyncio
async def test_an_enrollment_session_never_touches_the_wake_service_the_tap_or_the_observer(harness):
    session = await run_session(harness, mode="enrollment")
    assert harness.wake_service.calls == [] and harness.knowledge.callbacks == []
    assert harness.websocket.sent_json[0]["mode"] == "enrollment" and harness.websocket.sent_json[1]["type"] == "enrollment_progress"
    assert session._wake is None
    await session._set_suspended(True)
    assert session._suspended is False


@pytest.mark.asyncio
async def test_warm_up_failures_are_tolerated(harness):
    session = harness.build()

    async def broken(*args):
        raise RuntimeError("no model")

    harness.tts.synthesize_pcm16 = broken
    await session._warm_up()


@pytest.mark.asyncio
async def test_a_wake_service_that_fails_does_not_stop_the_session(harness):
    session = harness.build()

    def explode():
        raise RuntimeError("busy")

    harness.wake_service.hold_for_voice_mode = explode
    session._hold_wake_service(True)
    session._wake_service = object()
    session._hold_wake_service(True)


def test_wake_word_mode_starts_with_only_a_cloud_model_but_ambient_needs_a_local_one(harness, monkeypatch):
    monkeypatch.setattr(session_module, "local_reasoning_installed", lambda usage: True)
    harness.recognizer.local_available = (False, "No local model.")
    assert harness.build()._preflight() is None
    assert harness.recognizer.availability_calls == [False]
    harness.gate.enrolled = True
    ambient = harness.build(entry_mode="ambient")._preflight()
    assert ambient == ("asr_unavailable", "No local model.")
    assert harness.recognizer.availability_calls[-2:] == [False, True]


def test_a_chosen_orchestrator_model_lets_voice_mode_start_without_a_local_one(harness, monkeypatch):
    monkeypatch.setattr(session_module, "local_reasoning_installed", lambda usage: False)
    assert harness.build()._preflight()[0] == "orchestrator_model_required"
    assert harness.build(orchestrator_model="chosen")._preflight() is None


def test_neither_mode_starts_when_no_model_at_all_can_be_resolved(harness):
    harness.recognizer.available = (False, "No model.")
    assert harness.build()._preflight() == ("asr_unavailable", "No model.")
