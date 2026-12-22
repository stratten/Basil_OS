"""The graph node of a checklist item records whether the user's answer is staged or already sent, and a rebuild of the graph must not lose either."""

from __future__ import annotations

import json
import sqlite3
from typing import Any, Dict

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import get_sync_connection
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.entity_graph import entity_reply
from api.services.entity_graph.sync import backfill_active_work_ledger


class FakeSubmissionService:
    async def process_agent_task_direct(self, **kwargs):
        return {"success": True, "agent_task_id": kwargs.get("agent_task_id")}


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "decision_graph_flags.db"))


async def _waiting_item(ks: SQLiteKnowledgeService) -> str:
    await ks.store_agent_task(agent_task_id="root-flags", original_prompt="Task", transcribed_prompt="Task", status="processing")
    await AgentChecklistService(ks).model_add(
        {"agent_task_id": "root-flags", "root_task_id": "root-flags"},
        title="Approve invoice",
        status="waiting_user",
        waiting_on="Decide the invoice",
        proposal={"kind": "choice", "prompt": "Approve the invoice?", "options": ["Yes", "No"]},
    )
    conn = sqlite3.connect(ks.db_path)
    try:
        item_id = conn.execute("SELECT id FROM agent_checklist_items WHERE title = 'Approve invoice'").fetchone()[0]
    finally:
        conn.close()
    entity = await ks.entity_graph_repository.find_by_source("agent_checklist_items", item_id)
    assert entity is not None
    return entity["id"]


def _flags(ks: SQLiteKnowledgeService, entity_id: str) -> Dict[str, Any]:
    conn = sqlite3.connect(ks.db_path)
    try:
        raw = conn.execute("SELECT metadata_json FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()[0]
    finally:
        conn.close()
    meta = json.loads(raw)
    return {key: meta.get(key) for key in ("decision_staged", "decision_submitted", "pending_agent_action")}


@pytest.mark.asyncio
async def test_staging_and_unstaging_move_the_staged_flag(ks):
    entity_id = await _waiting_item(ks)
    assert _flags(ks, entity_id)["decision_staged"] is False

    await entity_reply.stage_reply(ks, entity_id, answer={"selected": ["Yes"], "text": ""}, text=None, proposal_revision=1)
    assert _flags(ks, entity_id) == {"decision_staged": True, "decision_submitted": False, "pending_agent_action": False}

    await entity_reply.unstage_reply(ks, entity_id)
    assert _flags(ks, entity_id)["decision_staged"] is False


@pytest.mark.asyncio
async def test_sending_replaces_the_staged_flag_with_the_sent_flag(ks):
    entity_id = await _waiting_item(ks)
    await entity_reply.stage_reply(ks, entity_id, answer={"selected": ["Yes"], "text": ""}, text=None, proposal_revision=1)
    await entity_reply.send_staged(ks, FakeSubmissionService(), [entity_id])
    assert _flags(ks, entity_id) == {"decision_staged": False, "decision_submitted": True, "pending_agent_action": True}


@pytest.mark.asyncio
async def test_a_graph_rebuild_keeps_a_sent_decision_and_a_staged_decision(ks):
    sent_id = await _waiting_item(ks)
    await entity_reply.stage_reply(ks, sent_id, answer={"selected": ["Yes"], "text": ""}, text=None, proposal_revision=1)
    await entity_reply.send_staged(ks, FakeSubmissionService(), [sent_id])

    await AgentChecklistService(ks).model_add(
        {"agent_task_id": "root-flags", "root_task_id": "root-flags"},
        title="Approve refund",
        status="waiting_user",
        waiting_on="Decide the refund",
        proposal={"kind": "choice", "prompt": "Approve the refund?", "options": ["Yes", "No"]},
    )
    conn = sqlite3.connect(ks.db_path)
    try:
        refund_id = conn.execute("SELECT id FROM agent_checklist_items WHERE title = 'Approve refund'").fetchone()[0]
    finally:
        conn.close()
    staged_entity = (await ks.entity_graph_repository.find_by_source("agent_checklist_items", refund_id))["id"]
    await entity_reply.stage_reply(ks, staged_entity, answer={"selected": ["No"], "text": ""}, text=None, proposal_revision=1)

    with get_sync_connection(ks.db_path) as conn:
        backfill_active_work_ledger(conn)
        conn.commit()

    assert _flags(ks, sent_id) == {"decision_staged": False, "decision_submitted": True, "pending_agent_action": True}
    assert _flags(ks, staged_entity) == {"decision_staged": True, "decision_submitted": False, "pending_agent_action": False}
