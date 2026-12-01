"""The live pane is pushed revisioned events on the shared bus. These tests cover the events the activity log publishes, the order the broadcaster sends them in, the phases the session derives, and the status change notice."""

import asyncio
import json

import pytest

from api.services.voice_mode import feed_events, pack_installer, services as voice_services
from api.services.voice_mode.feed_events import FeedBroadcaster, RevisionClock
from api.services.voice_mode.orchestrator.activity import SessionActivity

from .test_voice_mode_orchestrator_runtime import call
from .test_voice_mode_orchestrator_session import scripted  # noqa: F401
from .test_voice_mode_session_core import process


def recording_activity():
    events = []
    activity = SessionActivity(publish=events.append, revisions=RevisionClock())
    return activity, events


def kinds(events):
    return [event["event_type"] for event in events]


# ------------------------------------------------------------------ the activity log publishes every change


def test_every_change_is_published_with_the_next_revision_and_the_snapshot_carries_the_last_one():
    activity, events = recording_activity()
    activity.heard("what did I do yesterday")
    activity.said("You wrote the report.")
    activity.set_phase("thinking")
    assert [event["revision"] for event in events] == [1, 2, 3]
    assert kinds(events) == [feed_events.EVENT_LINE, feed_events.EVENT_LINE, feed_events.EVENT_PHASE]
    assert events[0]["line"]["role"] == "user" and events[1]["line"]["id"] != events[0]["line"]["id"]
    snapshot = activity.snapshot(thinking=True, question=None)
    assert snapshot["revision"] == 3 and snapshot["phase"] == "thinking"
    assert [line["id"] for line in snapshot["transcript"]] == [events[0]["line"]["id"], events[1]["line"]["id"]]


def test_a_phase_or_question_that_has_not_changed_publishes_nothing():
    activity, events = recording_activity()
    activity.set_phase("idle")
    activity.set_question(None)
    assert events == []
    activity.set_phase("hearing")
    activity.set_phase("hearing")
    activity.set_question("Stop the export?")
    activity.set_question("Stop the export?")
    activity.set_question(None)
    assert kinds(events) == [feed_events.EVENT_PHASE, feed_events.EVENT_QUESTION, feed_events.EVENT_QUESTION]
    assert [event.get("question") for event in events[1:]] == ["Stop the export?", None]


def test_a_tool_call_is_created_working_and_updated_with_the_task_it_started():
    activity, events = recording_activity()
    activity.tool_event("requested", {"id": "c1", "name": "start_agent_task", "args": {"task_prompt": "Summarize the notes"}})
    assert events[0]["created"] is True and events[0]["action"]["status"] == "working" and events[0]["action"]["task_id"] is None
    activity.tool_event("completed", {"id": "c1", "name": "start_agent_task", "args": {}, "status": "ok", "result": json.dumps({"success": True, "agent_task_id": "task-7"})})
    assert events[1]["created"] is False and events[1]["action"] == {**events[0]["action"], "status": "done", "task_id": "task-7", "task_status": "processing"}
    assert activity.snapshot(thinking=False, question=None)["actions"][0]["task_id"] == "task-7"


def test_a_task_status_change_updates_the_row_that_follows_that_task_and_nothing_else():
    activity, events = recording_activity()
    activity.tool_event("requested", {"id": "c1", "name": "start_agent_task", "args": {}})
    activity.tool_event("completed", {"id": "c1", "name": "start_agent_task", "args": {}, "status": "ok", "result": json.dumps({"success": True, "agent_task_id": "task-7"})})
    activity.tool_event("requested", {"id": "c2", "name": "find_agent_tasks", "args": {}})
    published = len(events)
    activity.set_task_status("task-other", "completed")
    assert len(events) == published
    activity.set_task_status("task-7", "awaiting_user_input")
    assert events[-1]["created"] is False and events[-1]["action"]["task_id"] == "task-7" and events[-1]["action"]["task_status"] == "awaiting_user_input"
    published = len(events)
    activity.set_task_status("task-7", "awaiting_user_input")
    assert len(events) == published
    actions = activity.snapshot(thinking=False, question=None)["actions"]
    assert [action["task_status"] for action in actions] == ["awaiting_user_input", None]


