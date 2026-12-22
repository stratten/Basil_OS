"""Tests for keeping join prompts in step with the calendar as it is now.

A prompt is withdrawn when its occurrence leaves a successful calendar read before the meeting ends (moved, canceled, declined). A failed read withdraws nothing. Only events that start within the join window and have not ended are offered, so a meeting already well under way or already over never produces a late prompt. A moved invite is a new occurrence because the key carries the start time.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List
from unittest.mock import AsyncMock

import pytest

from api.core.models.preferences import Preferences
from api.services.meeting_detection.runtime import MeetingDetectionRuntime

NOW = datetime.now(timezone.utc).timestamp()


@pytest.fixture
def runtime(monkeypatch) -> MeetingDetectionRuntime:
    monkeypatch.setattr("api.services.meeting_detection.runtime.load_preferences", lambda: Preferences())
    instance = MeetingDetectionRuntime()
    instance.settings.calendar_join_lead_minutes = 1.0
    instance.settings.calendar_join_grace_minutes = 10.0
    return instance


@pytest.fixture
def broadcast(monkeypatch) -> AsyncMock:
    mock = AsyncMock(return_value=0)
    monkeypatch.setattr("api.services.meeting_detection.runtime.broadcast_json_text", mock)
    return mock


def _event(identifier: str = "evt", start_offset: float = 0.0, duration: float = 1800.0) -> Dict[str, Any]:
    start = NOW + start_offset
    return {
        "event_identifier": identifier,
        "title": "Meeting",
        "has_call_info": True,
        "join_url": "https://zoom.us/j/1",
        "start_timestamp": start,
        "end_timestamp": start + duration,
    }


def _types(broadcast: AsyncMock) -> List[str]:
    return [call.args[0]["event_type"] for call in broadcast.call_args_list]


@pytest.mark.asyncio
async def test_a_moved_invite_withdraws_the_old_prompt_and_prompts_for_the_new_time(runtime, broadcast):
    original = _event("evt", start_offset=0)
    await runtime._surface_joinable_calendar_events([original])
    old_key = runtime._calendar_occurrence_id(original)
    assert old_key in runtime._surfaced_calendar_event_end_times
    broadcast.reset_mock()

    moved = _event("evt", start_offset=30)
    await runtime._withdraw_missing_calendar_prompts([moved])
    await runtime._surface_joinable_calendar_events(runtime._joinable_now([moved]))

    expired = [call.args[0] for call in broadcast.call_args_list if call.args[0]["event_type"] == "meeting_prompt_expired"]
    assert [payload["prompt_key"] for payload in expired] == [old_key]
    assert expired[0]["reason"] == "withdrawn"
    detected = [call.args[0]["meeting"] for call in broadcast.call_args_list if call.args[0]["event_type"] == "meeting_detected"]
    assert [meeting["prompt_key"] for meeting in detected] == [runtime._calendar_occurrence_id(moved)]
    assert old_key not in runtime._surfaced_calendar_event_end_times


@pytest.mark.asyncio
async def test_a_canceled_meeting_is_withdrawn_and_can_prompt_again_if_it_returns(runtime, broadcast):
    event = _event("evt", start_offset=0)
    await runtime._surface_joinable_calendar_events([event])
    broadcast.reset_mock()

    await runtime._withdraw_missing_calendar_prompts([])
    assert _types(broadcast) == ["meeting_prompt_expired"]
    assert runtime._surfaced_calendar_event_ids == {}
    broadcast.reset_mock()

    await runtime._surface_joinable_calendar_events([event])
    assert _types(broadcast) == ["meeting_detected"]


@pytest.mark.asyncio
async def test_a_prompt_for_a_meeting_still_on_the_calendar_is_not_withdrawn(runtime, broadcast):
    event = _event("evt", start_offset=0)
    await runtime._surface_joinable_calendar_events([event])
    broadcast.reset_mock()

    await runtime._withdraw_missing_calendar_prompts([event])

    broadcast.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_failed_calendar_read_withdraws_nothing(runtime, broadcast, monkeypatch):
    event = _event("evt", start_offset=0)
    await runtime._surface_joinable_calendar_events([event])
    broadcast.reset_mock()
    monkeypatch.setattr(runtime, "_probe_calendar_events", AsyncMock(return_value=None))
    monkeypatch.setattr(
        "api.services.meeting_detection.runtime.request_swift_audio_probe",
        AsyncMock(return_value={"success": True, "active_meeting_apps": [], "current_calendar_event": None}),
    )

    await runtime.run_once()

    assert "meeting_prompt_expired" not in _types(broadcast)
    assert runtime._calendar_occurrence_id(event) in runtime._surfaced_calendar_event_end_times


@pytest.mark.asyncio
async def test_a_meeting_with_no_call_link_is_prompted_and_marked_as_having_no_call_info(runtime, broadcast):
    in_person = {**_event("evt-room", start_offset=0), "has_call_info": False}
    in_person.pop("join_url")

    await runtime._surface_joinable_calendar_events([in_person])

    (meeting,) = [call.args[0]["meeting"] for call in broadcast.call_args_list if call.args[0]["event_type"] == "meeting_detected"]
    assert meeting["calendar_event_id"] == runtime._calendar_occurrence_id(in_person)
    assert meeting["calendar_join_url"] is None
    assert meeting["calendar_has_call_info"] is False
    broadcast.reset_mock()
    await runtime._withdraw_missing_calendar_prompts([in_person])
    broadcast.assert_not_awaited()
    await runtime._withdraw_missing_calendar_prompts([])
    assert _types(broadcast) == ["meeting_prompt_expired"]


def test_only_events_starting_within_the_join_window_and_not_over_are_offered(runtime):
    starting_soon = _event("soon", start_offset=30)
    started_recently = _event("recent", start_offset=-300)
    far_ahead = _event("ahead", start_offset=3600)
    long_running = _event("long", start_offset=-3600, duration=7200)
    just_ended = _event("ended", start_offset=-1200, duration=1100)
    no_times = {"event_identifier": "bare", "has_call_info": True, "join_url": "https://zoom.us/j/9"}

    eligible = runtime._joinable_now([starting_soon, started_recently, far_ahead, long_running, just_ended, no_times], now_ts=NOW)

    assert [event["event_identifier"] for event in eligible] == ["soon", "recent", "bare"]


@pytest.mark.asyncio
async def test_a_failed_probe_is_reported_as_none_and_an_empty_calendar_as_a_list(runtime, monkeypatch):
    responses: List[Dict[str, Any]] = [{"success": False, "message": "timeout"}, {"success": True, "joinable_events": []}]

    async def fake_probe(_start, _end):
        return responses.pop(0)

    monkeypatch.setattr("api.services.meeting_detection.runtime.request_swift_calendar_probe", fake_probe)

    assert await runtime._probe_calendar_events() is None
    assert await runtime._probe_calendar_events() == []
