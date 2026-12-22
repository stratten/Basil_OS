"""A checklist item's graph node says whether it has an open structured decision, which is what the Constellation's attention ring and decision triage are built on."""

from __future__ import annotations

import json
import sqlite3
from typing import Any, Optional

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import get_sync_connection
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.entity_graph import entity_reply
from api.services.entity_graph.sync import backfill_active_work_ledger
from api.services.entity_graph.view_query import GraphRenderPredicate, GraphViewQueryEngine, GraphViewSpec

CONTEXT = {"agent_task_id": "root-pending", "root_task_id": "root-pending"}
PROPOSAL = {"kind": "choice", "prompt": "Approve it?", "options": ["Yes", "No"]}


class FakeSubmissionService:
    async def process_agent_task_direct(self, **kwargs):
        return {"success": True, "agent_task_id": kwargs.get("agent_task_id")}


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "decision_pending.db"))


async def _add(ks: SQLiteKnowledgeService, title: str, *, status: str = "waiting_user", proposal: Optional[dict] = PROPOSAL) -> str:
    if not _task_exists(ks):
        await ks.store_agent_task(agent_task_id="root-pending", original_prompt="Task", transcribed_prompt="Task", status="processing")
    kwargs: dict[str, Any] = {"title": title, "status": status, "waiting_on": "Decide" if status == "waiting_user" else ""}
    if proposal:
        kwargs["proposal"] = proposal
    await AgentChecklistService(ks).model_add(CONTEXT, **kwargs)
    conn = sqlite3.connect(ks.db_path)
    try:
        item_id = conn.execute("SELECT id FROM agent_checklist_items WHERE title = ?", (title,)).fetchone()[0]
    finally:
        conn.close()
    entity = await ks.entity_graph_repository.find_by_source("agent_checklist_items", item_id)
    assert entity is not None
    return entity["id"]


def _task_exists(ks: SQLiteKnowledgeService) -> bool:
    conn = sqlite3.connect(ks.db_path)
    try:
        return conn.execute("SELECT 1 FROM agent_tasks WHERE id = 'root-pending'").fetchone() is not None
    finally:
        conn.close()


def _pending(ks: SQLiteKnowledgeService, entity_id: str) -> Any:
    conn = sqlite3.connect(ks.db_path)
    try:
        raw = conn.execute("SELECT metadata_json FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()[0]
    finally:
        conn.close()
    return json.loads(raw).get("decision_pending")


@pytest.mark.asyncio
async def test_an_unanswered_decision_is_pending_and_a_waiting_item_without_one_is_not(ks):
    asking = await _add(ks, "Approve invoice")
    plain = await _add(ks, "Wait for the vendor", proposal=None)
    assert _pending(ks, asking) is True
    assert _pending(ks, plain) is False


@pytest.mark.asyncio
async def test_a_staged_answer_stays_pending_until_it_is_sent_and_then_stops_being_pending(ks):
    entity_id = await _add(ks, "Approve invoice")
    await entity_reply.stage_reply(ks, entity_id, answer={"selected": ["Yes"], "text": ""}, text=None, proposal_revision=1)
    assert _pending(ks, entity_id) is True

    await entity_reply.send_staged(ks, FakeSubmissionService(), [entity_id])
    assert _pending(ks, entity_id) is False


@pytest.mark.asyncio
async def test_an_item_that_is_no_longer_waiting_on_the_user_is_not_pending(ks):
    entity_id = await _add(ks, "Approve invoice")
    assert _pending(ks, entity_id) is True
    conn = sqlite3.connect(ks.db_path)
    try:
        item_id = conn.execute("SELECT id FROM agent_checklist_items WHERE title = 'Approve invoice'").fetchone()[0]
    finally:
        conn.close()
    await AgentChecklistService(ks).model_update(CONTEXT, item=item_id, changes={"status": "done", "done_basis": "Approved by the user"})
    assert _pending(ks, entity_id) is False


@pytest.mark.asyncio
async def test_the_query_exposes_the_flag_and_a_render_rule_can_match_it(ks):
    asking = await _add(ks, "Approve invoice")
    plain = await _add(ks, "Wait for the vendor", proposal=None)
    result = await GraphViewQueryEngine(ks.db_path).execute(
        GraphViewSpec(title="Waiting", entity_types=["checklist_item"], waiting_on_user_only=True, include_edges=False)
    )
    by_entity = {node["id"]: node for node in result["nodes"]}
    assert by_entity[asking]["decision_pending"] is True
    assert by_entity[plain]["decision_pending"] is False
    assert GraphRenderPredicate(decision_pending=True).decision_pending is True


@pytest.mark.asyncio
async def test_the_backfill_repairs_a_node_written_before_the_flag_existed(ks):
    entity_id = await _add(ks, "Approve invoice")
    conn = sqlite3.connect(ks.db_path)
    try:
        raw = conn.execute("SELECT metadata_json FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()[0]
        meta = json.loads(raw)
        meta.pop("decision_pending")
        conn.execute("UPDATE graph_entities SET metadata_json = ? WHERE id = ?", (json.dumps(meta), entity_id))
        conn.commit()
    finally:
        conn.close()
    assert _pending(ks, entity_id) is None

    with get_sync_connection(ks.db_path) as sync_conn:
        counts = backfill_active_work_ledger(sync_conn, limit=1)
        sync_conn.commit()
    assert counts["checklist_items"] >= 1
    assert _pending(ks, entity_id) is True
