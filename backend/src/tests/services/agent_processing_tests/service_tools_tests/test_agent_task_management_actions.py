from __future__ import annotations

import json
import sys
from types import SimpleNamespace

import pytest

from agent_task_management_fakes import ACTIVE, FakeCanceler, make_knowledge, make_task
from api.services.agent_processing.tools.internal_basil_tools import agent_task_actions
from api.services.agent_processing.tools.internal_basil_tools.agent_task_management_tool import (
    MANAGE_TOOL_NAME,
    create_agent_task_management_tools,
)

CURRENT_TURN = "current-turn"
CURRENT_ROOT = "current-root"


@pytest.fixture(autouse=True)
def _recorders(monkeypatch):
    """Record the broadcasts and the archive cleanup instead of reaching the network and the database."""
    monkeypatch.setitem(sys.modules, "api.main", SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace())))
    recorded = SimpleNamespace(changed=[], follow_ups=[], archive_cleanup=[], approvals=[], approve=True)

    async def changed(action, roots, task_ids):
        recorded.changed.append({"action": action, "roots": sorted(roots), "task_ids": sorted(task_ids)})

    async def follow_ups(roots):
        recorded.follow_ups.append(sorted(roots))

    async def archive_cleanup(knowledge_service, agent_task_id):
        recorded.archive_cleanup.append(agent_task_id)

    async def approval(*, tasks, reason, agent_task_id, root_task_id):
        recorded.approvals.append({"tasks": list(tasks), "reason": reason, "agent_task_id": agent_task_id, "root_task_id": root_task_id})
        return (True, "The user approved the deletion.") if recorded.approve else (False, "The user declined, so nothing was deleted.")

    monkeypatch.setattr(agent_task_actions, "notify_agent_tasks_changed", changed)
    monkeypatch.setattr(agent_task_actions, "notify_follow_ups_changed", follow_ups)
    monkeypatch.setattr(agent_task_actions, "cancel_scheduled_follow_ups_for_archived_chain", archive_cleanup)
    monkeypatch.setattr(agent_task_actions, "request_task_deletion_approval", approval)
    return recorded


@pytest.fixture
def recorded(_recorders):
    return _recorders


def _world():
    return [
        make_task(CURRENT_ROOT, title="This very task", status=ACTIVE),
        make_task("sample-1", title="Sample task one"),
        make_task("sample-2", title="Sample task two"),
        make_task("sample-2-follow-up", root="sample-2", sequence=1),
        make_task("running-1", title="Still working", status=ACTIVE),
        make_task("running-2", title="Waiting on you", status=ACTIVE),
    ]


def _manage_tool(knowledge):
    canceler = FakeCanceler(knowledge.agent_task_service)
    tools = create_agent_task_management_tools(
        agent_task_id=CURRENT_TURN,
        root_task_id=CURRENT_ROOT,
        submission_service=canceler,
        knowledge_service=knowledge,
    )
    return next(tool for tool in tools if tool.name == MANAGE_TOOL_NAME), canceler


async def _manage(tool, **kwargs) -> dict:
    return json.loads(await tool.coroutine(**kwargs))


def _by_id(result):
    return {item["task_id"]: item for item in result["outcomes"]}


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["stop", "archive", "unarchive", "delete"])
async def test_the_callers_own_chain_is_refused_for_every_action(action, recorded):
    knowledge = make_knowledge(_world() + [make_task("current-follow-up", root=CURRENT_ROOT, sequence=1)])
    tool, canceler = _manage_tool(knowledge)

    result = await _manage(tool, action=action, task_ids=[CURRENT_ROOT, "current-follow-up"])

    assert result["success"] is False
    assert {item["outcome"] for item in result["outcomes"]} == {"refused"}
    assert "the task you are running" in result["outcomes"][0]["detail"]
    assert canceler.calls == []
    assert knowledge.agent_task_service.deleted == []
    assert knowledge.agent_task_service.archive_calls == []
    assert recorded.approvals == []
    assert recorded.changed == []


