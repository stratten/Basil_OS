from __future__ import annotations

from types import SimpleNamespace

import pytest

from api.services.agent_processing.tools.safety import execution_approval_service, task_auto_approve
from api.services.agent_processing.tools.safety.task_deletion_approval import (
    APPROVAL_EXECUTION_TYPE,
    MAX_LISTED_TASKS,
    deletion_card_command,
    request_task_deletion_approval,
)

TASKS = [
    {"id": "sample-1", "title": "Sample task one", "status": "completed", "turns": 1},
    {"id": "sample-2", "title": "Sample\ntask   two", "status": "failed", "turns": 3},
]


class _Service:
    """Stands in for ExecutionApprovalService and records what it was asked."""

    instances: list["_Service"] = []
    outcome = SimpleNamespace(approved=True, status="approved", reason="", user_note="")

    def __init__(self, websocket_manager=None) -> None:
        self.websocket_manager = websocket_manager
        self.requests: list[tuple[str, dict]] = []
        _Service.instances.append(self)

    async def request_approval_with_outcome(self, command, context):
        self.requests.append((command, context))
        return _Service.outcome


@pytest.fixture(autouse=True)
def _service(monkeypatch):
    _Service.instances = []
    _Service.outcome = SimpleNamespace(approved=True, status="approved", reason="", user_note="")
    monkeypatch.setattr(execution_approval_service, "ExecutionApprovalService", _Service)
    task_auto_approve.clear_all_task_auto_approve()
    yield
    task_auto_approve.clear_all_task_auto_approve()


async def _ask(**overrides):
    arguments = dict(tasks=TASKS, reason="Clearly sample data", agent_task_id="turn-1", root_task_id="root-1")
    arguments.update(overrides)
    return await request_task_deletion_approval(**arguments)


def test_the_card_names_every_chain_its_turns_and_its_status():
    command = deletion_card_command(TASKS)

    lines = command.splitlines()
    assert lines[0] == "Basil Agent Tasks: delete 2 tasks (4 turns in all)"
    assert lines[1] == '- "Sample task one" (completed) sample-1'
    assert lines[2] == '- "Sample task two" (failed, 3 turns) sample-2'


def test_a_long_batch_lists_the_first_chains_and_counts_the_rest():
    many = [{"id": f"task-{index}", "title": f"Task {index}", "status": "completed", "turns": 1} for index in range(MAX_LISTED_TASKS + 5)]

    lines = deletion_card_command(many).splitlines()

    assert len(lines) == 1 + MAX_LISTED_TASKS + 1
    assert lines[-1] == "- and 5 more"


@pytest.mark.asyncio
async def test_a_card_is_shown_that_nothing_but_the_auto_approve_switch_can_skip():
    approved, note = await _ask()

    assert approved is True and note == "The user approved the deletion."
    command, context = _Service.instances[0].requests[0]
    assert command.startswith("Basil Agent Tasks: delete 2 tasks")
    assert context["require_explicit_approval"] is True
    assert context["execution_type"] == APPROVAL_EXECUTION_TYPE != "shell"
    assert context["purpose_source"] == "basil" and context["agent_task_id"] == "turn-1" and context["root_task_id"] == "root-1"
    assert "permanently delete 2 Agent Tasks" in context["purpose"] and "Clearly sample data" in context["purpose"]


@pytest.mark.asyncio
async def test_the_card_is_skipped_when_the_calling_tasks_auto_approve_switch_is_on():
    task_auto_approve.set_task_auto_approve("root-1", True)

    approved, note = await _ask()

    assert approved is True and "Auto-approve is on" in note
    assert _Service.instances == []


@pytest.mark.asyncio
async def test_another_tasks_auto_approve_switch_does_not_skip_the_card():
    task_auto_approve.set_task_auto_approve("some-other-root", True)

    await _ask()

    assert len(_Service.instances) == 1 and len(_Service.instances[0].requests) == 1


@pytest.mark.asyncio
async def test_denial_says_nothing_was_deleted_and_passes_on_what_the_person_wrote():
    _Service.outcome = SimpleNamespace(approved=False, status="user_denied", reason="", user_note="Keep the budget one")

    approved, note = await _ask()

    assert approved is False
    assert "nothing was deleted" in note and "Keep the budget one" in note and "archive" in note


@pytest.mark.asyncio
async def test_a_timeout_and_an_unavailable_channel_both_leave_everything_intact():
    _Service.outcome = SimpleNamespace(approved=False, status="approval_timed_out", reason="", user_note="")
    approved, note = await _ask()
    assert approved is False and "did not answer in time" in note

    _Service.outcome = SimpleNamespace(approved=False, status="approval_unavailable", reason="", user_note="")
    approved, note = await _ask()
    assert approved is False and "approval_unavailable" in note and "nothing was deleted" in note


@pytest.mark.asyncio
async def test_an_approval_flow_that_raises_counts_as_a_denial(monkeypatch):
    async def explode(self, command, context):
        raise RuntimeError("socket closed")

    monkeypatch.setattr(_Service, "request_approval_with_outcome", explode)

    approved, note = await _ask()

    assert approved is False and "nothing was deleted" in note


@pytest.mark.asyncio
async def test_without_a_running_task_to_ask_for_nothing_is_deleted():
    approved, note = await _ask(agent_task_id=None, root_task_id=None)

    assert approved is False and "nothing was deleted" in note
    assert _Service.instances == []
