"""HTTP-level coverage for the list of running agent tasks the Home board reads to color its bubble."""

import asyncio

import pytest
from fastapi.testclient import TestClient

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.dependencies import get_sqlite_knowledge_service
from api.main import app

ACTIVE_URL = "/api/v1/agent-tasks/active"


@pytest.fixture
def service(tmp_path):
    knowledge_service = SQLiteKnowledgeService(tmp_path / "active-routes.db")
    app.dependency_overrides[get_sqlite_knowledge_service] = lambda: knowledge_service
    try:
        yield knowledge_service
    finally:
        app.dependency_overrides.pop(get_sqlite_knowledge_service, None)


@pytest.fixture
def client(service) -> TestClient:
    return TestClient(app)


def _store(service, task_id: str, status: str, **extra) -> None:
    asyncio.run(service.store_agent_task(agent_task_id=task_id, original_prompt=task_id, transcribed_prompt=task_id, status=status, **extra))


def test_no_running_tasks_reads_as_an_empty_list(client):
    body = client.get(ACTIVE_URL).json()

    assert body["agents"] == [] and body["count"] == 0


def test_a_running_root_task_is_its_own_root_and_has_no_origin(client, service):
    _store(service, "root-a", "processing")

    agent = client.get(ACTIVE_URL).json()["agents"][0]

    assert agent["id"] == "root-a" and agent["status"] == "processing"
    assert agent["root_task_id"] == "root-a"
    assert agent["origin_type"] is None


def test_a_follow_up_names_its_thread_and_a_task_names_where_it_came_from(client, service):
    _store(service, "root-b", "awaiting_user_input", origin_type="todo")
    _store(service, "follow-b", "processing", root_task_id="root-b", previous_task_id="root-b", chain_sequence_number=1, origin_type="todo")

    agents = {item["id"]: item for item in client.get(ACTIVE_URL).json()["agents"]}

    assert agents["follow-b"]["root_task_id"] == "root-b"
    assert agents["follow-b"]["origin_type"] == "todo"
    assert agents["root-b"]["status"] == "awaiting_user_input"
    assert agents["root-b"]["origin_type"] == "todo"


def test_finished_tasks_are_left_out(client, service):
    _store(service, "done-a", "completed")
    _store(service, "failed-a", "failed")
    _store(service, "running-a", "routing")

    assert [item["id"] for item in client.get(ACTIVE_URL).json()["agents"]] == ["running-a"]