@pytest.mark.asyncio
async def test_archiving_a_running_chain_is_refused_until_it_is_stopped(recorded):
    knowledge = make_knowledge(_world())
    tool, canceler = _manage_tool(knowledge)

    refused = await _manage(tool, action="archive", task_ids=["running-1"])
    assert _by_id(refused)["running-1"]["outcome"] == "refused"
    assert "Stop it first" in _by_id(refused)["running-1"]["detail"]
    assert "running-1" not in knowledge.agent_task_service.archived
    assert recorded.changed == []

    stopped = await _manage(tool, action="stop", task_ids=["running-1"], reason="Duplicate of another task")
    assert _by_id(stopped)["running-1"]["outcome"] == "done"
    assert canceler.calls == [{"id": "running-1", "reason": "Duplicate of another task"}]

    archived = await _manage(tool, action="archive", task_ids=["running-1"])
    assert _by_id(archived)["running-1"]["outcome"] == "done"
    assert "running-1" in knowledge.agent_task_service.archived
    assert recorded.archive_cleanup == ["running-1"]
    assert recorded.changed == [{"action": "archive", "roots": ["running-1"], "task_ids": ["running-1"]}]


@pytest.mark.asyncio
async def test_stop_reports_unchanged_for_a_finished_chain_and_cancels_its_scheduled_checks(recorded):
    knowledge = make_knowledge(_world(), due={"sample-1": "2026-11-25T09:00:00"})
    tool, canceler = _manage_tool(knowledge)

    result = await _manage(tool, action="stop", task_ids=["sample-1"])

    item = _by_id(result)["sample-1"]
    assert item["outcome"] == "unchanged"
    assert "1 scheduled follow-up check was also canceled" in item["detail"]
    assert canceler.calls == []
    assert knowledge.agent_task_follow_up_repository.canceled == [{"root": "sample-1", "reason": "Task stopped"}]
    assert recorded.follow_ups == [["sample-1"]]
    assert result["success"] is True


@pytest.mark.asyncio
async def test_a_chain_that_finishes_before_the_stop_is_reported_as_unchanged_not_done(recorded):
    knowledge = make_knowledge(_world())
    tool, canceler = _manage_tool(knowledge)

    async def finished_first(agent_task_id, reason):
        return {"root_task_id": agent_task_id, "canceled_task_ids": []}

    canceler.cancel_agent_task_durably = finished_first
    result = await _manage(tool, action="stop", task_ids=["running-1"])

    assert _by_id(result)["running-1"]["outcome"] == "unchanged"
    assert "nothing was canceled" in _by_id(result)["running-1"]["detail"]


@pytest.mark.asyncio
async def test_delete_removes_the_whole_chain_once_and_announces_every_task_in_it(recorded):
    knowledge = make_knowledge(_world(), due={"sample-2": "2026-11-25T09:00:00"})
    tool, canceler = _manage_tool(knowledge)

    result = await _manage(tool, action="delete", task_ids=["sample-2-follow-up", "sample-2", "sample-1"], reason="Sample data")

    outcomes = _by_id(result)
    assert {outcomes[task_id]["outcome"] for task_id in ("sample-2-follow-up", "sample-2", "sample-1")} == {"done"}
    assert "2 turns" in outcomes["sample-2"]["detail"]
    assert knowledge.agent_task_service.deleted == [{"id": "sample-2", "cascade": True}, {"id": "sample-1", "cascade": True}]
    assert set(knowledge.agent_task_service.tasks) == {CURRENT_ROOT, "running-1", "running-2"}
    assert recorded.changed == [{"action": "delete", "roots": ["sample-1", "sample-2"], "task_ids": ["sample-1", "sample-2", "sample-2-follow-up"]}]
    assert knowledge.agent_task_follow_up_repository.canceled[0] == {"root": "sample-2", "reason": "Task deleted"}
    assert canceler.calls == []


@pytest.mark.asyncio
async def test_deleting_a_running_chain_stops_it_first(recorded):
    knowledge = make_knowledge(_world())
    tool, canceler = _manage_tool(knowledge)

    result = await _manage(tool, action="delete", task_ids=["running-1"])

    assert _by_id(result)["running-1"]["outcome"] == "done"
    assert [call["id"] for call in canceler.calls] == ["running-1"]
    assert "running-1" not in knowledge.agent_task_service.tasks


@pytest.mark.asyncio
async def test_one_card_lists_every_chain_that_may_be_deleted_and_never_the_callers_own(recorded):
    knowledge = make_knowledge(_world())
    tool, _ = _manage_tool(knowledge)

    result = await _manage(tool, action="delete", task_ids=["sample-1", CURRENT_ROOT, "sample-2", "no-such-task"], reason="Clearly sample data")

    assert len(recorded.approvals) == 1
    approval = recorded.approvals[0]
    assert [entry["id"] for entry in approval["tasks"]] == ["sample-1", "sample-2"]
    assert [entry["turns"] for entry in approval["tasks"]] == [1, 2]
    assert approval["reason"] == "Clearly sample data"
    assert approval["agent_task_id"] == CURRENT_TURN and approval["root_task_id"] == CURRENT_ROOT
    outcomes = _by_id(result)
    assert outcomes[CURRENT_ROOT]["outcome"] == "refused"
    assert outcomes["no-such-task"]["outcome"] == "not_found"
    assert outcomes["sample-1"]["outcome"] == "done" and outcomes["sample-2"]["outcome"] == "done"
    assert [item["task_id"] for item in result["outcomes"]] == ["sample-1", CURRENT_ROOT, "sample-2", "no-such-task"]
    assert result["counts"] == {"done": 2, "refused": 1, "not_found": 1}


