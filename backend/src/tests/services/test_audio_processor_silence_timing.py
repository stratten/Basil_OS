"""Tests for AudioProcessor's native capture-offset origin setter."""

from types import SimpleNamespace

import pytest

from api.services.whisper_live_core.audio_processor import AudioProcessor


def test_native_stream_offset_updates_emitted_timeline_origin() -> None:
    origins: list[float] = []
    fake = SimpleNamespace(
        native_stream_offset_seconds=0.0,
        meeting_recorder=SimpleNamespace(
            timeline_offset_seconds=120.0,
            set_stream_timeline_origin_seconds=origins.append,
        ),
    )

    AudioProcessor.set_native_stream_offset_seconds(fake, 600.0)

    assert fake.native_stream_offset_seconds == 600.0
    assert origins == [720.0]
    with pytest.raises(ValueError):
        AudioProcessor.set_native_stream_offset_seconds(fake, float("nan"))


def _lag_fake(*, end_buffer: float, silence_active: bool, silence_start_processed: bool) -> SimpleNamespace:
    import asyncio

    return SimpleNamespace(
        lock=asyncio.Lock(),
        beg_loop=0.0,
        current_silence=object() if silence_active else None,
        _silence_start_processed=silence_start_processed,
        state=SimpleNamespace(
            end_buffer=end_buffer,
            tokens=[],
            end_attributed_speaker=0.0,
            remaining_time_transcription=0.0,
            remaining_time_diarization=0.0,
        ),
    )


@pytest.mark.asyncio
async def test_lag_is_zero_while_idle_in_a_processed_silence(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("api.services.whisper_live_core.audio_processor.time", lambda: 500.0)
    fake = _lag_fake(end_buffer=213.0, silence_active=True, silence_start_processed=True)

    state = await AudioProcessor.get_current_state(fake)

    assert state.remaining_time_transcription == 0


@pytest.mark.asyncio
async def test_lag_still_reports_a_real_backlog(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("api.services.whisper_live_core.audio_processor.time", lambda: 500.0)
    no_silence = _lag_fake(end_buffer=470.0, silence_active=False, silence_start_processed=False)
    unprocessed_silence_start = _lag_fake(end_buffer=470.0, silence_active=True, silence_start_processed=False)

    assert (await AudioProcessor.get_current_state(no_silence)).remaining_time_transcription == 30.0
    assert (await AudioProcessor.get_current_state(unprocessed_silence_start)).remaining_time_transcription == 30.0


def _warning_fake(*, end_buffer: float, last_warning_at: float = -1e9) -> SimpleNamespace:
    return SimpleNamespace(
        beg_loop=0.0,
        audio_source_name="Microphone",
        transcription_pass_count=0,
        _last_lag_warning_at=last_warning_at,
        transcription=SimpleNamespace(audio_buffer=[], SAMPLING_RATE=16000),
        state=SimpleNamespace(end_buffer=end_buffer),
    )


def _lag_warnings(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [record.getMessage() for record in caplog.records if "[ASR Lag]" in record.getMessage()]


def test_silence_marker_after_a_long_quiet_start_is_not_reported_as_lag(monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    from api.services.whisper_live_core.timed_objects import Silence

    monkeypatch.setattr("api.services.whisper_live_core.audio_processor.time", lambda: 461.0)
    fake = _warning_fake(end_buffer=0.0)

    with caplog.at_level("WARNING"):
        AudioProcessor._warn_if_transcription_behind(fake, Silence(start=0.0, is_starting=False, has_ended=True))

    assert _lag_warnings(caplog) == []


def test_speech_span_that_is_actually_behind_is_reported(monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    import numpy as np

    monkeypatch.setattr("api.services.whisper_live_core.audio_processor.time", lambda: 500.0)
    fake = _warning_fake(end_buffer=470.0)

    with caplog.at_level("WARNING"):
        AudioProcessor._warn_if_transcription_behind(fake, np.zeros(160, dtype=np.float32))

    assert len(_lag_warnings(caplog)) == 1
    assert "lag=30.0s" in _lag_warnings(caplog)[0]


def test_speech_span_within_the_threshold_and_rate_limited_repeats_are_quiet(monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    import numpy as np

    monkeypatch.setattr("api.services.whisper_live_core.audio_processor.time", lambda: 500.0)
    monkeypatch.setattr("api.services.whisper_live_core.audio_processor.monotonic", lambda: 1000.0)
    caught_up = _warning_fake(end_buffer=498.0)
    recently_warned = _warning_fake(end_buffer=470.0, last_warning_at=995.0)

    with caplog.at_level("WARNING"):
        AudioProcessor._warn_if_transcription_behind(caught_up, np.zeros(160, dtype=np.float32))
        AudioProcessor._warn_if_transcription_behind(recently_warned, np.zeros(160, dtype=np.float32))

    assert _lag_warnings(caplog) == []
