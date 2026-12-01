import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage

from api.routes.voice_mode import router
from api.services.voice_mode import feed_events, services as voice_services
from api.services.voice_mode.orchestrator.activity import (
    APPROVAL_TTL_SECONDS,
    LINE_LIMIT,
    MAX_ACTIONS,
    MAX_APPROVALS,
    MAX_OVERHEARD_LINES,
    MAX_TRANSCRIPT_LINES,
    SessionActivity,
    describe_tool_call,
)

from .test_voice_mode_orchestrator_runtime import call
from .test_voice_mode_orchestrator_session import scripted  # noqa: F401
from .test_voice_mode_session_core import process


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def activity_with_clock():
    clock = Clock()
    return SessionActivity(clock), clock


def test_the_transcript_keeps_order_roles_and_bounds_an_absurdly_long_line(monkeypatch):
    monkeypatch.setattr("api.services.voice_mode.orchestrator.activity.LINE_LIMIT", 5000)
    activity, clock = activity_with_clock()
    activity.heard("What's on my list?")
    clock.now += 1
    activity.said("x" * 9000)
    lines = activity.snapshot(thinking=False, question=None)["transcript"]
    assert [line["role"] for line in lines] == ["user", "assistant"] and lines[0]["at"] < lines[1]["at"]
    assert len(lines[1]["text"]) == 5000 and lines[1]["text"].endswith("\u2026")


def test_a_written_answer_replaces_the_spoken_line_and_keeps_its_markdown_layout():
    activity, _ = activity_with_clock()
    answer = "## Today\n\n- First  item\n- Second item\n\n\n\n| a | b |\n| - | - |\n| 1 | 2 |"
    activity.said("You had two meetings.", shown=answer)
    text = activity.snapshot(thinking=False, question=None)["transcript"][0]["text"]
    assert text == "## Today\n\n- First item\n- Second item\n\n| a | b |\n| - | - |\n| 1 | 2 |"
    assert len(answer) < LINE_LIMIT


def test_blank_lines_are_not_recorded_and_the_transcript_is_bounded():
    activity, _ = activity_with_clock()
    activity.heard("   ")
    for index in range(MAX_TRANSCRIPT_LINES + 10):
        activity.said(f"line {index}")
    lines = activity.snapshot(thinking=False, question=None)["transcript"]
    assert len(lines) == MAX_TRANSCRIPT_LINES and lines[0]["text"] == "line 10"


def test_overheard_speech_is_shown_as_heard_with_the_reason_it_was_passed_over():
    activity, _ = activity_with_clock()
    activity.overheard("What have they done in the past week?", "not_addressed")
    activity.overheard("Okay then", "too_short")
    activity.overheard("Something else", "a_reason_nobody_listed")
    lines = activity.snapshot(thinking=False, question=None)["transcript"]
    assert [line["role"] for line in lines] == ["overheard"] * 3
    assert lines[0]["text"] == "What have they done in the past week?" and "request for Basil" in lines[0]["note"]
    assert "too short" in lines[1]["note"] and lines[2]["note"] == "Heard, but not acted on"


def test_overheard_speech_is_published_with_its_note_and_never_has_one_when_it_was_acted_on():
    events = []
    activity = SessionActivity(publish=events.append)
    activity.overheard("Is it raining?", "not_addressed")
    activity.heard("What did I do yesterday?")
    overheard, heard = (event["line"] for event in events if event["event_type"] == "voice_mode_line")
    assert overheard["role"] == "overheard" and overheard["note"]
    assert heard["role"] == "user" and "note" not in heard


def test_overheard_chatter_keeps_only_the_latest_lines_and_never_pushes_out_the_conversation():
    activity, _ = activity_with_clock()
    activity.heard("What did I do yesterday?")
    activity.said("You had two meetings.")
    for index in range(MAX_OVERHEARD_LINES + 10):
        activity.overheard(f"chatter {index}", "not_addressed")
    lines = activity.snapshot(thinking=False, question=None)["transcript"]
    overheard = [line["text"] for line in lines if line["role"] == "overheard"]
    assert overheard == [f"chatter {index}" for index in range(10, MAX_OVERHEARD_LINES + 10)]
    assert [line["role"] for line in lines[:2]] == ["user", "assistant"]
    assert activity.snapshot(thinking=False, question=None)["transcript"][-1]["text"] == f"chatter {MAX_OVERHEARD_LINES + 9}"


