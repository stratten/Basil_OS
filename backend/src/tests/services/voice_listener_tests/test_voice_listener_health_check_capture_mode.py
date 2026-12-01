"""The wake word health monitor must not restart the audio capturer in the middle of a legitimate agent-task capture, because the restart throws away everything the speaker has said so far."""

import asyncio
import time
from typing import Optional

import pytest

from api.services.wake_word.wake_word_service import (
    MAX_AGENT_TASK_CAPTURE_HEALTH_SECONDS,
    WakeWordService,
)


class FakeProcess:
    pid = 4242

    def poll(self):
        return None


class FakeCapturer:
    def __init__(self, mode: str, capture_started_seconds_ago: Optional[float]):
        self._ffmpeg_process = FakeProcess()
        self._is_capturing = True
        self._capture_mode = mode
        self._agent_task_capture_start_time = (
            None if capture_started_seconds_ago is None else time.time() - capture_started_seconds_ago
        )


class FakeDetector:
    oww_model = object()


def make_service(mode: str, capture_started_seconds_ago: Optional[float]) -> WakeWordService:
    service = object.__new__(WakeWordService)
    service.audio_capturer = FakeCapturer(mode, capture_started_seconds_ago)
    service.wake_word_detector = FakeDetector()

    async def detector_test_passes() -> bool:
        return True

    service._test_wake_word_detector_functionality = detector_test_passes
    return service


def run_health_check(service: WakeWordService) -> bool:
    return asyncio.run(service._perform_functionality_health_check())


class TestHealthCheckCaptureMode:
    def test_the_wake_word_mode_is_healthy(self):
        assert run_health_check(make_service("WAKE_WORD", None)) is True

    @pytest.mark.parametrize("seconds_ago", [1.0, 34.0, 100.0, 119.0])
    def test_a_capture_inside_the_capture_limit_is_healthy(self, seconds_ago):
        assert run_health_check(make_service("AGENT_TASK_CAPTURE", seconds_ago)) is True

    def test_a_capture_that_outlived_the_capture_limit_is_unhealthy(self):
        service = make_service("AGENT_TASK_CAPTURE", MAX_AGENT_TASK_CAPTURE_HEALTH_SECONDS + 5.0)

        assert run_health_check(service) is False

    def test_a_capture_mode_with_no_recorded_start_is_unhealthy(self):
        assert run_health_check(make_service("AGENT_TASK_CAPTURE", None)) is False

    def test_an_unknown_mode_is_unhealthy(self):
        assert run_health_check(make_service("SOMETHING_ELSE", 1.0)) is False

    def test_a_dead_ffmpeg_process_is_still_unhealthy_during_a_capture(self):
        service = make_service("AGENT_TASK_CAPTURE", 10.0)
        service.audio_capturer._ffmpeg_process.poll = lambda: 1

        assert run_health_check(service) is False

    def test_a_failing_detector_test_is_still_unhealthy_during_a_capture(self):
        service = make_service("AGENT_TASK_CAPTURE", 10.0)

        async def detector_test_fails() -> bool:
            return False

        service._test_wake_word_detector_functionality = detector_test_fails

        assert run_health_check(service) is False


class TestCaptureLimit:
    def test_the_health_limit_covers_the_capture_loop_maximum_plus_one_health_interval(self):
        assert MAX_AGENT_TASK_CAPTURE_HEALTH_SECONDS == 120.0 + 15.0

    def test_the_helper_reads_the_capturer_start_time(self):
        service = make_service("AGENT_TASK_CAPTURE", 5.0)

        assert service._agent_task_capture_is_within_limit() is True
        service.audio_capturer._agent_task_capture_start_time = None
        assert service._agent_task_capture_is_within_limit() is False
