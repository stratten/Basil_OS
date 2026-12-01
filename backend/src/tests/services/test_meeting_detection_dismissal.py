"""Tests for how the meeting-detection runtime keeps a dismissed meeting dismissed.

A dismissal names one meeting, not a timeout. A calendar meeting is one occurrence of an event (a recurring event's identifier is shared by every occurrence, so the start time tells them apart). An audio-only call lasts until its app has missed enough consecutive probes (not both input and output running) to confirm the call is over, about 15 seconds and never fewer than two probes. Then the dismissal and the app's cooldown are cleared and the next call prompts again. A call always has its own key, even when it begins inside a calendar event's window, because it may not be that meeting. Dismissing a call's prompt also dismisses the calendar prompt for the event it fell inside. Dismissing a calendar prompt does not silence a later call, unless the person joined from that prompt.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional
from unittest.mock import AsyncMock

import pytest

from api.core.models.preferences import Preferences
from api.services.meeting_detection.runtime import MeetingDetectionRuntime

ZOOM = "us.zoom.xos"
MEET = "com.google.Chrome"
START = 1_800_000_000.0


@pytest.fixture
def runtime(monkeypatch) -> MeetingDetectionRuntime:
    monkeypatch.setattr("api.services.meeting_detection.runtime.load_preferences", lambda: Preferences())
    instance = MeetingDetectionRuntime()
    instance.settings.poll_seconds = 10.0
    instance.settings.inactivity_timeout_minutes = 2.0
    instance.settings.cooldown_minutes = 10.0
    monkeypatch.setattr(instance, "_expire_stale_calendar_prompts", AsyncMock())
    monkeypatch.setattr(instance, "_probe_calendar_events", AsyncMock(return_value=[]))
    monkeypatch.setattr(instance, "_surface_joinable_calendar_events", AsyncMock())
    return instance


@pytest.fixture
def broadcast(monkeypatch) -> AsyncMock:
    mock = AsyncMock(return_value=0)
    monkeypatch.setattr("api.services.meeting_detection.runtime.broadcast_json_text", mock)
    return mock


def _app(bundle_id: str = ZOOM, title: Optional[str] = None) -> Dict[str, Any]:
    app: Dict[str, Any] = {"bundle_id": bundle_id, "name": bundle_id, "pid": 1}
    if title is not None:
        app["window_title"] = title
    return app


def _probe(monkeypatch, apps: List[Dict[str, Any]], calendar_event: Optional[Dict[str, Any]] = None) -> None:
    async def fake_probe(_excluded):
        return {"success": True, "active_meeting_apps": apps, "current_calendar_event": calendar_event}

    monkeypatch.setattr("api.services.meeting_detection.runtime.request_swift_audio_probe", fake_probe)


def _detected(broadcast: AsyncMock) -> List[Dict[str, Any]]:
    return [call.args[0]["meeting"] for call in broadcast.call_args_list if call.args[0]["event_type"] == "meeting_detected"]


async def _missed_probes(runtime, monkeypatch, count: int) -> None:
    """Run `count` probes on which no meeting app has both streams running."""
    _probe(monkeypatch, [])
    for _ in range(count):
        await runtime.run_once()


@pytest.mark.asyncio
async def test_a_dismissed_call_stays_dismissed_through_a_single_missed_probe(runtime, broadcast, monkeypatch):
    runtime.settings.inactivity_timeout_minutes = 0.0
    runtime.settings.cooldown_minutes = 0.0
    _probe(monkeypatch, [_app()])
    await runtime.run_once()
    (first,) = _detected(broadcast)
    runtime.dismiss_prompt(first["prompt_key"])

    await _missed_probes(runtime, monkeypatch, 1)
    assert ZOOM not in runtime._active_bundle_ids
    broadcast.reset_mock()
    _probe(monkeypatch, [_app()])
    await runtime.run_once()

    assert _detected(broadcast) == []
    assert ZOOM in runtime._active_bundle_ids


@pytest.mark.asyncio
async def test_a_confirmed_call_end_clears_the_dismissal_and_the_cooldown_so_the_next_call_prompts(runtime, broadcast, monkeypatch):
    _probe(monkeypatch, [_app()])
    await runtime.run_once()
    (first,) = _detected(broadcast)
    runtime.dismiss_prompt(first["prompt_key"])
    assert runtime._is_in_cooldown(ZOOM)

    await _missed_probes(runtime, monkeypatch, 2)
    # The inactivity countdown is far longer, so the app is still on the active list: only the call-end confirmation can cause a prompt.
    assert ZOOM in runtime._active_bundle_ids
    assert first["prompt_key"] not in runtime._dismissed_prompt_keys
    assert not runtime._is_in_cooldown(ZOOM)
    broadcast.reset_mock()
    _probe(monkeypatch, [_app()])
    await runtime.run_once()

    (second,) = _detected(broadcast)
    assert second["prompt_key"] != first["prompt_key"]


@pytest.mark.asyncio
async def test_one_missed_probe_does_not_end_a_call(runtime, broadcast, monkeypatch):
    _probe(monkeypatch, [_app()])
    await runtime.run_once()
    (first,) = _detected(broadcast)
    runtime.dismiss_prompt(first["prompt_key"])

    await _missed_probes(runtime, monkeypatch, 1)
    _probe(monkeypatch, [_app()])
    await runtime.run_once()
    await _missed_probes(runtime, monkeypatch, 1)
    _probe(monkeypatch, [_app()])
    broadcast.reset_mock()
    await runtime.run_once()

    assert first["prompt_key"] in runtime._dismissed_prompt_keys
    assert _detected(broadcast) == []


@pytest.mark.asyncio
async def test_an_undismissed_call_that_ends_and_restarts_within_the_cooldown_prompts_again(runtime, broadcast, monkeypatch):
    _probe(monkeypatch, [_app()])
    await runtime.run_once()
    assert len(_detected(broadcast)) == 1

    await _missed_probes(runtime, monkeypatch, 2)
    _probe(monkeypatch, [_app()])
    await runtime.run_once()

    assert len(_detected(broadcast)) == 2


@pytest.mark.parametrize("poll_seconds, expected_probes", [(10.0, 2), (5.0, 3), (1.0, 15), (60.0, 2)])
def test_the_call_end_confirmation_is_about_fifteen_seconds_and_never_fewer_than_two_probes(runtime, poll_seconds, expected_probes):
    runtime.settings.poll_seconds = poll_seconds

    assert runtime._call_end_confirm_ticks() == expected_probes


@pytest.mark.asyncio
async def test_a_window_title_change_does_not_split_a_call(runtime, broadcast, monkeypatch):
    runtime.settings.inactivity_timeout_minutes = 0.0
    runtime.settings.cooldown_minutes = 0.0
    _probe(monkeypatch, [_app(MEET, "Standup")])
    await runtime.run_once()
    (first,) = _detected(broadcast)
    runtime.dismiss_prompt(first["prompt_key"])

    await _missed_probes(runtime, monkeypatch, 1)
    broadcast.reset_mock()
    _probe(monkeypatch, [_app(MEET, "Standup - screen sharing")])
    await runtime.run_once()

    assert _detected(broadcast) == []


@pytest.mark.asyncio
async def test_a_dismissed_audio_only_call_leaves_no_dismissal_behind_once_it_has_ended(runtime, broadcast, monkeypatch):
    _probe(monkeypatch, [_app()])
    await runtime.run_once()
    (first,) = _detected(broadcast)
    runtime.dismiss_prompt(first["prompt_key"])
    assert runtime._dismissed_prompt_keys == {first["prompt_key"]}

    await _missed_probes(runtime, monkeypatch, 2)

    assert runtime._dismissed_prompt_keys == set()


@pytest.mark.asyncio
async def test_dismissals_survive_stopping_and_restarting_detection(runtime, broadcast, monkeypatch):
    runtime.settings.cooldown_minutes = 0.0
    _probe(monkeypatch, [_app()])
    await runtime.run_once()
    (first,) = _detected(broadcast)
    runtime.dismiss_prompt(first["prompt_key"])

    await runtime.stop()
    broadcast.reset_mock()
    await runtime.run_once()

    assert _detected(broadcast) == []


@pytest.mark.asyncio
async def test_a_dismissed_call_inside_a_calendar_event_leaves_the_event_dismissed_after_it_ends_and_the_next_call_prompts(runtime, broadcast, monkeypatch):
    runtime.settings.inactivity_timeout_minutes = 0.0
    event = {"event_identifier": "evt-standup", "title": "Standup", "has_call_info": True, "start_timestamp": START, "join_url": "https://zoom.us/j/1"}
    key = f"evt-standup@{int(START)}"
    _probe(monkeypatch, [_app()], calendar_event=event)
    await runtime.run_once()
    (first,) = _detected(broadcast)
    assert first["prompt_key"] == f"audio:{ZOOM}:1"
    runtime.dismiss_prompt(first["prompt_key"])
    assert key in runtime._dismissed_prompt_keys

    await _missed_probes(runtime, monkeypatch, 2)
    assert key in runtime._dismissed_prompt_keys
    assert first["prompt_key"] not in runtime._dismissed_prompt_keys
    real_surface = MeetingDetectionRuntime._surface_joinable_calendar_events
    broadcast.reset_mock()
    await real_surface(runtime, [event])
    assert _detected(broadcast) == []

    _probe(monkeypatch, [_app()], calendar_event=event)
    await runtime.run_once()
    (second,) = _detected(broadcast)
    assert second["prompt_key"] == f"audio:{ZOOM}:2"


@pytest.mark.asyncio
async def test_an_undismissed_call_still_prompts_and_carries_a_prompt_key(runtime, broadcast, monkeypatch):
    _probe(monkeypatch, [_app()])
    await runtime.run_once()

    (meeting,) = _detected(broadcast)
    assert meeting["prompt_key"].startswith(f"audio:{ZOOM}:")


@pytest.mark.asyncio
async def test_dismissing_a_call_inside_a_calendar_meeting_also_silences_the_calendar_prompt(runtime, broadcast, monkeypatch):
    event = {"event_identifier": "evt-standup", "title": "Standup", "has_call_info": True, "start_timestamp": START, "join_url": "https://zoom.us/j/1"}
    _probe(monkeypatch, [_app()], calendar_event=event)
    await runtime.run_once()

    (meeting,) = _detected(broadcast)
    assert meeting["prompt_key"] == f"audio:{ZOOM}:1"

    runtime.dismiss_prompt(meeting["prompt_key"])
    real_surface = MeetingDetectionRuntime._surface_joinable_calendar_events
    broadcast.reset_mock()
    await real_surface(runtime, [event])
    assert _detected(broadcast) == []


@pytest.mark.asyncio
async def test_a_dismissed_calendar_prompt_does_not_silence_a_different_call_inside_the_event(runtime, broadcast, monkeypatch):
    event = {"event_identifier": "evt-standup", "title": "Standup", "has_call_info": True, "start_timestamp": START, "join_url": "https://zoom.us/j/1"}
    runtime.dismiss_prompt(f"evt-standup@{int(START)}")
    _probe(monkeypatch, [_app(MEET)], calendar_event=event)

    await runtime.run_once()

    (meeting,) = _detected(broadcast)
    assert meeting["prompt_key"] == f"audio:{MEET}:1"


@pytest.mark.asyncio
async def test_joining_from_the_calendar_prompt_silences_the_first_call_inside_that_event_only(runtime, broadcast, monkeypatch):
    runtime.settings.inactivity_timeout_minutes = 0.0
    runtime.settings.cooldown_minutes = 0.0
    event = {"event_identifier": "evt-standup", "title": "Standup", "has_call_info": True, "start_timestamp": START, "join_url": "https://zoom.us/j/1"}
    key = f"evt-standup@{int(START)}"
    runtime.dismiss_prompt(key, joined=True)
    _probe(monkeypatch, [_app(MEET)], calendar_event=event)
    await runtime.run_once()
    assert _detected(broadcast) == []
    assert key not in runtime._joined_event_keys

    # The joined call ends; a later, different call inside the same event is offered.
    await _missed_probes(runtime, monkeypatch, 2)
    _probe(monkeypatch, [_app(MEET)], calendar_event=event)
    await runtime.run_once()
    (meeting,) = _detected(broadcast)
    assert meeting["prompt_key"] == f"audio:{MEET}:2"


@pytest.mark.asyncio
async def test_a_calendar_prompt_dismissed_without_joining_leaves_no_joined_mark(runtime):
    runtime.dismiss_prompt(f"evt-standup@{int(START)}")

    assert runtime._joined_event_keys == set()


@pytest.mark.asyncio
async def test_an_audio_call_that_outlasts_its_calendar_event_stays_dismissed(runtime, broadcast, monkeypatch):
    runtime.settings.inactivity_timeout_minutes = 0.0
    runtime.settings.cooldown_minutes = 0.0
    event = {"event_identifier": "evt-standup", "title": "Standup", "has_call_info": True, "start_timestamp": START, "join_url": "https://zoom.us/j/1"}
    _probe(monkeypatch, [_app()], calendar_event=event)
    await runtime.run_once()
    (first,) = _detected(broadcast)
    runtime.dismiss_prompt(first["prompt_key"])

    # The event is over, but the same call carries on after a single missed probe.
    await _missed_probes(runtime, monkeypatch, 1)
    broadcast.reset_mock()
    _probe(monkeypatch, [_app()], calendar_event=None)
    await runtime.run_once()

    assert _detected(broadcast) == []


@pytest.mark.asyncio
async def test_each_occurrence_of_a_recurring_event_is_its_own_meeting(runtime, broadcast, monkeypatch):
    monday = {"event_identifier": "evt-daily", "title": "Daily", "has_call_info": True, "start_timestamp": START, "join_url": "https://zoom.us/j/2"}
    tuesday = {**monday, "start_timestamp": START + 86_400}
    runtime.dismiss_prompt(f"evt-daily@{int(START)}")
    real_surface = MeetingDetectionRuntime._surface_joinable_calendar_events

    await real_surface(runtime, [monday])
    assert _detected(broadcast) == []

    await real_surface(runtime, [tuesday])
    (meeting,) = _detected(broadcast)
    assert meeting["prompt_key"] == f"evt-daily@{int(START + 86_400)}"
    assert meeting["calendar_event_id"] == meeting["prompt_key"]


@pytest.mark.asyncio
async def test_a_blank_prompt_key_is_never_an_audio_key(runtime):
    assert runtime._calendar_occurrence_id(None) is None
    assert runtime._calendar_occurrence_id({"event_identifier": "", "join_url": "", "title": ""}) is None