def test_a_task_that_finished_before_its_tool_call_returned_shows_that_status_when_the_row_learns_the_task():
    activity, events = recording_activity()
    activity.tool_event("requested", {"id": "c1", "name": "start_agent_task", "args": {}})
    activity.set_task_status("task-7", "completed")
    activity.tool_event("completed", {"id": "c1", "name": "start_agent_task", "args": {}, "status": "ok", "result": json.dumps({"success": True, "agent_task_id": "task-7"})})
    assert events[-1]["action"]["task_status"] == "completed"


def test_the_remembered_task_statuses_are_bounded():
    activity, _ = recording_activity()
    for index in range(300):
        activity.set_task_status(f"task-{index}", "completed")
    assert len(activity._task_statuses) == 200 and "task-0" not in activity._task_statuses and "task-299" in activity._task_statuses


def test_a_failed_or_unparseable_result_never_attaches_a_task_and_say_is_never_an_action():
    activity, events = recording_activity()
    activity.tool_event("requested", {"id": "c1", "name": "start_agent_task", "args": {}})
    activity.tool_event("completed", {"id": "c1", "name": "start_agent_task", "args": {}, "status": "ok", "result": "not json"})
    activity.tool_event("requested", {"id": "c2", "name": "say", "args": {"text": "hi"}})
    assert events[-1]["action"]["task_id"] is None and len(events) == 2
    assert activity.has_working_actions() is False


def test_a_turn_that_ends_with_a_call_still_working_publishes_it_as_failed():
    activity, events = recording_activity()
    activity.tool_event("requested", {"id": "c1", "name": "find_agent_tasks", "args": {}})
    assert activity.has_working_actions() is True
    activity.settle_working_actions()
    assert events[-1]["action"]["status"] == "failed" and activity.has_working_actions() is False


def test_an_error_is_a_failed_action_and_leaves_the_error_pending_until_cleared():
    activity, events = recording_activity()
    activity.note_error("Voice Mode could not load a model")
    assert events[0]["action"]["status"] == "failed" and events[0]["action"]["label"] == "Voice Mode could not load a model"
    assert activity.error_pending is True
    activity.clear_error()
    assert activity.error_pending is False


def test_approvals_publish_when_they_appear_and_again_when_they_are_resolved():
    activity, events = recording_activity()
    activity.note_approval({"approval_id": "ap-1", "command": "ls", "reason": "list files"})
    assert events[0]["resolved"] is False and events[0]["approval"]["approval_id"] == "ap-1" and events[0]["approval"]["by_voice"] is False
    activity.retire_approvals({"ap-1"})
    assert events[1]["resolved"] is True and events[1]["approval"]["approval_id"] == "ap-1"
    assert activity.snapshot(thinking=False, question=None)["approvals"] == []


def test_ending_the_session_publishes_the_reason_and_two_activities_share_one_revision_clock():
    first_events, second_events = [], []
    clock = RevisionClock()
    first = SessionActivity(publish=first_events.append, revisions=clock)
    second = SessionActivity(publish=second_events.append, revisions=clock)
    first.heard("one")
    second.end("client_stopped")
    assert first_events[0]["revision"] == 1 and second_events[0] == {"event_type": feed_events.EVENT_SESSION_ENDED, "revision": 2, "reason": "client_stopped"}
    assert second.revision == 2


def test_a_publisher_that_raises_never_breaks_the_log():
    def explode(event):
        raise RuntimeError("socket gone")

    activity = SessionActivity(publish=explode, revisions=RevisionClock())
    activity.heard("hello")
    assert activity.snapshot(thinking=False, question=None)["transcript"][0]["text"] == "hello" and activity.revision == 1


# ------------------------------------------------------------------ the broadcaster keeps order


@pytest.mark.asyncio
async def test_the_broadcaster_sends_events_in_publish_order_and_close_flushes_them():
    sent = []

    async def send(event):
        await asyncio.sleep(0.01 if event["n"] == 0 else 0)
        sent.append(event["n"])

    broadcaster = FeedBroadcaster(send)
    broadcaster.start()
    for number in range(5):
        broadcaster.publish({"n": number})
    await broadcaster.close()
    assert sent == [0, 1, 2, 3, 4]