@pytest.mark.parametrize(
    "name,args,expected",
    [
        ("start_agent_task", {"task_prompt": "Research standing desks and compare three."}, "Started an agent: Research standing desks and compare three."),
        ("find_agent_tasks", {"text": "invoice"}, "Looked up your tasks"),
        ("manage_agent_tasks", {"action": "archive", "task_ids": ["t-1", "t-2"]}, "Archived 2 tasks"),
        ("manage_agent_tasks", {"action": "stop", "task_ids": ["t-1"]}, "Stopped 1 task"),
        ("manage_agent_tasks", {"action": "unarchive", "task_ids": ["t-1"]}, "Restored 1 task"),
        ("reply_to_task", {"task_id": "t-1", "answer": "blue"}, "Passed your answer to the agent"),
        ("query_unified_history", {}, "Looked back through your history"),
        ("ask_to_confirm", {"question": "Stop it?"}, "Asked you to confirm"),
        ("show", {"surface": "task_window"}, "Opened task window"),
        ("something_new", {}, "Worked on your request"),
    ],
)
def test_actions_are_described_in_plain_words_without_ids(name, args, expected):
    label = describe_tool_call(name, args)
    assert label == expected and "t-1" not in label


def test_a_long_task_prompt_is_clipped_in_the_label():
    assert len(describe_tool_call("start_agent_task", {"task_prompt": "word " * 100})) <= 90


def test_an_action_is_working_until_its_result_arrives_then_done_or_failed():
    activity, _ = activity_with_clock()
    activity.tool_event("requested", {"id": "a", "name": "find_agent_tasks", "args": {}})
    activity.tool_event("requested", {"id": "b", "name": "manage_agent_tasks", "args": {"action": "stop", "task_ids": ["t-1"]}})
    assert [item["status"] for item in activity.snapshot(thinking=True, question=None)["actions"]] == ["working", "working"]
    activity.tool_event("finished", {"id": "a", "name": "find_agent_tasks", "status": "success", "result": json.dumps({"success": True})})
    activity.tool_event("finished", {"id": "b", "name": "manage_agent_tasks", "status": "success", "result": json.dumps({"success": False, "error": "refused"})})
    assert [item["status"] for item in activity.snapshot(thinking=False, question=None)["actions"]] == ["done", "failed"]


def test_a_tool_error_status_or_unparseable_result_is_judged_correctly():
    activity, _ = activity_with_clock()
    activity.tool_event("requested", {"id": "a", "name": "find_agent_tasks", "args": {}})
    activity.tool_event("requested", {"id": "b", "name": "query_unified_history", "args": {}})
    activity.tool_event("finished", {"id": "a", "name": "find_agent_tasks", "status": "error", "result": "Error invoking tool"})
    activity.tool_event("finished", {"id": "b", "name": "query_unified_history", "status": "success", "result": "plain text, truncated {"})
    assert [item["status"] for item in activity.snapshot(thinking=False, question=None)["actions"]] == ["failed", "done"]


def test_saying_something_is_not_an_action_and_a_second_ask_in_a_turn_is_not_a_success():
    activity, _ = activity_with_clock()
    activity.tool_event("requested", {"id": "s", "name": "say", "args": {"text": "Hi"}})
    assert activity.snapshot(thinking=False, question=None)["actions"] == []
    activity.tool_event("requested", {"id": "q", "name": "ask_to_confirm", "args": {}})
    activity.tool_event("finished", {"id": "q", "name": "ask_to_confirm", "status": "success", "result": json.dumps({"asked": False, "note": "already asked"})})
    assert activity.snapshot(thinking=False, question=None)["actions"][0]["status"] == "failed"


def test_a_turn_that_ends_leaves_nothing_marked_as_working_and_actions_are_bounded():
    activity, _ = activity_with_clock()
    for index in range(MAX_ACTIONS + 5):
        activity.tool_event("requested", {"id": str(index), "name": "find_agent_tasks", "args": {}})
    activity.settle_working_actions()
    actions = activity.snapshot(thinking=False, question=None)["actions"]
    assert len(actions) == MAX_ACTIONS and {item["status"] for item in actions} == {"failed"}


