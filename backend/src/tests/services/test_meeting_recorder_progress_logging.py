"""The recorder's progress line is once per minute of audio, not once per chunk inside a tenth second."""

import logging
from pathlib import Path

import pytest

from api.core.logging.chatter import chatter_logger
from api.services.meetings.meeting_recorder import MeetingRecorder

ONE_SECOND_OF_SILENCE = b"\x00\x00" * 16000


class Collector(logging.Handler):
    def __init__(self) -> None:
        super().__init__(level=logging.DEBUG)
        self.messages = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(record.getMessage())


@pytest.fixture
def collector():
    handler = Collector()
    previous_level = chatter_logger.level
    chatter_logger.setLevel(logging.DEBUG)
    chatter_logger.addHandler(handler)
    yield handler
    chatter_logger.removeHandler(handler)
    chatter_logger.setLevel(previous_level)


@pytest.fixture
def recorder(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    recorder = MeetingRecorder(meeting_id="progress-logging-test")
    recorder.start_recording(meeting_name="Progress logging")
    yield recorder
    recorder.stop_recording()


def progress_messages(collector):
    return [message for message in collector.messages if message.startswith("Recorded ")]


def test_three_chunks_inside_second_sixty_log_one_progress_line(recorder, collector) -> None:
    for _ in range(59):
        recorder.write_audio_chunk(ONE_SECOND_OF_SILENCE)
    recorder.write_audio_chunk(ONE_SECOND_OF_SILENCE)
    recorder.write_audio_chunk(b"\x00\x00" * 160)
    recorder.write_audio_chunk(b"\x00\x00" * 160)
    assert len(progress_messages(collector)) == 1


def test_no_progress_line_before_a_full_minute(recorder, collector) -> None:
    for _ in range(59):
        recorder.write_audio_chunk(ONE_SECOND_OF_SILENCE)
    assert progress_messages(collector) == []