@pytest.mark.asyncio
async def test_a_send_that_fails_does_not_stop_the_events_behind_it_and_publishing_before_start_is_dropped():
    sent = []

    async def send(event):
        if event["n"] == 1:
            raise RuntimeError("one client is gone")
        sent.append(event["n"])

    broadcaster = FeedBroadcaster(send)
    broadcaster.publish({"n": 99})
    broadcaster.start()
    for number in range(3):
        broadcaster.publish({"n": number})
    await broadcaster.close()
    assert sent == [0, 2]
    await broadcaster.close()


# ------------------------------------------------------------------ the session publishes phases, lines and actions


@pytest.fixture
def feed(scripted):  # noqa: F811
    events = []

    async def record(event):
        events.append(event)

    scripted.events = events
    scripted.record = record
    return scripted


async def start_feed(harness, **settings):
    session = harness.build(**settings)
    session._feed._send = harness.record
    session._feed.start()
    return session


def phases(events):
    return [event["phase"] for event in events if event["event_type"] == feed_events.EVENT_PHASE]


@pytest.mark.asyncio
async def test_a_request_publishes_transcribing_thinking_working_and_back_to_idle_in_revision_order(feed):
    session = await start_feed(feed)
    feed.scripted.script = [call("start_agent_task", "c1", task_prompt="Summarize the standup notes into five bullets."), call("say", "c2", text="Started on it.")]
    await process(feed, "Hey Basil, summarize the standup notes", cued=True)
    await session._feed.close()
    events = feed.events
    revisions = [event["revision"] for event in events]
    assert revisions == list(range(revisions[0], revisions[0] + len(revisions)))
    seen = phases(events)
    assert seen[0] == "transcribing" and seen[-1] == "idle"
    assert seen.index("thinking") < seen.index("working") < len(seen) - 1
    lines = [event["line"] for event in events if event["event_type"] == feed_events.EVENT_LINE]
    assert [(line["role"], line["text"]) for line in lines] == [("user", "summarize the standup notes"), ("assistant", "Started on it.")]
    updates = [event["action"] for event in events if event["event_type"] == feed_events.EVENT_ACTION and event["action"]["status"] == "done"]
    assert updates and updates[0]["task_id"] == feed.submitted[0]["agent_task_id"]


@pytest.mark.asyncio
async def test_the_listening_check_shows_as_checking_before_the_orchestrator_takes_the_request(feed):
    session = await start_feed(feed, entry_mode="ambient")
    feed.scripted.script = [call("say", "c1", text="Drafting it.")]
    await process(feed, "draft a note to the landlord about the heating", score=0.9)
    await session._feed.close()
    seen = phases(feed.events)
    assert seen.index("transcribing") < seen.index("checking") < seen.index("thinking") and seen[-1] == "idle"


@pytest.mark.asyncio
async def test_speech_that_is_not_for_basil_shows_hearing_checking_and_only_an_overheard_line(feed):
    session = await start_feed(feed, entry_mode="ambient")
    feed.classifier.verdicts = [False]
    await process(feed, "I wonder what we should have for dinner tonight", score=0.9)
    await session._feed.close()
    assert "checking" in phases(feed.events) and "thinking" not in phases(feed.events)
    lines = [event["line"] for event in feed.events if event["event_type"] == feed_events.EVENT_LINE]
    assert [(line["role"], line["text"]) for line in lines] == [("overheard", "I wonder what we should have for dinner tonight")]


@pytest.mark.asyncio
async def test_the_rising_edge_of_speech_shows_hearing_and_the_falling_edge_ends_it(feed):
    session = await start_feed(feed)
    pcm = b"\x01" + b"\x00\x00" * 1280
    session._segmenter.in_speech = True
    await session._on_audio(pcm)
    await session._on_audio(pcm)
    session._segmenter.in_speech = False
    await session._on_audio(pcm)
    await session._feed.close()
    assert phases(feed.events) == ["hearing", "idle"]


@pytest.mark.asyncio
async def test_a_failure_shows_as_error_until_the_person_speaks_again(feed, monkeypatch):
    from api.services.voice_mode import session_actions

    async def none(usage):
        return None

    monkeypatch.setattr(session_actions, "resolve_local_model", none)
    session = await start_feed(feed)
    await process(feed, "Hey Basil, what's the weather", cued=True)
    assert session._activity.phase == "error"
    pcm = b"\x01" + b"\x00\x00" * 1280
    session._segmenter.in_speech = True
    await session._on_audio(pcm)
    assert session._activity.phase == "hearing" and session._activity.error_pending is False
    session._segmenter.in_speech = False
    await session._on_audio(pcm)
    assert session._activity.phase == "idle"
    await session._feed.close()