def test_an_approval_is_shown_until_it_is_resolved_or_old_and_never_exposes_the_task_id():
    activity, clock = activity_with_clock()
    activity.note_approval({"approval_id": "ap-1", "command": "rm -rf build", "reason": "Cleaning up", "agent_task_id": "t-secret"})
    activity.note_approval({"approval_id": "ap-2", "command": "ls", "reason": ""})
    shown = activity.snapshot(thinking=False, question=None)["approvals"]
    assert [item["approval_id"] for item in shown] == ["ap-1", "ap-2"] and "t-secret" not in json.dumps(shown)
    activity.retire_approvals({"ap-1"})
    assert [item["approval_id"] for item in activity.snapshot(thinking=False, question=None)["approvals"]] == ["ap-2"]
    clock.now += APPROVAL_TTL_SECONDS + 1
    activity.retire_approvals(set())
    assert activity.snapshot(thinking=False, question=None)["approvals"] == []


def test_approvals_without_an_id_are_ignored_and_the_list_is_bounded():
    activity, _ = activity_with_clock()
    activity.note_approval({"command": "ls"})
    for index in range(MAX_APPROVALS + 3):
        activity.note_approval({"approval_id": f"ap-{index}", "command": "ls"})
    assert len(activity.approval_ids()) == MAX_APPROVALS and activity.approval_ids()[0] == "ap-3"


@pytest.mark.asyncio
async def test_a_live_turn_shows_what_was_heard_what_was_done_and_what_was_said(scripted):  # noqa: F811
    session = scripted.build(orchestrator_enabled=True)
    scripted.scripted.script = [
        call("start_agent_task", "c1", task_prompt="Summarize the standup notes into five bullets."),
        call("say", "c2", text="I've started on the standup summary."),
    ]
    await process(scripted, "Hey Basil, summarize the standup notes", cued=True)
    snapshot = await session.panel_snapshot()
    assert [(line["role"], line["text"]) for line in snapshot["transcript"]] == [
        ("user", "summarize the standup notes"),
        ("assistant", "I've started on the standup summary."),
    ]
    assert [(item["label"], item["status"]) for item in snapshot["actions"]] == [("Started an agent: Summarize the standup notes into five bullets.", "done")]
    assert snapshot["question"] is None and snapshot["thinking"] is False


@pytest.mark.asyncio
async def test_the_panel_shows_the_open_question_until_it_is_answered(scripted):  # noqa: F811
    session = scripted.build(orchestrator_enabled=True)
    scripted.scripted.script = [call("ask_to_confirm", "c1", question="Stop the export?", task_ids=["t-1"])]
    await process(scripted, "Hey Basil, cancel the export", cued=True)
    assert (await session.panel_snapshot())["question"] == "Stop the export?"
    await process(scripted, "no", cued=True)
    assert (await session.panel_snapshot())["question"] is None


@pytest.mark.asyncio
async def test_a_turn_that_fails_leaves_no_action_stuck_as_working(scripted):  # noqa: F811
    session = scripted.build(orchestrator_enabled=True)
    scripted.scripted.script = [call("find_agent_tasks", "c1", text="invoice"), RuntimeError("model crashed")]
    await process(scripted, "Hey Basil, find the invoice task", cued=True)
    statuses = [item["status"] for item in (await session.panel_snapshot())["actions"]]
    assert statuses and "working" not in statuses


@pytest.mark.asyncio
async def test_a_spoken_request_and_the_spoken_reply_both_feed_the_transcript_with_ids(scripted):  # noqa: F811
    session = scripted.build()
    scripted.scripted.script = [call("say", "c1", text="It's sunny.")]
    await process(scripted, "Hey Basil, what's the weather", cued=True)
    transcript = (await session.panel_snapshot())["transcript"]
    assert [(line["role"], line["text"]) for line in transcript] == [("user", "what's the weather"), ("assistant", "It's sunny.")]
    assert len({line["id"] for line in transcript}) == 2 and all(line["id"].startswith("line-") for line in transcript)


class FakeApprovalRepository:
    def __init__(self, statuses):
        self.statuses = statuses

    async def get_approval(self, approval_id):
        status = self.statuses.get(approval_id)
        return None if status is None else {"id": approval_id, "status": status}


