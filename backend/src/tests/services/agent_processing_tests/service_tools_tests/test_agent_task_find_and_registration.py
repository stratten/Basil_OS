from __future__ import annotations

import json
import sys
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from agent_task_management_fakes import ACTIVE, make_knowledge, make_task
from api.routes.agent_tasks import utils as agent_task_route_utils
from api.services.agent_processing.lifecycle.execution_graph.service_tooling.optional_tool_registry import register_optional_tools
from api.services.agent_processing.lifecycle.execution_graph.service_tooling.tool_family_catalog import (
    family_names_for_tool_name,
    get_family_names,
)
from api.services.agent_processing.tools.internal_basil_tools.agent_task_management_tool import (
    FIND_TOOL_NAME,
    MANAGE_TOOL_NAME,
    create_agent_task_management_tools,
)

CURRENT_ROOT = "current-root"


@pytest.fixture(autouse=True)
def _no_application_service(monkeypatch):
    monkeypatch.setitem(sys.modules, "api.main", SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace())))


def _world():
    return [
        make_task(CURRENT_ROOT, title="This very task", status=ACTIVE),
        make_task("finished-clean", title="Sample: write a haiku", prompt="Write a haiku about sample data", result="A haiku."),
        make_task("finished-open-item", title="Report", result="Draft ready"),
        make_task("finished-follow-up-due", title="Watching a build", result="Waiting"),
        make_task("running", title="Still going", status=ACTIVE),
        make_task("multi", title="Two turns"),
        make_task("multi-2", root="multi", sequence=1, result="Second answer"),
    ]


def _knowledge(**extra):
    return make_knowledge(
        _world(),
        checklist={"finished-open-item": {"total": 3, "done": 1, "open": 2}, "finished-clean": {"total": 1, "done": 1, "open": 0}},
        due={"finished-follow-up-due": "2026-11-26T09:00:00"},
        **extra,
    )


def _find_tool(knowledge):
    tools = create_agent_task_management_tools(agent_task_id="current-turn", root_task_id=CURRENT_ROOT, submission_service=None, knowledge_service=knowledge)
    return next(tool for tool in tools if tool.name == FIND_TOOL_NAME)


async def _find(knowledge, **kwargs) -> dict:
    return json.loads(await _find_tool(knowledge).coroutine(**kwargs))


@pytest.mark.asyncio
async def test_rows_report_outstanding_work_from_status_checklist_and_scheduled_checks():
    result = await _find(_knowledge())

    rows = {row["id"]: row for row in result["tasks"]}
    assert rows["finished-clean"]["no_outstanding_work"] is True
    assert rows["finished-clean"]["total_checklist_items"] == 1 and rows["finished-clean"]["open_checklist_items"] == 0
    assert rows["finished-open-item"]["no_outstanding_work"] is False
    assert rows["finished-open-item"]["outstanding_work"] == ["2 checklist items still open"]
    assert rows["finished-follow-up-due"]["scheduled_follow_up_due"] == "2026-11-26T09:00:00"
    assert "follow-up check is scheduled" in rows["finished-follow-up-due"]["outstanding_work"][0]
    assert rows["running"]["no_outstanding_work"] is False and "still active" in rows["running"]["outstanding_work"][0]
    assert rows["multi"]["follow_up_turns"] == 1 and rows["multi"]["status"] == "completed"
    assert result["total_matching"] == 6 and result["scan_truncated"] is False


@pytest.mark.asyncio
async def test_the_current_chain_is_flagged_and_never_offered_as_free_of_outstanding_work():
    rows = {row["id"]: row for row in (await _find(_knowledge()))["tasks"]}
    assert rows[CURRENT_ROOT]["is_current_chain"] is True
    assert all(row["is_current_chain"] is False for row_id, row in rows.items() if row_id != CURRENT_ROOT)

    only_free = await _find(_knowledge(), no_outstanding_work=True)
    assert sorted(row["id"] for row in only_free["tasks"]) == ["finished-clean", "multi"]


@pytest.mark.asyncio
async def test_text_matches_every_word_in_the_title_request_or_result():
    result = await _find(_knowledge(), text="HAIKU sample")
    assert [row["id"] for row in result["tasks"]] == ["finished-clean"]

    none = await _find(_knowledge(), text="haiku nothing-like-this")
    assert none["tasks"] == [] and none["total_matching"] == 0


