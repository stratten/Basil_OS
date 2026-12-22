"""A decision the agent has acted on is history. It must not keep the item looking sent and waiting, and the user must always be able to reply or take back a decision nobody will read."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from typing import Any, Dict, Tuple

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_decisions import decision_awaits_agent
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import get_sync_connection
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.agent_processing.shared.agent_run_control import existing_run_control
from api.services.entity_graph import entity_reply
from api.services.entity_graph.sync import backfill_active_work_ledger


class FakeSubmissionService:
    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def process_agent_task_direct(self, **kwargs):
        self.calls.append(kwargs)
        return {"success": True, "agent_task_id": kwargs.get("agent_task_id")}


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "acted_decisions.db"))


async def _submitted_item(ks: SQLiteKnowledgeService, root_id: str, status: str) -> Tuple[str, str]:
    """A chain in `status` with one waiting item whose decision has been submitted. Returns (graph entity id, item id)."""
    await ks.store_agent_task(agent_task_id=root_id, original_prompt="Task", transcribed_prompt="Task", status=status)
    await AgentChecklistService(ks).model_add(
        {"agent_task_id": root_id, "root_task_id": root_id},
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
    entity_id = entity["id"]
    await entity_reply.stage_reply(ks, entity_id, answer={"selected": ["Yes"], "text": ""}, text=None, proposal_revision=1)
    await entity_reply.send_staged(ks, FakeSubmissionService(), [entity_id])
    while entity_reply._background_deliveries:
        await asyncio.gather(*list(entity_reply._background_deliveries))
    return entity_id, item_id


def _stamp_acted(ks: SQLiteKnowledgeService, item_id: str) -> None:
    conn = sqlite3.connect(ks.db_path)
    try:
        decision = json.loads(conn.execute("SELECT decision_json FROM agent_checklist_items WHERE id = ?", (item_id,)).fetchone()[0])
        decision["acted_at"] = "2026-12-18T15:54:17+00:00"
        conn.execute("UPDATE agent_checklist_items SET decision_json = ? WHERE id = ?", (json.dumps(decision), item_id))
        conn.commit()
    finally:
        conn.close()
    with get_sync_connection(ks.db_path) as sync_conn:
        backfill_active_work_ledger(sync_conn)
        sync_conn.commit()


def _flags(ks: SQLiteKnowledgeService, entity_id: str) -> Dict[str, Any]:
    conn = sqlite3.connect(ks.db_path)
    try:
        raw = conn.execute("SELECT metadata_json FROM graph_entities WHERE id = ?", (entity_id,)).fetchone()[0]
    finally:
        conn.close()
    meta = json.loads(raw)
    return {key: meta.get(key) for key in ("decision_submitted", "pending_agent_action")}


@pytest.mark.asyncio
async def test_a_decision_the_agent_acted_on_no_longer_looks_sent_and_waiting(ks):
    entity_id, item_id = await _submitted_item(ks, "root-acted", "completed")
    assert _flags(ks, entity_id) == {"decision_submitted": True, "pending_agent_action": True}

    _stamp_acted(ks, item_id)

    assert _flags(ks, entity_id) == {"decision_submitted": False, "pending_agent_action": False}
    context = await entity_reply.reply_context(ks, entity_id)
    assert context["mode"] == "follow_up"
    assert context["decision_state"] == "answered"
    assert context["can_take_back"] is False
    items = await ks.agent_checklist_repository.list_items(_session_id(ks, item_id))
    assert not decision_awaits_agent(next(item for item in items if item["id"] == item_id))


def _session_id(ks: SQLiteKnowledgeService, item_id: str) -> str:
    conn = sqlite3.connect(ks.db_path)
    try:
        return conn.execute("SELECT session_id FROM agent_checklist_items WHERE id = ?", (item_id,)).fetchone()[0]
    finally:
        conn.close()


@pytest.mark.asyncio
async def test_the_user_can_reply_to_an_item_whose_decision_was_acted_on(ks):
    entity_id, item_id = await _submitted_item(ks, "root-acted-reply", "completed")
    _stamp_acted(ks, item_id)
    service = FakeSubmissionService()

    result = await entity_reply.send_reply(ks, service, entity_id, text="Hold the confirmation until Monday", answer=None, proposal_revision=None)
    while entity_reply._background_deliveries:
        await asyncio.gather(*list(entity_reply._background_deliveries))

    assert result["delivery"] == "follow_up"
    assert result["decision"] is False
    assert service.calls[-1]["agent_task"] == 'About your checklist item "Approve invoice": Hold the confirmation until Monday'


@pytest.mark.asyncio
async def test_an_acted_decision_cannot_be_staged_again_or_taken_back(ks):
    entity_id, item_id = await _submitted_item(ks, "root-acted-refusals", "completed")
    _stamp_acted(ks, item_id)

    with pytest.raises(entity_reply.EntityReplyError) as staged:
        await entity_reply.stage_reply(ks, entity_id, answer={"selected": ["No"], "text": ""}, text=None, proposal_revision=1)
    assert staged.value.status_code == 409

    with pytest.raises(entity_reply.EntityReplyError) as taken:
        await entity_reply.take_back_decision(ks, entity_id)
    assert taken.value.status_code == 409


@pytest.mark.asyncio
async def test_a_decision_nobody_will_read_can_be_taken_back_to_staged(ks):
    entity_id, item_id = await _submitted_item(ks, "root-stuck", "completed")

    context = await entity_reply.reply_context(ks, entity_id)
    assert context["mode"] == "submitted"
    assert context["can_take_back"] is True

    result = await entity_reply.take_back_decision(ks, entity_id)
    assert result["success"] is True

    after = await entity_reply.reply_context(ks, entity_id)
    assert after["decision_state"] == "staged"
    assert after["mode"] == "decision"
    assert _flags(ks, entity_id) == {"decision_submitted": False, "pending_agent_action": False}


@pytest.mark.asyncio
async def test_a_decision_on_a_working_run_cannot_be_taken_back_because_the_run_may_still_read_it(ks):
    entity_id, _item_id = await _submitted_item(ks, "root-working-decision", "processing")

    context = await entity_reply.reply_context(ks, entity_id)
    assert context["mode"] == "submitted"
    assert context["can_take_back"] is False
    with pytest.raises(entity_reply.EntityReplyError) as refused:
        await entity_reply.take_back_decision(ks, entity_id)
    assert refused.value.status_code == 409


@pytest.mark.asyncio
async def test_a_reply_while_the_turn_is_still_starting_is_held_as_a_note_instead_of_starting_a_second_turn(ks):
    await ks.store_agent_task(agent_task_id="root-starting", original_prompt="Task", transcribed_prompt="Task", status="routing")
    entity = await ks.entity_graph_repository.find_by_source("agent_tasks", "root-starting")
    service = FakeSubmissionService()

    assert (await entity_reply.reply_context(ks, entity["id"]))["mode"] == "note"
    result = await entity_reply.send_reply(ks, service, entity["id"], text="use the Q4 numbers", answer=None, proposal_revision=None)

    assert result["delivery"] == "note"
    assert service.calls == []
    assert [note.text for note in existing_run_control("root-starting").pending()] == ["use the Q4 numbers"]


@pytest.mark.asyncio
async def test_taking_back_a_queued_note_that_carried_decisions_returns_them_to_staged(ks, monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    import api.dependencies as dependencies_module
    from api.routes.agent_tasks import run_control_routes

    entity_id, _item_id = await _submitted_item(ks, "root-cancel-note", "processing")
    [note] = existing_run_control("root-cancel-note").pending()
    assert len(note.decision_item_ids) == 1
    assert (await entity_reply.reply_context(ks, entity_id))["mode"] == "submitted"

    monkeypatch.setattr(dependencies_module, "get_sqlite_knowledge_service", lambda: ks)
    monkeypatch.setattr(run_control_routes, "_get_agent_task_or_raise", AsyncMock(return_value=SimpleNamespace(root_task_id="root-cancel-note")))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(agent_task_submission_service=FakeSubmissionService())))

    response = await run_control_routes.cancel_queued_note("root-cancel-note", note.message_id, request)

    assert response.status == "canceled"
    after = await entity_reply.reply_context(ks, entity_id)
    assert after["decision_state"] == "staged"
    assert after["mode"] == "decision"
