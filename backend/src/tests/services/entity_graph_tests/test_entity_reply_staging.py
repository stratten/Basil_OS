"""Staging checklist decisions on the Pensieve graph and sending them together, one message per task."""

from __future__ import annotations

import asyncio
import sqlite3
from typing import Dict, List

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.routes import entity_graph_reply
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.agent_processing.shared.agent_run_control import existing_run_control
from api.services.entity_graph import entity_reply


class FakeSubmissionService:
    async def process_agent_task_direct(self, **kwargs):
        return {"success": True, "agent_task_id": kwargs.get("agent_task_id")}


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "entity_reply_staging.db"))


async def _task_with_items(ks: SQLiteKnowledgeService, root_id: str, status: str, titles: List[str]) -> Dict[str, str]:
    """Create a task with one waiting checklist item per title and return the graph entity id of each, by title."""
    await ks.store_agent_task(agent_task_id=root_id, original_prompt=f"Task {root_id}", transcribed_prompt=f"Task {root_id}", status=status)
    ctx = {"agent_task_id": root_id, "root_task_id": root_id}
    for title in titles:
        await AgentChecklistService(ks).model_add(
            ctx,
            title=title,
            status="waiting_user",
            waiting_on=f"Decide {title}",
            proposal={"kind": "choice", "prompt": f"Approve {title}?", "options": ["Yes", "No"]},
        )
    conn = sqlite3.connect(ks.db_path)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute("SELECT id, title FROM agent_checklist_items WHERE title IN ({})".format(",".join("?" for _ in titles)), titles).fetchall()
    finally:
        conn.close()
    entity_ids: Dict[str, str] = {}
    for row in rows:
        entity = await ks.entity_graph_repository.find_by_source("agent_checklist_items", row["id"])
        assert entity is not None
        entity_ids[row["title"]] = entity["id"]
    return entity_ids


def _pending_texts(root_id: str) -> List[str]:
    control = existing_run_control(root_id)
    return [note.text for note in control.pending()] if control else []


async def _stage(ks, entity_id: str, choice: str) -> dict:
    return await entity_reply.stage_reply(ks, entity_id, answer={"selected": [choice], "text": ""}, text=None, proposal_revision=1)


@pytest.mark.asyncio
async def test_staging_keeps_the_answer_on_the_item_without_telling_the_agent_and_can_be_taken_back(ks):
    ids = await _task_with_items(ks, "root-stage", "processing", ["Invoice A"])
    entity_id = ids["Invoice A"]

    staged = await _stage(ks, entity_id, "Yes")
    assert staged["staged"] is True
    context = await entity_reply.reply_context(ks, entity_id)
    assert context["mode"] == "decision"
    assert context["decision_state"] == "staged"
    assert context["item"]["decision"]["answer"]["selected"] == ["Yes"]
    assert _pending_texts("root-stage") == []

    removed = await entity_reply.unstage_reply(ks, entity_id)
    assert removed["changed"] is True
    assert (await entity_reply.reply_context(ks, entity_id))["decision_state"] == "pending"
    assert (await entity_reply.unstage_reply(ks, entity_id))["changed"] is False


@pytest.mark.asyncio
async def test_staged_decisions_under_one_task_go_out_as_one_message(ks):
    ids = await _task_with_items(ks, "root-batch", "processing", ["Invoice A", "Invoice B", "Invoice C"])
    await _stage(ks, ids["Invoice A"], "Yes")
    await _stage(ks, ids["Invoice B"], "No")

    result = await entity_reply.send_staged(ks, FakeSubmissionService(), list(ids.values()))

    assert len(result["sent"]) == 1
    assert result["sent"][0]["delivery"] == "note"
    assert set(result["sent"][0]["sent_entity_ids"]) == {ids["Invoice A"], ids["Invoice B"]}
    assert result["skipped"] == [{"entity_id": ids["Invoice C"], "reason": "not_staged"}]
    messages = _pending_texts("root-batch")
    assert len(messages) == 1
    assert "Approve Invoice A?" in messages[0] and "Approve Invoice B?" in messages[0]
    assert "Approve Invoice C?" not in messages[0]
    assert (await entity_reply.reply_context(ks, ids["Invoice A"]))["mode"] == "submitted"
    assert (await entity_reply.reply_context(ks, ids["Invoice C"]))["mode"] == "decision"


