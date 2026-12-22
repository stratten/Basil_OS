"""Task items on a graph view report when their next scheduled follow-up check is due."""

from __future__ import annotations

import sqlite3

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.entity_graph.view_follow_ups import follow_up_field, load_next_follow_ups
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "view_follow_up.db"))


async def _add_task(ks: SQLiteKnowledgeService, task_id: str) -> str:
    await ks.store_agent_task(agent_task_id=task_id, original_prompt="Task", transcribed_prompt="Task", status="completed")
    entity = await ks.entity_graph_repository.find_by_source("agent_tasks", task_id)
    assert entity is not None
    return entity["id"]


async def _follow_up(ks: SQLiteKnowledgeService, root_id: str, due_at: str) -> dict:
    return await ks.agent_task_follow_up_repository.create_follow_up(
        root_task_id=root_id,
        source_agent_task_id=root_id,
        instructions="Check the build",
        reason="Build running",
        due_at=due_at,
    )


async def _nodes_by_name(ks: SQLiteKnowledgeService) -> dict:
    result = await GraphViewQueryEngine(ks.db_path).execute(GraphViewSpec(title="Tasks", entity_types=["agent_task"], include_edges=False))
    return {node["display_name"]: node for node in result["nodes"]}


@pytest.mark.asyncio
async def test_a_task_with_a_scheduled_follow_up_reports_its_due_time_in_utc(ks):
    await _add_task(ks, "task-wait")
    await _follow_up(ks, "task-wait", "2026-12-21T18:51:32-05:00")
    nodes = list((await _nodes_by_name(ks)).values())
    assert [node["next_follow_up_at"] for node in nodes] == ["2026-12-21T23:51:32Z"]


@pytest.mark.asyncio
async def test_the_soonest_scheduled_follow_up_wins_and_other_statuses_are_ignored(ks):
    entity_id = await _add_task(ks, "task-many")
    await _follow_up(ks, "task-many", "2026-12-22T10:00:00+00:00")
    await _follow_up(ks, "task-many", "2026-12-21T09:00:00+00:00")
    done = await _follow_up(ks, "task-many", "2026-12-20T09:00:00+00:00")
    conn = sqlite3.connect(ks.db_path)
    try:
        conn.execute("UPDATE agent_task_follow_ups SET status = 'submitted' WHERE id = ?", (done["id"],))
        conn.commit()
        conn.row_factory = sqlite3.Row
        assert load_next_follow_ups(conn, [entity_id]) == {entity_id: "2026-12-21T09:00:00Z"}
    finally:
        conn.close()


@pytest.mark.asyncio
async def test_a_task_without_a_scheduled_follow_up_reports_none_and_an_empty_lookup_is_empty(ks):
    entity_id = await _add_task(ks, "task-idle")
    nodes = await _nodes_by_name(ks)
    assert [node["next_follow_up_at"] for node in nodes.values()] == [None]
    conn = sqlite3.connect(ks.db_path)
    try:
        conn.row_factory = sqlite3.Row
        assert load_next_follow_ups(conn, []) == {}
        assert load_next_follow_ups(conn, [entity_id]) == {}
    finally:
        conn.close()


async def _item_links(ks: SQLiteKnowledgeService, root_id: str) -> list:
    await AgentChecklistService(ks).model_add(
        {"agent_task_id": root_id, "root_task_id": root_id},
        title="Approve vendor invoice",
        status="waiting_user",
        waiting_on="Approve invoice",
        proposal={"kind": "choice", "prompt": "Approve invoice?", "options": ["Yes", "No"]},
    )
    result = await GraphViewQueryEngine(ks.db_path).execute(GraphViewSpec(title="Items", entity_types=["checklist_item"], include_edges=True))
    assert [node["entity_type"] for node in result["nodes"]] == ["checklist_item"]
    return [link for link in result["nodes"][0]["links"] if link["entity_type"] == "agent_task"]


@pytest.mark.asyncio
async def test_a_task_reached_only_through_an_item_link_carries_its_follow_up_due_time(ks):
    await _add_task(ks, "task-linked")
    await _follow_up(ks, "task-linked", "2026-12-21T18:51:32-05:00")
    links = await _item_links(ks, "task-linked")
    assert [link["next_follow_up_at"] for link in links] == ["2026-12-21T23:51:32Z"]


@pytest.mark.asyncio
async def test_a_task_reached_only_through_an_item_link_without_a_follow_up_adds_no_field(ks):
    await _add_task(ks, "task-quiet")
    links = await _item_links(ks, "task-quiet")
    assert len(links) == 1
    assert "next_follow_up_at" not in links[0]


def test_the_link_field_is_only_present_when_there_is_a_due_time():
    assert follow_up_field({"next_follow_up_at": "2026-12-21T23:51:32Z"}) == {"next_follow_up_at": "2026-12-21T23:51:32Z"}
    assert follow_up_field({"next_follow_up_at": None}) == {}
    assert follow_up_field({}) == {}
