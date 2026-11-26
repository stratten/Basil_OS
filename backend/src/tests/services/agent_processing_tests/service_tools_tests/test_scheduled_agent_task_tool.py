"""
Tests for the scheduled agent task agent tool.

These tests are written as pytest unit tests (not ad-hoc scripts) so they can
be folded directly into the automated suite as coverage expands.
"""

import json
from contextvars import ContextVar

import pytest
from langchain_core.callbacks import AsyncCallbackHandler
from langchain_core.tracers.context import register_configure_hook

from api.services.agent_processing.tools.internal_basil_tools.checkpoint_tool import CheckpointRequest
from api.services.agent_processing.tools.internal_basil_tools import scheduled_agent_task_tool as tool_module


@pytest.mark.asyncio
async def test_create_scheduled_agent_task_from_prompt_success(monkeypatch):
    """Tool should interpret and persist a scheduled agent task on valid prompt."""

    class FakeScheduledAgentTaskService:
        async def interpret_schedule_prompt(self, user_prompt: str, context_id: str | None = None):
            assert "every day at 8pm" in user_prompt
            assert context_id == "ctx-123"
            return {
                "title": "Daily Inbox Review",
                "agent_task_text": "Review inbox and summarize unanswered emails",
                "schedule_type": "recurring",
                "schedule_config": {"mode": "daily", "time": "20:00"},
                "timezone": "America/New_York",
                "needs_user_confirmation": False,
                "clarification_question": None,
                "confidence": 0.94,
            }

        async def create_scheduled_agent_task(
            self,
            *,
            title: str,
            agent_task_text: str,
            schedule_type: str,
            schedule_config: dict,
            timezone_name: str,
            source_type: str = "manual",
            is_active: bool = True,
        ):
            assert title == "Daily Inbox Review"
            assert agent_task_text.startswith("Review inbox")
            assert schedule_type == "recurring"
            assert schedule_config["mode"] == "daily"
            assert timezone_name == "America/New_York"
            assert source_type == "smart"
            assert is_active is True
            return {
                "id": "sched-001",
                "title": title,
                "agent_task_text": agent_task_text,
                "schedule_type": schedule_type,
                "schedule_config": schedule_config,
                "timezone": timezone_name,
                "source_type": source_type,
                "is_active": is_active,
            }

    monkeypatch.setattr(tool_module, "ScheduledAgentTaskService", FakeScheduledAgentTaskService)

    raw = await tool_module._create_scheduled_agent_task_impl(
        prompt="I want you to review my emails every day at 8pm and summarize unanswered messages.",
        context_id="ctx-123",
        is_active=True,
    )
    payload = json.loads(raw)
    assert payload["success"] is True
    assert payload["scheduled_agent_task"]["id"] == "sched-001"
    assert payload["scheduled_agent_task"]["source_type"] == "smart"


@pytest.mark.asyncio
async def test_create_scheduled_agent_task_from_prompt_requests_clarification(monkeypatch):
    """Tool should trigger checkpoint when the interpreter needs clarification."""

    class FakeScheduledAgentTaskService:
        async def interpret_schedule_prompt(self, user_prompt: str, context_id: str | None = None):
            raise ValueError("Need clarification (context_id=ctx-clarify): Which timezone should I use?")

    monkeypatch.setattr(tool_module, "ScheduledAgentTaskService", FakeScheduledAgentTaskService)

    with pytest.raises(CheckpointRequest) as exc:
        await tool_module._create_scheduled_agent_task_impl(
            prompt="Check my emails every evening and summarize unanswered threads.",
            context_id=None,
            is_active=True,
        )

    checkpoint_data = exc.value.checkpoint_data
    assert checkpoint_data["input_type"] == "text"
    assert "timezone" in checkpoint_data["prompt"].lower()
    assert "ctx-clarify" in checkpoint_data.get("context_summary", "")


