"""Replying to a waiting item from the Pensieve graph: note, answer, follow-up, and checklist decisions."""

from __future__ import annotations

import asyncio
import sqlite3

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.routes import entity_graph_reply
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.agent_processing.shared.agent_run_control import existing_run_control
from api.services.entity_graph import entity_reply


class FakeSubmissionService:
    def __init__(self) -> None:
        self.calls: list[dict] = []

    async def process_agent_task_direct(self, **kwargs):
        self.calls.append(kwargs)
        return {"success": True, "agent_task_id": kwargs.get("agent_task_id")}


async def _drain_background() -> None:
    while entity_reply._background_deliveries:
        await asyncio.gather(*list(entity_reply._background_deliveries))


async def _task_entity(ks: SQLiteKnowledgeService, root_id: str, status: str) -> str:
    await ks.store_agent_task(agent_task_id=root_id, original_prompt=f"Task {root_id}", transcribed_prompt=f"Task {root_id}", status=status)
    entity = await ks.entity_graph_repository.find_by_source("agent_tasks", root_id)
    assert entity is not None, "storing an agent task should put it on the graph"
    return entity["id"]


async def _checklist_item_entity(ks: SQLiteKnowledgeService, root_id: str) -> tuple[str, str, str]:
    ctx = {"agent_task_id": root_id, "root_task_id": root_id}
    await AgentChecklistService(ks).model_add(
        ctx,
        title="Approve vendor invoice",
        status="waiting_user",
        waiting_on="Approve invoice",
        proposal={"kind": "choice", "prompt": "Approve invoice?", "options": ["Yes", "No"]},
    )
    conn = sqlite3.connect(ks.db_path)
    conn.row_factory = sqlite3.Row
    try:
        row = conn.execute("SELECT id, session_id FROM agent_checklist_items LIMIT 1").fetchone()
    finally:
        conn.close()
    entity = await ks.entity_graph_repository.find_by_source("agent_checklist_items", row["id"])
    assert entity is not None
    return entity["id"], row["id"], row["session_id"]


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "entity_reply.db"))


@pytest.mark.asyncio
async def test_reply_to_a_working_run_queues_a_note(ks):
    entity_id = await _task_entity(ks, "root-working", "processing")
    service = FakeSubmissionService()

    context = await entity_reply.reply_context(ks, entity_id)
    assert context["mode"] == "note"

    result = await entity_reply.send_reply(ks, service, entity_id, text="  use the Q4 numbers  ", answer=None, proposal_revision=None)
    assert result["delivery"] == "note"
    assert result["agent_task_id"] == "root-working"
    pending = existing_run_control("root-working").pending()
    assert [note.text for note in pending] == ["use the Q4 numbers"]
    assert service.calls == []


@pytest.mark.asyncio
async def test_reply_to_a_finished_run_starts_a_follow_up_turn(ks):
    entity_id = await _task_entity(ks, "root-done", "completed")
    service = FakeSubmissionService()

    assert (await entity_reply.reply_context(ks, entity_id))["mode"] == "follow_up"
    result = await entity_reply.send_reply(ks, service, entity_id, text="also add the totals", answer=None, proposal_revision=None)
    await _drain_background()

    assert result["delivery"] == "follow_up"
    assert len(service.calls) == 1
    call = service.calls[0]
    assert call["agent_task"] == "also add the totals"
    assert call["root_task_id"] == "root-done"
    assert call["previous_task_id"] == "root-done"
    assert call["agent_task_id"] == result["agent_task_id"] != "root-done"