@pytest.mark.asyncio
async def test_a_denied_deletion_leaves_everything_in_place_and_says_so(recorded):
    recorded.approve = False
    knowledge = make_knowledge(_world())
    tool, canceler = _manage_tool(knowledge)

    result = await _manage(tool, action="delete", task_ids=["sample-1", "running-1"])

    assert {item["outcome"] for item in result["outcomes"]} == {"refused"}
    assert all("nothing was deleted" in item["detail"] for item in result["outcomes"])
    assert result["success"] is False
    assert knowledge.agent_task_service.deleted == []
    assert canceler.calls == []
    assert set(knowledge.agent_task_service.tasks) == {task.id for task in _world()}
    assert recorded.changed == []


@pytest.mark.asyncio
async def test_stop_archive_and_unarchive_never_ask_for_approval(recorded):
    knowledge = make_knowledge(_world(), archived={"sample-2"})
    tool, _ = _manage_tool(knowledge)

    await _manage(tool, action="archive", task_ids=["sample-1"])
    await _manage(tool, action="unarchive", task_ids=["sample-2"])
    await _manage(tool, action="stop", task_ids=["running-2"])

    assert recorded.approvals == []
    assert knowledge.agent_task_service.archived == {"sample-1"}


@pytest.mark.asyncio
async def test_more_than_fifty_ids_changes_nothing(recorded):
    knowledge = make_knowledge(_world())
    tool, canceler = _manage_tool(knowledge)

    result = await agent_task_actions.manage_tasks(
        agent_task_actions.ManagementEnvironment(knowledge, canceler, CURRENT_ROOT, CURRENT_TURN),
        action="delete",
        task_ids=[f"task-{index}" for index in range(51)],
        reason=None,
    )

    assert result["success"] is False
    assert "At most 50" in result["error"]
    assert recorded.approvals == [] and knowledge.agent_task_service.deleted == []


@pytest.mark.asyncio
async def test_the_tool_schema_refuses_more_than_fifty_ids_and_unknown_actions():
    knowledge = make_knowledge(_world())
    tool, _ = _manage_tool(knowledge)

    with pytest.raises(Exception):
        tool.args_schema(action="delete", task_ids=[f"task-{index}" for index in range(51)])
    with pytest.raises(Exception):
        tool.args_schema(action="purge", task_ids=["sample-1"])
    with pytest.raises(Exception):
        tool.args_schema(action="stop", task_ids=[])


@pytest.mark.asyncio
async def test_a_failure_on_one_chain_is_reported_for_that_chain_and_the_rest_still_proceed(recorded):
    knowledge = make_knowledge(_world())
    tool, _ = _manage_tool(knowledge)
    original = knowledge.agent_task_service.archive_agent_task_chain

    async def flaky(task_id):
        if task_id == "sample-1":
            raise RuntimeError("database is locked")
        return await original(task_id)

    knowledge.agent_task_service.archive_agent_task_chain = flaky
    result = await _manage(tool, action="archive", task_ids=["sample-1", "sample-2"])

    outcomes = _by_id(result)
    assert outcomes["sample-1"]["outcome"] == "failed" and "database is locked" in outcomes["sample-1"]["detail"]
    assert outcomes["sample-2"]["outcome"] == "done"
    assert recorded.changed == [{"action": "archive", "roots": ["sample-2"], "task_ids": ["sample-2", "sample-2-follow-up"]}]


@pytest.mark.asyncio
async def test_empty_and_blank_ids_are_rejected_before_anything_is_looked_up(recorded):
    knowledge = make_knowledge(_world())
    tool, canceler = _manage_tool(knowledge)
    env = agent_task_actions.ManagementEnvironment(knowledge, canceler, CURRENT_ROOT, CURRENT_TURN)

    result = await agent_task_actions.manage_tasks(env, action="archive", task_ids=["", "   "], reason=None)

    assert result["success"] is False and "task_ids is required" in result["error"]
    assert knowledge.agent_task_service.archive_calls == []