class _ToolRunRecorder(AsyncCallbackHandler):
    """Records every tool run LangChain starts, as an agent's own callbacks would see it."""

    def __init__(self) -> None:
        self.started: list[str] = []

    async def on_tool_start(self, serialized, input_str, **kwargs):
        self.started.append(str((serialized or {}).get("name")))


@pytest.mark.asyncio
async def test_asking_for_clarification_never_starts_a_nested_tool_run_on_the_event_loop(monkeypatch):
    """A nested synchronous tool run blocks the event loop thread until its callbacks finish, which froze the whole backend for good on 2026-11-25. The question must be raised without one."""
    recorder = _ToolRunRecorder()
    recorder_var: ContextVar = ContextVar("scheduled_tool_test_recorder", default=None)
    register_configure_hook(recorder_var, True)
    recorder_var.set(recorder)

    class FakeScheduledAgentTaskService:
        async def interpret_schedule_prompt(self, user_prompt: str, context_id: str | None = None):
            raise ValueError("Need clarification (context_id=ctx-clarify): When should this run?")

    monkeypatch.setattr(tool_module, "ScheduledAgentTaskService", FakeScheduledAgentTaskService)

    with pytest.raises(CheckpointRequest) as exc:
        await tool_module._create_scheduled_agent_task_impl(prompt="Check my email.", context_id=None, is_active=True)

    assert recorder.started == []
    assert exc.value.checkpoint_data["prompt"] == "When should this run?"
    assert exc.value.checkpoint_data["input_type"] == "text"



class _RecordingScheduleService:
    created = 0

    async def interpret_schedule_prompt(self, user_prompt: str, context_id: str | None = None):
        return {
            "title": "Check",
            "agent_task_text": "Run the check",
            "schedule_type": "recurring",
            "schedule_config": {"mode": "interval", "minutes": 30},
            "timezone": "America/New_York",
        }

    async def create_scheduled_agent_task(self, **kwargs):
        type(self).created += 1
        return {"id": "sched-new", **kwargs}


def _patch_origin(monkeypatch, origin_type):
    from types import SimpleNamespace

    monkeypatch.setattr(tool_module, "get_current_agent_context", lambda: {"agent_task_id": "task-1"})

    class FakeKnowledgeService:
        async def get_agent_task(self, agent_task_id):
            assert agent_task_id == "task-1"
            return SimpleNamespace(origin_type=origin_type)

    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: FakeKnowledgeService())
    monkeypatch.setattr(tool_module, "ScheduledAgentTaskService", _RecordingScheduleService)
    _RecordingScheduleService.created = 0


@pytest.mark.asyncio
async def test_a_scheduled_run_cannot_create_another_schedule(monkeypatch):
    _patch_origin(monkeypatch, "scheduled_task")
    payload = json.loads(await tool_module._create_scheduled_agent_task_impl("Every 30 minutes, check the network"))
    assert payload["success"] is False and "run of an existing schedule" in payload["error"] and "Do the work" in payload["error"]
    assert _RecordingScheduleService.created == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("origin_type", [None, "conversation", "agent_follow_up"])
async def test_other_tasks_can_still_create_schedules(monkeypatch, origin_type):
    _patch_origin(monkeypatch, origin_type)
    payload = json.loads(await tool_module._create_scheduled_agent_task_impl("Every 30 minutes, check the network"))
    assert payload["success"] is True and _RecordingScheduleService.created == 1


def test_interpretation_prompt_keeps_recurrence_wording_out_of_the_task_text():
    from api.services.scheduled_agent_tasks.scheduled_agent_task_service_components.schedule_interpretation import build_interpretation_prompt

    prompt = build_interpretation_prompt("Every 30 minutes, check the network", user_timezone="America/New_York", user_now_iso="2026-10-22T12:30:00-04:00")
    assert "Remove the timing and recurrence wording" in prompt and "fresh task with no memory" in prompt
