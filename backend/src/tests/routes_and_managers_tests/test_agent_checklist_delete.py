"""Deleting a checklist item removes it, its links, and its graph node for good, and nothing blocks it."""

import asyncio

import pytest
from fastapi.testclient import TestClient

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.dependencies import get_sqlite_knowledge_service
from api.main import app

BASE = "/api/v1/agent-tasks"


@pytest.fixture
def service(tmp_path, monkeypatch: pytest.MonkeyPatch):
    knowledge_service = SQLiteKnowledgeService(tmp_path / "checklist-delete.db")
    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: knowledge_service)
    app.dependency_overrides[get_sqlite_knowledge_service] = lambda: knowledge_service
    published: list = []

    async def capture(self, message):
        published.append(message)

    monkeypatch.setattr(
        "api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster.AgentTaskEventBroadcaster.broadcast", capture
    )
    knowledge_service.published = published
    asyncio.run(knowledge_service.store_agent_task(agent_task_id="root-a", original_prompt="Insurance", transcribed_prompt="Insurance", status="completed"))
    asyncio.run(knowledge_service.store_agent_task(agent_task_id="root-b", original_prompt="Other", transcribed_prompt="Other", status="completed"))
    try:
        yield knowledge_service
    finally:
        app.dependency_overrides.pop(get_sqlite_knowledge_service, None)


@pytest.fixture
def client(service) -> TestClient:
    return TestClient(app)


def _add(client, title="Book a GP visit", task="root-a", **extra):
    return client.post(f"{BASE}/{task}/checklist/items", json={"title": title, **extra}).json()["item"]


def _count(service, sql, *params):
    with get_sync_connection(service.db_path) as conn:
        return conn.execute(sql, params).fetchone()[0]


def test_delete_removes_the_item_its_refs_its_log_and_its_graph_node(client, service):
    item = _add(client, refs=[{"source_system": "gmail", "ref_kind": "thread", "external_id": "thread-1", "label": "Thread"}])
    assert _count(service, "SELECT COUNT(*) FROM graph_entities WHERE source_table = 'agent_checklist_items' AND source_record_id = ?", item["id"]) == 1
    assert _count(service, "SELECT COUNT(*) FROM graph_edges") >= 1

    response = client.delete(f"{BASE}/root-a/checklist/items/{item['id']}")

    assert response.status_code == 200
    body = response.json()
    assert body["deleted"] is True and body["title"] == "Book a GP visit" and body["links_removed"] >= 1 and body["refs_removed"] == 1
    assert client.get(f"{BASE}/root-a/checklist").json()["items"] == []
    assert _count(service, "SELECT COUNT(*) FROM agent_checklist_items WHERE id = ?", item["id"]) == 0
    assert _count(service, "SELECT COUNT(*) FROM agent_checklist_refs WHERE item_id = ?", item["id"]) == 0
    assert _count(service, "SELECT COUNT(*) FROM agent_checklist_events WHERE item_id = ?", item["id"]) == 0
    assert _count(service, "SELECT COUNT(*) FROM graph_entities WHERE source_table = 'agent_checklist_items' AND source_record_id = ?", item["id"]) == 0
    assert any(message.get("event_type") == "agent_checklist_updated" for message in service.published)


def test_delete_is_not_blocked_by_a_pending_decision(client, service):
    item = _add(client, status="waiting_user", waiting_on="Pick a time")
    assert client.delete(f"{BASE}/root-a/checklist/items/{item['id']}").status_code == 200


def test_delete_of_a_missing_item_or_an_item_of_another_chain_is_a_404(client):
    item = _add(client)
    _add(client, "Other task item", task="root-b")
    assert client.delete(f"{BASE}/root-a/checklist/items/missing").status_code == 404
    assert client.delete(f"{BASE}/root-b/checklist/items/{item['id']}").status_code == 404
    assert client.delete(f"{BASE}/root-a/checklist/items/{item['id']}").status_code == 200
    assert client.delete(f"{BASE}/root-a/checklist/items/{item['id']}").status_code == 404


def test_deleting_one_item_leaves_its_siblings_and_their_nodes(client, service):
    keep = _add(client, "Keep me")
    gone = _add(client, "Delete me")
    client.delete(f"{BASE}/root-a/checklist/items/{gone['id']}")
    assert [row["title"] for row in client.get(f"{BASE}/root-a/checklist").json()["items"]] == ["Keep me"]
    assert _count(service, "SELECT COUNT(*) FROM graph_entities WHERE source_table = 'agent_checklist_items' AND source_record_id = ?", keep["id"]) == 1
