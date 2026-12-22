"""Plain replies (notes and unstructured checklist items) to one task go out as one message, not one follow-up each."""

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
from api.services.entity_graph.entity_reply_messages import PlainReply, send_plain_replies


class RecordingSubmissionService:
    def __init__(self) -> None:
        self.follow_ups: List[str] = []

    async def process_agent_task_direct(self, **kwargs):
        self.follow_ups.append(kwargs["agent_task"])
        return {"success": True, "agent_task_id": kwargs.get("agent_task_id")}


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "plain_batch.db"))


async def _task(ks: SQLiteKnowledgeService, root_id: str, status: str, titles: List[str], with_proposal: bool = False) -> Dict[str, str]:
    await ks.store_agent_task(agent_task_id=root_id, original_prompt=f"Task {root_id}", transcribed_prompt=f"Task {root_id}", status=status)
    ctx = {"agent_task_id": root_id, "root_task_id": root_id}
    for title in titles:
        extra = {"proposal": {"kind": "choice", "prompt": f"Approve {title}?", "options": ["Yes", "No"]}} if with_proposal else {}
        await AgentChecklistService(ks).model_add(ctx, title=title, status="waiting_user", waiting_on=f"Look at {title}", **extra)
    conn = sqlite3.connect(ks.db_path)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute("SELECT id, title FROM agent_checklist_items WHERE title IN ({})".format(",".join("?" for _ in titles)), titles).fetchall()
    finally:
        conn.close()
    ids: Dict[str, str] = {}
    for row in rows:
        entity = await ks.entity_graph_repository.find_by_source("agent_checklist_items", row["id"])
        ids[row["title"]] = entity["id"]
    return ids


async def _settle() -> None:
    pending = list(entity_reply._background_deliveries)
    if pending:
        await asyncio.gather(*pending)


@pytest.mark.asyncio
async def test_many_replies_to_a_finished_task_start_one_follow_up(ks):
    titles = [f"Email {number}" for number in range(1, 6)]
    ids = await _task(ks, "root-review-emails", "completed", titles)
    service = RecordingSubmissionService()

    result = await send_plain_replies(ks, service, [PlainReply(ids[title], f"Reply about {title}") for title in titles])
    await _settle()

    assert len(service.follow_ups) == 1
    for title in titles:
        assert f'About your checklist item "{title}": Reply about {title}' in service.follow_ups[0]
    assert len(result["sent"]) == 1
    assert result["sent"][0]["sent_entity_ids"] == [ids[title] for title in titles]
    assert result["skipped"] == []


@pytest.mark.asyncio
async def test_one_reply_is_sent_exactly_as_a_single_reply_would_be(ks):
    ids = await _task(ks, "root-single", "completed", ["Only email"])
    service = RecordingSubmissionService()
    await send_plain_replies(ks, service, [PlainReply(ids["Only email"], "Do it")])
    await _settle()
    assert service.follow_ups == ['About your checklist item "Only email": Do it']


@pytest.mark.asyncio
async def test_replies_to_a_running_task_are_one_queued_note(ks):
    titles = ["Email A", "Email B"]
    ids = await _task(ks, "root-running", "processing", titles)
    result = await send_plain_replies(ks, RecordingSubmissionService(), [PlainReply(ids[title], f"Note {title}") for title in titles])
    assert len(result["sent"]) == 1 and result["sent"][0]["delivery"] == "note"
    queued = existing_run_control(result["sent"][0]["agent_task_id"]).pending()
    assert len(queued) == 1
    assert "Note Email A" in queued[0].text and "Note Email B" in queued[0].text


@pytest.mark.asyncio
async def test_different_tasks_each_get_their_own_message(ks):
    first = await _task(ks, "root-one", "completed", ["One item"])
    second = await _task(ks, "root-two", "completed", ["Two item"])
    service = RecordingSubmissionService()
    result = await send_plain_replies(ks, service, [PlainReply(first["One item"], "a"), PlainReply(second["Two item"], "b")])
    await _settle()
    assert len(service.follow_ups) == 2
    assert {group["root_task_id"] for group in result["sent"]} == {"root-one", "root-two"}


@pytest.mark.asyncio
async def test_blank_duplicate_unknown_and_questioned_items_are_skipped_without_blocking_the_rest(ks):
    ids = await _task(ks, "root-mixed", "completed", ["Plain A", "Plain B"])
    questioned = await _task(ks, "root-questions", "completed", ["Has question"], with_proposal=True)
    service = RecordingSubmissionService()

    result = await send_plain_replies(ks, service, [
        PlainReply(ids["Plain A"], "First"),
        PlainReply(ids["Plain A"], "Duplicate of A"),
        PlainReply(ids["Plain B"], "   "),
        PlainReply("no-such-entity", "Hello"),
        PlainReply(questioned["Has question"], "Free words"),
    ])
    await _settle()

    assert service.follow_ups == ['About your checklist item "Plain A": First']
    assert [group["sent_entity_ids"] for group in result["sent"]] == [[ids["Plain A"]]]
    reasons = {entry["entity_id"]: entry["reason"] for entry in result["skipped"]}
    assert set(reasons) == {ids["Plain B"], "no-such-entity", questioned["Has question"]}
    assert "question" in reasons[questioned["Has question"]]


@pytest.mark.asyncio
async def test_replies_that_do_not_fit_stay_unsent_and_are_reported(ks, monkeypatch):
    titles = ["Email A", "Email B", "Email C"]
    ids = await _task(ks, "root-budget", "completed", titles)

    class Limits:
        max_chars = 330

    from api.services.entity_graph import entity_reply_messages
    monkeypatch.setattr(entity_reply_messages, "note_limits_for", lambda *_: Limits())
    monkeypatch.setattr(entity_reply, "note_limits_for", lambda *_: Limits())
    service = RecordingSubmissionService()

    result = await send_plain_replies(ks, service, [PlainReply(ids[title], "x" * 40) for title in titles])
    await _settle()

    sent_ids = result["sent"][0]["sent_entity_ids"]
    skipped = {entry["entity_id"]: entry["reason"] for entry in result["skipped"]}
    assert sent_ids and len(sent_ids) < 3
    assert set(skipped) == set(ids.values()) - set(sent_ids)
    assert set(skipped.values()) == {"over_budget"}
    assert len(service.follow_ups) == 1
    assert len(service.follow_ups[0]) <= Limits.max_chars


@pytest.mark.asyncio
async def test_route_sends_plain_replies_and_refuses_an_empty_request(ks, monkeypatch):
    ids = await _task(ks, "root-route", "completed", ["Item A", "Item B"])
    service = RecordingSubmissionService()

    def build() -> TestClient:
        monkeypatch.setattr(entity_graph_reply, "get_sqlite_knowledge_service", lambda: ks)
        app = FastAPI()
        app.state.agent_task_submission_service = service
        app.include_router(entity_graph_reply.router)
        return TestClient(app)

    client = await asyncio.to_thread(build)
    sent = await asyncio.to_thread(
        client.post, "/api/v1/graph/replies/send-plain",
        json={"replies": [{"entity_id": ids["Item A"], "text": "A"}, {"entity_id": ids["Item B"], "text": "B"}]},
    )
    await _settle()
    assert sent.status_code == 200
    assert sent.json()["sent"][0]["sent_entity_ids"] == [ids["Item A"], ids["Item B"]]
    assert len(service.follow_ups) == 1

    empty = await asyncio.to_thread(client.post, "/api/v1/graph/replies/send-plain", json={"replies": []})
    assert empty.status_code == 422