@pytest.mark.asyncio
async def test_the_orchestrators_question_is_published_when_asked_and_cleared_when_answered(feed):
    session = await start_feed(feed)
    feed.scripted.script = [call("ask_to_confirm", "c1", question="Stop the export?", task_ids=["t-1"])]
    await process(feed, "Hey Basil, cancel the export", cued=True)
    feed.scripted.script = [call("say", "c2", text="Okay, I've stopped it.")]
    await process(feed, "yes", cued=True)
    await session._feed.close()
    questions = [event["question"] for event in feed.events if event["event_type"] == feed_events.EVENT_QUESTION]
    assert questions == ["Stop the export?", None]


@pytest.mark.asyncio
async def test_closing_the_session_publishes_session_ended_with_the_reason(feed):
    session = await start_feed(feed)
    session._started = True
    session._close_reason = "client_stopped"
    await session._shutdown()
    ended = [event for event in feed.events if event["event_type"] == feed_events.EVENT_SESSION_ENDED]
    assert len(ended) == 1 and ended[0]["reason"] == "client_stopped"


@pytest.mark.asyncio
async def test_an_enrollment_session_never_publishes_phases(feed):
    session = feed.build(mode="enrollment")
    session._feed._send = feed.record
    session._feed.start()
    session._segmenter.in_speech = True
    await session._on_audio(b"\x01" + b"\x00\x00" * 1280)
    await session._feed.close()
    assert feed.events == []


# ------------------------------------------------------------------ the status change notice


@pytest.fixture
def status_events(monkeypatch):
    events = []

    async def record(payload, *, log=None):
        events.append(payload)
        return 1

    monkeypatch.setattr(feed_events, "broadcast_json_text", record)
    return events


async def drain_status_tasks():
    pending = list(feed_events._pending_status_tasks)
    if pending:
        await asyncio.gather(*pending)


@pytest.mark.asyncio
async def test_a_status_change_is_broadcast_without_state_or_revision(status_events):
    feed_events.publish_status_changed()
    await drain_status_tasks()
    assert status_events == [{"event_type": feed_events.EVENT_STATUS_CHANGED}]


@pytest.mark.asyncio
async def test_claiming_and_releasing_the_session_slot_announces_a_status_change(status_events, monkeypatch):
    monkeypatch.setattr(voice_services, "_active_session", None)
    holder = object()
    assert voice_services.claim_session(holder) is True
    assert voice_services.claim_session(object()) is False
    voice_services.release_session(object())
    voice_services.release_session(holder)
    await drain_status_tasks()
    assert [event["event_type"] for event in status_events] == [feed_events.EVENT_STATUS_CHANGED] * 2


@pytest.mark.asyncio
async def test_a_status_change_raised_in_another_thread_reaches_the_loop_it_was_given(status_events):
    loop = asyncio.get_running_loop()
    await loop.run_in_executor(None, feed_events.publish_status_changed, loop)
    await asyncio.sleep(0)
    await drain_status_tasks()
    assert len(status_events) == 1


def test_a_status_change_with_no_loop_and_no_worker_thread_is_dropped_quietly():
    feed_events.publish_status_changed()


@pytest.mark.asyncio
async def test_download_progress_is_announced_at_most_a_few_times_a_second_and_state_changes_always_are(monkeypatch):
    announced = []
    monkeypatch.setattr(pack_installer, "publish_status_changed", lambda loop=None: announced.append(loop))
    now = {"value": 100.0}
    monkeypatch.setattr(pack_installer.time, "monotonic", lambda: now["value"])
    installer = pack_installer.VoicePackInstaller(downloader=lambda *args: None)
    for step in range(10):
        installer._set_progress(step * 1000)
    assert len(announced) == 1
    now["value"] += pack_installer.PROGRESS_ANNOUNCE_SECONDS + 0.01
    installer._set_progress(50_000)
    assert len(announced) == 2
    installer._announce(force=True)
    assert len(announced) == 3
