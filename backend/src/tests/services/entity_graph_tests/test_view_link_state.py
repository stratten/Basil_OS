"""An item drawn only from a link, such as a checklist item seen from its agent task, carries the same decision marks as the item does when the view returns it itself."""

from __future__ import annotations

import sqlite3
from typing import Any, Dict, List

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.entity_graph import entity_reply
from api.services.entity_graph.view_link_state import attach_link_state, entity_state_flags, link_state_fields, parse_metadata
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec


class FakeSubmissionService:
    async def process_agent_task_direct(self, **kwargs):
        return {"success": True, "agent_task_id": kwargs.get("agent_task_id")}


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "view_link_state.db"))


async def _add_item(ks: SQLiteKnowledgeService, title: str) -> str:
    await AgentChecklistService(ks).model_add(
        {"agent_task_id": "root-link", "root_task_id": "root-link"},
        title=title,
        status="waiting_user",
        waiting_on=title,
        proposal={"kind": "choice", "prompt": f"{title}?", "options": ["Yes", "No"]},
    )
    conn = sqlite3.connect(ks.db_path)
    try:
        item_id = conn.execute("SELECT id FROM agent_checklist_items WHERE title = ?", (title,)).fetchone()[0]
    finally:
        conn.close()
    entity = await ks.entity_graph_repository.find_by_source("agent_checklist_items", item_id)
    assert entity is not None
    return entity["id"]


async def _task_with_three_items(ks: SQLiteKnowledgeService) -> Dict[str, str]:
    await ks.store_agent_task(agent_task_id="root-link", original_prompt="Task", transcribed_prompt="Task", status="processing")
    ids = {name: await _add_item(ks, name) for name in ("Open decision", "Staged answer", "Sent answer")}
    await entity_reply.stage_reply(ks, ids["Staged answer"], answer={"selected": ["Yes"], "text": ""}, text=None, proposal_revision=1)
    await entity_reply.stage_reply(ks, ids["Sent answer"], answer={"selected": ["Yes"], "text": ""}, text=None, proposal_revision=1)
    await entity_reply.send_staged(ks, FakeSubmissionService(), [ids["Sent answer"]])
    return ids


async def _links_from_the_task(ks: SQLiteKnowledgeService) -> Dict[str, Dict[str, Any]]:
    result = await GraphViewQueryEngine(ks.db_path).execute(GraphViewSpec(title="Tasks", entity_types=["agent_task"], include_edges=True))
    assert [node["entity_type"] for node in result["nodes"]] == ["agent_task"]
    return {link["display_name"]: link for link in result["nodes"][0]["links"] if link["entity_type"] == "checklist_item"}


async def _returned_items(ks: SQLiteKnowledgeService) -> Dict[str, Dict[str, Any]]:
    result = await GraphViewQueryEngine(ks.db_path).execute(GraphViewSpec(title="Items", entity_types=["checklist_item"], include_edges=True))
    return {node["display_name"]: node for node in result["nodes"]}


@pytest.mark.asyncio
async def test_a_checklist_item_seen_from_its_task_carries_its_decision_marks(ks):
    await _task_with_three_items(ks)
    links = await _links_from_the_task(ks)
    assert set(links) == {"Open decision", "Staged answer", "Sent answer"}
    assert links["Open decision"].get("decision_pending") is True
    assert "decision_staged" not in links["Open decision"]
    assert links["Staged answer"].get("decision_pending") is True
    assert links["Staged answer"].get("decision_staged") is True
    assert links["Sent answer"].get("pending_agent_action") is True
    assert "decision_pending" not in links["Sent answer"]
    assert "decision_staged" not in links["Sent answer"]


@pytest.mark.asyncio
async def test_the_link_marks_match_the_item_when_the_view_returns_the_item_itself(ks):
    await _task_with_three_items(ks)
    links = await _links_from_the_task(ks)
    items = await _returned_items(ks)
    for name, item in items.items():
        for key in ("decision_pending", "decision_staged", "pending_agent_action"):
            assert bool(links[name].get(key)) == bool(item[key]), (name, key)


@pytest.mark.asyncio
async def test_an_item_that_is_in_the_view_passes_its_marks_to_the_links_that_reach_it(ks):
    await _task_with_three_items(ks)
    result = await GraphViewQueryEngine(ks.db_path).execute(GraphViewSpec(title="Both", entity_types=["agent_task", "checklist_item"], include_edges=True))
    task = next(node for node in result["nodes"] if node["entity_type"] == "agent_task")
    links: List[Dict[str, Any]] = [link for link in task["links"] if link["entity_type"] == "checklist_item"]
    by_name = {link["display_name"]: link for link in links}
    assert by_name["Staged answer"].get("decision_staged") is True
    assert by_name["Sent answer"].get("pending_agent_action") is True


def test_the_marks_of_an_item_follow_its_work_state_and_stored_metadata():
    assert entity_state_flags("checklist_item", "waiting_user", {"decision_pending": True, "decision_staged": True}) == {
        "pending_agent_action": False, "paused": False, "decision_staged": True, "decision_pending": True,
    }
    sent = entity_state_flags("checklist_item", "waiting_user", {"decision_pending": True, "decision_staged": True, "decision_submitted": True})
    assert sent["pending_agent_action"] is True and sent["decision_pending"] is False and sent["decision_staged"] is False
    assert entity_state_flags("checklist_item", "done", {"decision_pending": True, "decision_staged": True})["decision_pending"] is False
    assert entity_state_flags("agent_task", "in_progress", {"task_status": "paused"})["paused"] is True
    assert entity_state_flags("checklist_item", "in_progress", {"task_status": "paused"})["paused"] is False
    assert entity_state_flags(None, None, {}) == {"pending_agent_action": False, "paused": False, "decision_staged": False, "decision_pending": False}


def test_a_link_carries_only_the_marks_that_are_set_and_unreadable_metadata_is_empty():
    assert link_state_fields({"decision_pending": True, "paused": False, "unread": None}) == {"decision_pending": True}
    assert link_state_fields({}) == {}
    assert parse_metadata("{not json") == {}
    assert parse_metadata(None) == {}
    assert parse_metadata("[1, 2]") == {}
    assert parse_metadata({"decision_staged": True}) == {"decision_staged": True}


@pytest.mark.asyncio
async def test_a_task_seen_only_through_a_link_carries_its_paused_and_unread_marks(ks):
    await ks.store_agent_task(agent_task_id="task-paused", original_prompt="Task", transcribed_prompt="Task", status="completed")
    entity = await ks.entity_graph_repository.find_by_source("agent_tasks", "task-paused")
    assert entity is not None
    conn = sqlite3.connect(ks.db_path)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("UPDATE agent_tasks SET last_viewed_at = NULL WHERE id = 'task-paused'")
        row = conn.execute(
            "SELECT ge.id, ge.entity_type, ge.source_table, ge.source_record_id, ge.metadata_json, ws.work_state "
            "FROM graph_entities ge LEFT JOIN entity_work_state ws ON ws.entity_id = ge.id WHERE ge.id = ?",
            (entity["id"],),
        ).fetchone()
        neighbors = {row["id"]: dict(row)}
        attach_link_state(conn, neighbors)
    finally:
        conn.close()
    assert neighbors[entity["id"]]["unread"] is True
    assert neighbors[entity["id"]]["paused"] is False