@pytest.mark.asyncio
async def test_reply_to_a_waiting_run_resumes_it_when_a_checkpoint_exists(ks, monkeypatch):
    entity_id = await _task_entity(ks, "root-waiting", "awaiting_input")
    resumed: list[tuple[str, str]] = []

    async def _has_checkpoint(_service, _turn_id):
        return True

    async def _resume(_service, turn_id, text):
        resumed.append((turn_id, text))

    monkeypatch.setattr(entity_reply, "_has_checkpoint", _has_checkpoint)
    monkeypatch.setattr(entity_reply, "_resume_waiting_run", _resume)
    service = FakeSubmissionService()

    assert (await entity_reply.reply_context(ks, entity_id))["mode"] == "answer"
    result = await entity_reply.send_reply(ks, service, entity_id, text="Yes, go ahead", answer=None, proposal_revision=None)
    await _drain_background()

    assert result["delivery"] == "answer"
    assert resumed == [("root-waiting", "Yes, go ahead")]
    assert service.calls == []


@pytest.mark.asyncio
async def test_reply_to_a_waiting_run_without_a_checkpoint_falls_back_to_a_follow_up(ks, monkeypatch):
    entity_id = await _task_entity(ks, "root-no-checkpoint", "awaiting_input")

    async def _no_checkpoint(_service, _turn_id):
        return False

    monkeypatch.setattr(entity_reply, "_has_checkpoint", _no_checkpoint)
    service = FakeSubmissionService()
    result = await entity_reply.send_reply(ks, service, entity_id, text="Yes", answer=None, proposal_revision=None)
    await _drain_background()
    assert result["delivery"] == "follow_up"
    assert service.calls[0]["previous_task_id"] == "root-no-checkpoint"


@pytest.mark.asyncio
async def test_a_reply_to_a_paused_run_starts_a_follow_up_that_replaces_it(ks):
    paused_id = await _task_entity(ks, "root-paused-reply", "paused")
    service = FakeSubmissionService()

    assert (await entity_reply.reply_context(ks, paused_id))["mode"] == "paused"
    result = await entity_reply.send_reply(ks, service, paused_id, text="carry on, but skip the totals", answer=None, proposal_revision=None)
    await _drain_background()

    assert result["delivery"] == "follow_up"
    assert service.calls[0]["agent_task"] == "carry on, but skip the totals"
    assert service.calls[0]["previous_task_id"] == "root-paused-reply"


@pytest.mark.asyncio
async def test_refusals_for_empty_text_missing_items_and_other_entity_types(ks):
    paused_id = await _task_entity(ks, "root-paused", "paused")
    service = FakeSubmissionService()

    with pytest.raises(entity_reply.EntityReplyError) as empty:
        await entity_reply.send_reply(ks, service, paused_id, text="   ", answer=None, proposal_revision=None)
    assert empty.value.status_code == 422

    with pytest.raises(entity_reply.EntityReplyError) as missing:
        await entity_reply.send_reply(ks, service, "no-such-entity", text="hello", answer=None, proposal_revision=None)
    assert missing.value.status_code == 404

    topic = await ks.entity_graph_repository.upsert_entity(
        entity_type="todo", display_name="Buy milk", source_table="todos", source_record_id="todo-1",
    )
    with pytest.raises(entity_reply.EntityReplyError) as wrong_type:
        await entity_reply.send_reply(ks, service, topic["id"], text="hello", answer=None, proposal_revision=None)
    assert wrong_type.value.status_code == 422

    too_long = "x" * (entity_reply.MAX_REPLY_CHARS + 1)
    with pytest.raises(entity_reply.EntityReplyError) as long_text:
        await entity_reply.send_reply(ks, service, paused_id, text=too_long, answer=None, proposal_revision=None)
    assert long_text.value.status_code == 422