@pytest.mark.asyncio
async def test_a_failed_delivery_leaves_the_decisions_staged_and_still_sends_other_tasks(ks, monkeypatch):
    failing = await _task_with_items(ks, "root-batch-failing", "completed", ["Failing invoice"])
    working = await _task_with_items(ks, "root-batch-working", "processing", ["Working invoice"])
    await _stage(ks, failing["Failing invoice"], "Yes")
    await _stage(ks, working["Working invoice"], "No")

    real_deliver = entity_reply.deliver_to_task

    async def deliver(knowledge_service, submission_service, root_task_id, text, **kwargs):
        if root_task_id == "root-batch-failing":
            raise entity_reply.EntityReplyError(409, "That run could not take the message.")
        return await real_deliver(knowledge_service, submission_service, root_task_id, text, **kwargs)

    monkeypatch.setattr(entity_reply, "deliver_to_task", deliver)

    result = await entity_reply.send_staged(ks, FakeSubmissionService(), [failing["Failing invoice"], working["Working invoice"]])

    assert [group["root_task_id"] for group in result["sent"]] == ["root-batch-working"]
    assert len(result["skipped"]) == 1
    assert result["skipped"][0]["entity_id"] == failing["Failing invoice"]
    assert "could not take the message" in result["skipped"][0]["reason"]
    assert (await entity_reply.reply_context(ks, failing["Failing invoice"]))["decision_state"] == "staged"
    assert (await entity_reply.reply_context(ks, working["Working invoice"]))["mode"] == "submitted"


@pytest.mark.asyncio
async def test_staged_decisions_sent_as_a_note_remember_their_items_so_taking_the_note_back_returns_them(ks):
    ids = await _task_with_items(ks, "root-note-items", "processing", ["Invoice A", "Invoice B"])
    await _stage(ks, ids["Invoice A"], "Yes")
    await _stage(ks, ids["Invoice B"], "No")

    await entity_reply.send_staged(ks, FakeSubmissionService(), list(ids.values()))

    pending = existing_run_control("root-note-items").pending()
    assert len(pending) == 1
    assert len(pending[0].decision_item_ids) == 2


@pytest.mark.asyncio
async def test_staging_refusals_and_non_decision_entities_are_reported(ks):
    ids = await _task_with_items(ks, "root-refuse", "processing", ["Invoice A"])
    task_entity = await ks.entity_graph_repository.find_by_source("agent_tasks", "root-refuse")

    with pytest.raises(entity_reply.EntityReplyError) as empty:
        await entity_reply.stage_reply(ks, ids["Invoice A"], answer=None, text="  ", proposal_revision=None)
    assert empty.value.status_code == 422

    with pytest.raises(entity_reply.EntityReplyError) as wrong_kind:
        await entity_reply.stage_reply(ks, task_entity["id"], answer=None, text="hello", proposal_revision=None)
    assert wrong_kind.value.status_code == 422

    with pytest.raises(entity_reply.EntityReplyError) as stale:
        await entity_reply.stage_reply(ks, ids["Invoice A"], answer={"selected": ["Yes"], "text": ""}, text=None, proposal_revision=9)
    assert stale.value.status_code == 409

    result = await entity_reply.send_staged(ks, FakeSubmissionService(), [task_entity["id"], "no-such-entity"])
    assert result["sent"] == []
    assert {entry["entity_id"] for entry in result["skipped"]} == {task_entity["id"], "no-such-entity"}


def _client(ks, monkeypatch) -> TestClient:
    monkeypatch.setattr(entity_graph_reply, "get_sqlite_knowledge_service", lambda: ks)
    app = FastAPI()
    app.state.agent_task_submission_service = FakeSubmissionService()
    app.include_router(entity_graph_reply.router)
    return TestClient(app)


@pytest.mark.asyncio
async def test_routes_stage_unstage_and_send_staged(ks, monkeypatch):
    ids = await _task_with_items(ks, "root-route-staged", "processing", ["Invoice A"])
    client = await asyncio.to_thread(_client, ks, monkeypatch)
    entity_id = ids["Invoice A"]
    base = f"/api/v1/graph/entities/{entity_id}/reply-draft"

    staged = await asyncio.to_thread(client.put, base, json={"answer": {"selected": ["Yes"], "text": ""}, "proposal_revision": 1})
    assert staged.status_code == 200 and staged.json()["staged"] is True
    removed = await asyncio.to_thread(client.delete, base)
    assert removed.status_code == 200 and removed.json()["changed"] is True
    await asyncio.to_thread(client.put, base, json={"answer": {"selected": ["No"], "text": "later"}, "proposal_revision": 1})

    sent = await asyncio.to_thread(client.post, "/api/v1/graph/replies/send-staged", json={"entity_ids": [entity_id]})
    assert sent.status_code == 200
    assert sent.json()["sent"][0]["sent_entity_ids"] == [entity_id]

    empty = await asyncio.to_thread(client.post, "/api/v1/graph/replies/send-staged", json={"entity_ids": []})
    assert empty.status_code == 422