@pytest.mark.asyncio
async def test_an_approval_event_appears_and_disappears_when_the_stored_record_is_resolved(scripted):  # noqa: F811
    session = scripted.build(orchestrator_enabled=True)
    repository = FakeApprovalRepository({"ap-1": "pending"})
    session._directory._knowledge = SimpleNamespace(execution_approval_repository=repository)
    await session._on_broadcast_event({"event_type": "execution_approval_request", "approval_id": "ap-1", "command": "rm -rf build", "reason": "Cleaning up"})
    shown = (await session.panel_snapshot())["approvals"]
    assert [item["approval_id"] for item in shown] == ["ap-1"] and shown[0]["summary"] == "rm -rf build"
    repository.statuses["ap-1"] = "approved"
    assert (await session.panel_snapshot())["approvals"] == []


@pytest.mark.asyncio
async def test_an_approval_with_no_stored_record_stays_until_it_expires(scripted):  # noqa: F811
    session = scripted.build(orchestrator_enabled=True)
    session._directory._knowledge = SimpleNamespace(execution_approval_repository=FakeApprovalRepository({}))
    await session._on_broadcast_event({"event_type": "execution_approval_request", "approval_id": "ap-9", "command": "Change theme", "reason": "Settings"})
    assert len((await session.panel_snapshot())["approvals"]) == 1


@pytest.mark.asyncio
async def test_an_unreadable_approval_record_does_not_break_the_snapshot(scripted):  # noqa: F811
    class Broken:
        async def get_approval(self, approval_id):
            raise RuntimeError("database locked")

    session = scripted.build(orchestrator_enabled=True)
    session._directory._knowledge = SimpleNamespace(execution_approval_repository=Broken())
    await session._on_broadcast_event({"event_type": "execution_approval_request", "approval_id": "ap-1", "command": "ls", "reason": ""})
    assert len((await session.panel_snapshot())["approvals"]) == 1


def live_client():
    app = FastAPI()
    app.include_router(router)
    return TestClient(app)


def test_the_live_route_reports_inactive_when_no_session_is_running(monkeypatch):
    monkeypatch.setattr(voice_services, "_active_session", None)
    body = live_client().get("/voice-mode/live").json()
    assert body == {"active": False, "revision": feed_events.REVISIONS.current, "phase": "idle", "thinking": False, "watching": [], "transcript": [], "actions": [], "question": None, "approvals": []}


def test_the_live_route_reports_the_running_sessions_snapshot(monkeypatch):
    class FakeSession:
        async def panel_snapshot(self):
            return {
                "thinking": True,
                "transcript": [{"role": "user", "text": "hello", "at": 1.0}],
                "actions": [{"id": "a", "label": "Looked up your tasks", "status": "working", "at": 2.0}],
                "question": "Stop it?",
                "approvals": [{"approval_id": "ap-1", "summary": "ls", "reason": ""}],
            }

    monkeypatch.setattr(voice_services, "_active_session", FakeSession())
    body = live_client().get("/voice-mode/live").json()
    assert body["active"] is True and body["thinking"] is True and body["question"] == "Stop it?"
    assert body["transcript"][0]["text"] == "hello" and body["actions"][0]["status"] == "working" and body["approvals"][0]["approval_id"] == "ap-1"


def test_a_session_without_a_panel_snapshot_such_as_enrollment_reports_inactive(monkeypatch):
    monkeypatch.setattr(voice_services, "_active_session", object())
    assert live_client().get("/voice-mode/live").json()["active"] is False


def test_the_live_route_reports_the_session_even_though_the_route_claims_the_slot_with_its_websocket(monkeypatch):
    class FakeSession:
        async def panel_snapshot(self):
            return {"thinking": False, "transcript": [{"role": "user", "text": "recap", "at": 1.0}], "actions": [], "question": None, "approvals": []}

    monkeypatch.setattr(voice_services, "_active_session", None)
    monkeypatch.setattr(voice_services, "_panel_source", None)
    websocket = object()
    assert voice_services.claim_session(websocket) is True
    assert live_client().get("/voice-mode/live").json()["active"] is False
    voice_services.attach_panel_source(websocket, FakeSession())
    assert live_client().get("/voice-mode/live").json()["transcript"][0]["text"] == "recap"
    voice_services.release_session(websocket)
    assert live_client().get("/voice-mode/live").json()["active"] is False and voice_services._panel_source is None


def test_a_panel_source_is_ignored_unless_its_websocket_holds_the_slot(monkeypatch):
    monkeypatch.setattr(voice_services, "_active_session", None)
    monkeypatch.setattr(voice_services, "_panel_source", None)
    voice_services.attach_panel_source(object(), object())
    assert voice_services._panel_source is None