@pytest.mark.asyncio
async def test_checklist_decision_is_staged_submitted_and_delivered_to_the_run(ks):
    root_id = "root-decision"
    await ks.store_agent_task(agent_task_id=root_id, original_prompt="Invoices", transcribed_prompt="Invoices", status="processing")
    entity_id, item_id, session_id = await _checklist_item_entity(ks, root_id)
    service = FakeSubmissionService()

    context = await entity_reply.reply_context(ks, entity_id)
    assert context["mode"] == "decision"
    assert context["item"]["proposal"]["prompt"] == "Approve invoice?"

    result = await entity_reply.send_reply(
        ks, service, entity_id, text=None, answer={"selected": ["Yes"], "text": ""}, proposal_revision=1,
    )
    assert result["delivery"] == "note"
    assert result["decision"] is True
    delivered = existing_run_control(root_id).pending()[-1].text
    assert "Approve invoice?" in delivered
    assert "Yes" in delivered

    items = await ks.agent_checklist_repository.list_items(session_id)
    assert next(item for item in items if item["id"] == item_id)["decision"]["state"] == "submitted"
    assert (await entity_reply.reply_context(ks, entity_id))["mode"] == "submitted"

    # A decision that is with the agent does not stop the user from writing about the item.
    again = await entity_reply.send_reply(ks, service, entity_id, text="Yes, and cc finance", answer=None, proposal_revision=None)
    assert again["delivery"] == "note"
    assert again["decision"] is False
    assert 'About your checklist item "Approve vendor invoice": Yes, and cc finance' in existing_run_control(root_id).pending()[-1].text


@pytest.mark.asyncio
async def test_failed_delivery_returns_the_decision_to_staged(ks):
    root_id = "root-revert"
    await ks.store_agent_task(agent_task_id=root_id, original_prompt="Invoices", transcribed_prompt="Invoices", status="completed")
    entity_id, item_id, session_id = await _checklist_item_entity(ks, root_id)

    # No submission service is available, so the words cannot be delivered.
    with pytest.raises(entity_reply.EntityReplyError) as refused:
        await entity_reply.send_reply(
            ks, None, entity_id, text=None, answer={"selected": ["No"], "text": ""}, proposal_revision=1,
        )
    assert refused.value.status_code == 503
    items = await ks.agent_checklist_repository.list_items(session_id)
    assert next(item for item in items if item["id"] == item_id)["decision"]["state"] == "staged"


@pytest.mark.asyncio
async def test_a_free_text_reply_to_a_decision_item_is_sent_as_the_answer_in_the_users_words(ks):
    root_id = "root-words"
    await ks.store_agent_task(agent_task_id=root_id, original_prompt="Invoices", transcribed_prompt="Invoices", status="processing")
    entity_id, _item_id, _session_id = await _checklist_item_entity(ks, root_id)
    await entity_reply.send_reply(ks, FakeSubmissionService(), entity_id, text="Only if the total is under 5k", answer=None, proposal_revision=None)
    assert "Only if the total is under 5k" in existing_run_control(root_id).pending()[-1].text


def _client(ks, monkeypatch, service) -> TestClient:
    monkeypatch.setattr(entity_graph_reply, "get_sqlite_knowledge_service", lambda: ks)
    app = FastAPI()
    app.state.agent_task_submission_service = service
    app.include_router(entity_graph_reply.router)
    return TestClient(app)


@pytest.mark.asyncio
async def test_routes_report_context_deliver_replies_and_map_refusals(ks, monkeypatch):
    working_id = await _task_entity(ks, "root-route-working", "processing")
    paused_id = await _task_entity(ks, "root-route-paused", "paused")
    client = await asyncio.to_thread(_client, ks, monkeypatch, FakeSubmissionService())

    context = await asyncio.to_thread(client.get, f"/api/v1/graph/entities/{working_id}/reply-context")
    assert context.status_code == 200
    assert context.json()["mode"] == "note"

    sent = await asyncio.to_thread(client.post, f"/api/v1/graph/entities/{working_id}/reply", json={"text": "keep going"})
    assert sent.status_code == 200
    assert sent.json()["delivery"] == "note"

    paused_reply = await asyncio.to_thread(client.post, f"/api/v1/graph/entities/{paused_id}/reply", json={"text": "keep going"})
    assert paused_reply.status_code == 200
    assert paused_reply.json()["delivery"] == "follow_up"

    nothing_to_take_back = await asyncio.to_thread(client.post, f"/api/v1/graph/entities/{working_id}/reply-take-back")
    assert nothing_to_take_back.status_code == 422

    unknown = await asyncio.to_thread(client.post, f"/api/v1/graph/entities/{working_id}/reply", json={"text": "x", "extra": 1})
    assert unknown.status_code == 422
