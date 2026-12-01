"""A command Basil's settings approve without asking leaves the same kind of record in the run as one the user approves by hand."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

import api.dependencies as dependencies_module
from api.core.models.preferences import ExecutionApprovalMode, ToolExecutionSettings
from api.services.agent_processing.lifecycle.runtime import user_interaction_timeline
from api.services.agent_processing.lifecycle.runtime.user_interaction_timeline import (
    AUTOMATIC_APPROVAL_TITLE,
    USER_INTERACTION_DETAIL_KIND,
    build_user_interaction_entry,
)
from api.services.agent_processing.tools.safety import automatic_approval_record
from api.services.agent_processing.tools.safety.automatic_approval_record import (
    MAX_RECORDED_COMMAND_CHARS,
)
from api.services.agent_processing.tools.safety.execution_approval_service import ExecutionApprovalService


@pytest.fixture(autouse=True)
def _clear_announced_requests():
    user_interaction_timeline._pending_asked.clear()
    yield
    user_interaction_timeline._pending_asked.clear()


class _Mutations:
    def __init__(self, store: "_KnowledgeService") -> None:
        self._store = store

    async def update_execution_timeline(self, agent_task_id, timeline):
        self._store.records[agent_task_id].execution_timeline = list(timeline)


class _KnowledgeService:
    def __init__(self) -> None:
        self.records = {"task-1": SimpleNamespace(execution_timeline=[])}
        self.agent_task_service = SimpleNamespace(_mutations=_Mutations(self))

    async def get_agent_task(self, agent_task_id):
        return self.records.get(agent_task_id)

    def interactions(self):
        return [
            entry["metadata"]["user_interaction"]
            for entry in self.records["task-1"].execution_timeline
            if entry.get("detail_kind") == USER_INTERACTION_DETAIL_KIND
        ]


class _WebSocketManager:
    def __init__(self) -> None:
        self.events: list[dict] = []

    async def broadcast(self, event: dict) -> None:
        self.events.append(event)


@pytest.fixture
def knowledge(monkeypatch):
    service = _KnowledgeService()
    monkeypatch.setattr(dependencies_module, "get_sqlite_knowledge_service", lambda: service)
    return service


def _use_mode(monkeypatch, mode, **overrides):
    values = dict(
        approval_mode=mode,
        whitelisted_commands=[],
        auto_approve_read_only=False,
        safe_execution_mode=False,
    )
    values.update(overrides)
    stub = SimpleNamespace(tool_execution=ToolExecutionSettings(**values))
    monkeypatch.setattr("api.services.agent_processing.tools.safety.approval_override.load_preferences", lambda: stub)


async def _run(service, command, context):
    return await service.request_approval_with_outcome(command, context)


def test_automatic_entry_is_an_approved_approval_titled_for_what_happened():
    entry = build_user_interaction_entry(
        interaction_id="auto-1",
        kind="approval",
        prompt="ls -la",
        status="approved",
        response="Read-only command auto-approved",
        automatic=True,
    )

    interaction = entry["metadata"]["user_interaction"]
    assert entry["title"] == AUTOMATIC_APPROVAL_TITLE == "Approved automatically"
    assert interaction["automatic"] is True
    assert interaction["status"] == "approved"
    assert interaction["response"] == "Read-only command auto-approved"


def test_a_manual_approval_is_not_marked_automatic():
    entry = build_user_interaction_entry(interaction_id="m-1", kind="approval", prompt="ls", status="approved")

    assert "automatic" not in entry["metadata"]["user_interaction"]
    assert entry["title"] == "You approved"


@pytest.mark.parametrize(
    ("kind", "status"),
    [("clarification", "answered"), ("approval", "denied"), ("approval", "waiting")],
)
def test_only_an_approved_approval_can_be_automatic(kind, status):
    with pytest.raises(ValueError):
        build_user_interaction_entry(interaction_id="x", kind=kind, prompt="p", status=status, automatic=True)


@pytest.mark.asyncio
async def test_an_always_approved_command_leaves_a_record_with_its_explanation_and_reason(knowledge, monkeypatch):
    _use_mode(monkeypatch, ExecutionApprovalMode.ALWAYS_APPROVE)
    websocket = _WebSocketManager()
    service = ExecutionApprovalService(websocket_manager=websocket)

    outcome = await _run(
        service,
        "git status",
        {"agent_task_id": "task-1", "purpose": "Check which files changed", "execution_type": "shell"},
    )

    assert outcome.approved is True
    [interaction] = knowledge.interactions()
    assert interaction["kind"] == "approval"
    assert interaction["status"] == "approved"
    assert interaction["automatic"] is True
    assert interaction["prompt"] == "git status"
    assert interaction["response"] == "Always approve mode enabled"
    assert interaction["purpose"] == "Check which files changed"
    assert "purpose_missing" not in interaction
    assert interaction["interaction_id"].startswith("auto-")
    assert [event["event_type"] for event in websocket.events] == ["agent_task_step_detail"]


@pytest.mark.asyncio
async def test_a_read_only_command_approved_by_the_setting_is_recorded_with_that_reason(knowledge, monkeypatch):
    _use_mode(monkeypatch, ExecutionApprovalMode.WHITELIST_ONLY, auto_approve_read_only=True)
    service = ExecutionApprovalService()

    outcome = await _run(service, "ls -la", {"agent_task_id": "task-1"})

    assert outcome.approved is True
    [interaction] = knowledge.interactions()
    assert interaction["automatic"] is True
    assert interaction["response"] == "Read-only command auto-approved"
    assert "purpose_missing" not in interaction


@pytest.mark.asyncio
async def test_each_command_gets_its_own_record(knowledge, monkeypatch):
    _use_mode(monkeypatch, ExecutionApprovalMode.ALWAYS_APPROVE)
    service = ExecutionApprovalService()

    for command in ("git status", "git diff", "git log"):
        await _run(service, command, {"agent_task_id": "task-1"})

    interactions = knowledge.interactions()
    assert [interaction["prompt"] for interaction in interactions] == ["git status", "git diff", "git log"]
    assert len({interaction["interaction_id"] for interaction in interactions}) == 3


@pytest.mark.asyncio
async def test_credentials_are_hidden_and_a_very_long_command_is_shortened(knowledge, monkeypatch):
    _use_mode(monkeypatch, ExecutionApprovalMode.ALWAYS_APPROVE)
    service = ExecutionApprovalService()

    await _run(service, "curl -H 'Authorization: Bearer abc123def456ghi789' https://example.com", {"agent_task_id": "task-1"})
    await _run(service, "echo " + "x" * (MAX_RECORDED_COMMAND_CHARS * 2), {"agent_task_id": "task-1"})

    first, second = knowledge.interactions()
    assert "abc123def456ghi789" not in first["prompt"]
    assert "[REDACTED]" in first["prompt"]
    assert len(second["prompt"]) < MAX_RECORDED_COMMAND_CHARS + 100
    assert second["prompt"].endswith("[command shortened]")


@pytest.mark.asyncio
async def test_a_caller_with_no_task_records_nothing_and_still_runs(knowledge, monkeypatch):
    _use_mode(monkeypatch, ExecutionApprovalMode.ALWAYS_APPROVE)
    service = ExecutionApprovalService()

    outcome = await _run(service, "git status", {})
    other = await service.request_approval_with_outcome("git status", None)

    assert outcome.approved is True and other.approved is True
    assert knowledge.interactions() == []


@pytest.mark.asyncio
async def test_a_task_that_is_not_stored_records_nothing_and_still_runs(knowledge, monkeypatch):
    _use_mode(monkeypatch, ExecutionApprovalMode.ALWAYS_APPROVE)
    service = ExecutionApprovalService()

    outcome = await _run(service, "git status", {"agent_task_id": "no-such-task"})

    assert outcome.approved is True
    assert knowledge.interactions() == []


@pytest.mark.asyncio
async def test_a_recording_failure_never_changes_the_verdict(knowledge, monkeypatch):
    _use_mode(monkeypatch, ExecutionApprovalMode.ALWAYS_APPROVE)

    async def _boom(*args, **kwargs):
        raise RuntimeError("storage unavailable")

    monkeypatch.setattr(automatic_approval_record, "record_user_interaction_entry", _boom)
    service = ExecutionApprovalService()

    outcome = await _run(service, "git status", {"agent_task_id": "task-1"})

    assert outcome.approved is True
    assert knowledge.interactions() == []


@pytest.mark.asyncio
async def test_a_blocked_command_is_not_recorded_as_approved(knowledge, monkeypatch):
    _use_mode(monkeypatch, ExecutionApprovalMode.ALWAYS_APPROVE, block_dangerous_patterns=True)
    service = ExecutionApprovalService()

    outcome = await _run(service, "rm -rf /", {"agent_task_id": "task-1"})

    assert outcome.approved is False
    assert knowledge.interactions() == []


@pytest.mark.asyncio
async def test_a_command_that_needs_approval_is_not_recorded_by_this_path(knowledge, monkeypatch):
    _use_mode(monkeypatch, ExecutionApprovalMode.ALWAYS_PROMPT)
    service = ExecutionApprovalService()

    outcome = await _run(service, "git status", {"agent_task_id": "task-1"})

    assert outcome.approved is False
    assert outcome.status == "approval_unavailable"
    assert knowledge.interactions() == []


@pytest.mark.asyncio
async def test_a_command_that_only_reads_is_flagged_read_only_even_when_always_approve_granted_it(knowledge, monkeypatch):
    _use_mode(monkeypatch, ExecutionApprovalMode.ALWAYS_APPROVE)
    service = ExecutionApprovalService()

    await _run(service, "tail -n 5 /tmp/suite.log", {"agent_task_id": "task-1", "execution_type": "shell"})

    [interaction] = knowledge.interactions()
    assert interaction["read_only"] is True


@pytest.mark.asyncio
@pytest.mark.parametrize("command", ["touch /tmp/suite.flag", "git push origin main", "curl -X POST https://example.com/run"])
async def test_a_command_that_changes_something_is_never_flagged_read_only(knowledge, monkeypatch, command):
    _use_mode(monkeypatch, ExecutionApprovalMode.ALWAYS_APPROVE)
    service = ExecutionApprovalService()

    await _run(service, command, {"agent_task_id": "task-1", "execution_type": "shell"})

    [interaction] = knowledge.interactions()
    assert "read_only" not in interaction


@pytest.mark.asyncio
async def test_an_applescript_is_never_flagged_read_only_by_the_shell_check(knowledge, monkeypatch):
    _use_mode(monkeypatch, ExecutionApprovalMode.ALWAYS_APPROVE)
    service = ExecutionApprovalService()

    await _run(service, "ls", {"agent_task_id": "task-1", "execution_type": "applescript"})

    [interaction] = knowledge.interactions()
    assert "read_only" not in interaction


def test_read_only_survives_normalization_only_when_true():
    entry = build_user_interaction_entry(
        interaction_id="auto-2", kind="approval", prompt="ls", status="approved", automatic=True, presentation={"read_only": True}
    )
    assert entry["metadata"]["user_interaction"]["read_only"] is True

    for value in (False, "true", 1, None):
        entry = build_user_interaction_entry(
            interaction_id="auto-3", kind="approval", prompt="ls", status="approved", automatic=True, presentation={"read_only": value}
        )
        assert "read_only" not in entry["metadata"]["user_interaction"]