@pytest.mark.asyncio
async def test_archived_choice_and_date_filters_reach_the_database_query():
    knowledge = _knowledge()
    await _find(knowledge, archived="yes", updated_within_days=14, not_updated_for_days=2, status="Active", source="scheduled", has_documents=False)

    call = knowledge.agent_task_service.list_calls[-1]
    assert call["archived"] is True and call["limit"] == 500
    filters = call["filters"]
    assert filters.status == "active" and filters.source == "scheduled" and filters.has_documents is False
    now = datetime.now(timezone.utc)
    assert abs((now - filters.start_date) - timedelta(days=14)) < timedelta(minutes=1)
    assert abs((now - filters.end_date) - timedelta(days=2)) < timedelta(minutes=1)

    await _find(knowledge)
    assert knowledge.agent_task_service.list_calls[-1]["archived"] is False
    await _find(knowledge, archived="any")
    assert knowledge.agent_task_service.list_calls[-1]["archived"] is None


@pytest.mark.asyncio
async def test_an_unknown_source_is_an_error_and_not_an_empty_list():
    result = await _find(_knowledge(), source="carrier-pigeon")
    assert result["success"] is False and "source must be one of" in result["error"]


@pytest.mark.asyncio
async def test_pages_report_whether_more_follow_and_the_scan_limit_is_disclosed():
    knowledge = _knowledge()
    first = await _find(knowledge, limit=2)
    second = await _find(knowledge, limit=2, offset=2)
    assert first["returned"] == 2 and first["more_after_this_page"] is True
    assert second["offset"] == 2 and {row["id"] for row in first["tasks"]}.isdisjoint({row["id"] for row in second["tasks"]})

    original = knowledge.agent_task_service.list_recent_agent_task_summaries

    async def full_scan(**kwargs):
        rows = await original(**kwargs)
        return [dict(rows[0], id=f"task-{index}") for index in range(kwargs["limit"])]

    knowledge.agent_task_service.list_recent_agent_task_summaries = full_scan
    truncated = await _find(knowledge, limit=5)
    assert truncated["scan_truncated"] is True and "older matches may exist" in truncated["note"]


@pytest.mark.asyncio
async def test_a_read_failure_is_reported_instead_of_guessing_no_outstanding_work():
    knowledge = _knowledge()

    async def broken(roots):
        raise RuntimeError("checklist store unavailable")

    knowledge.agent_checklist_repository.counts_for_roots = broken
    result = await _find(knowledge, no_outstanding_work=True)

    assert result["success"] is False and "checklist store unavailable" in result["error"]
    assert "tasks" not in result


@pytest.mark.asyncio
async def test_read_task_id_returns_the_latest_turns_in_full_for_building_a_combined_request(monkeypatch):
    monkeypatch.setattr(agent_task_route_utils, "extract_result_data", lambda turn: (turn.result_data["message"], [], [], None, None))

    result = await _find(_knowledge(), read_task_id="multi-2")

    assert result["success"] is True and result["chain_root_id"] == "multi" and result["is_current_chain"] is False
    assert [turn["id"] for turn in result["turns"]] == ["multi", "multi-2"]
    assert result["turns"][1]["result"] == "Second answer" and result["turns"][0]["request"] == "do the thing"

    missing = await _find(_knowledge(), read_task_id="nope")
    assert missing["success"] is False

    own = await _find(_knowledge(), read_task_id=CURRENT_ROOT)
    assert own["is_current_chain"] is True


def _registered(**factory_fields):
    class _Logger:
        def info(self, *args, **kwargs):
            pass

        def warning(self, *args, **kwargs):
            pass

    tools, tool_map, warnings = [], {}, []
    factory = SimpleNamespace(
        logger=_Logger(),
        profile=None,
        current_agent_task_id="current-turn",
        current_root_task_id=CURRENT_ROOT,
        agent_task_submission_service=SimpleNamespace(),
        **factory_fields,
    )
    register_optional_tools(factory, tools, tool_map, warnings)
    return tools, tool_map, warnings


def test_both_tools_are_registered_for_a_normal_task():
    tools, tool_map, warnings = _registered()

    assert tool_map["agent_tasks.find"].name == FIND_TOOL_NAME == "find_agent_tasks"
    assert tool_map["agent_tasks.manage"].name == MANAGE_TOOL_NAME == "manage_agent_tasks"
    assert {FIND_TOOL_NAME, MANAGE_TOOL_NAME} <= {tool.name for tool in tools}
    assert not any("management" in warning for warning in warnings)


def test_constrained_child_tasks_do_not_get_the_tools():
    tools, tool_map, _ = _registered(allow_delegated_agent=False)

    assert "agent_tasks.find" not in tool_map and "agent_tasks.manage" not in tool_map
    assert not {FIND_TOOL_NAME, MANAGE_TOOL_NAME} & {tool.name for tool in tools}


def test_the_tools_belong_to_the_task_management_family_alone():
    assert family_names_for_tool_name(FIND_TOOL_NAME) == ["task_management"]
    assert family_names_for_tool_name(MANAGE_TOOL_NAME) == ["task_management"]
    assert "task_management" in get_family_names()
