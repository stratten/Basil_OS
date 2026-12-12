"""The output route behind the background job output window: the end of one job's log, resolved to the chain root."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, Dict, List, Tuple

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routes.agent_tasks import background_job_routes
from api.routes.agent_tasks.core_routes import router as agent_task_router
from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_manager import (
    MAX_TAIL_CHARS,
    MIN_TAIL_CHARS,
)

BASE = "/api/v1/agent-tasks"


class _FakeAgentTaskService:
    def __init__(self, records: Dict[str, Any]) -> None:
        self._records = records

    async def get_agent_task(self, task_id: str):
        return self._records.get(task_id)


class _FakeKnowledgeService:
    def __init__(self, records: Dict[str, Any]) -> None:
        self.agent_task_service = _FakeAgentTaskService(records)


class _FakeManager:
    def __init__(self) -> None:
        self.jobs: Dict[Tuple[str, str], SimpleNamespace] = {}
        self.tail_requests: List[int] = []
        self.result: Tuple[str, bool] = ("line one\nline two\n", False)

    def get(self, root: str, job_id: str):
        return self.jobs.get((root, job_id))

    def read_output_tail(self, job, max_chars: int) -> Tuple[str, bool]:
        self.tail_requests.append(max_chars)
        return self.result

    def ui_view(self, job) -> Dict[str, Any]:
        return {"job_id": job.job_id, "status": "running"}


@pytest.fixture
def manager(monkeypatch) -> _FakeManager:
    fake = _FakeManager()
    fake.jobs[("root-1", "job-a")] = SimpleNamespace(job_id="job-a")
    monkeypatch.setattr(background_job_routes, "get_background_job_manager", lambda: fake)
    return fake


@pytest.fixture
def client() -> TestClient:
    records = {
        "root-1": SimpleNamespace(id="root-1", root_task_id="root-1"),
        "turn-2": SimpleNamespace(id="turn-2", root_task_id="root-1"),
    }
    app = FastAPI()
    app.include_router(agent_task_router)
    app.dependency_overrides[background_job_routes.get_sqlite_knowledge_service] = lambda: _FakeKnowledgeService(records)
    return TestClient(app)


def test_output_is_resolved_to_the_chain_root_and_carries_the_job(client, manager):
    response = client.get(f"{BASE}/turn-2/background-jobs/job-a/output")

    assert response.status_code == 200
    assert response.json() == {
        "root_task_id": "root-1",
        "job": {"job_id": "job-a", "status": "running"},
        "output": "line one\nline two\n",
        "truncated": False,
    }


def test_output_asks_for_the_most_the_manager_allows_by_default(client, manager):
    client.get(f"{BASE}/root-1/background-jobs/job-a/output")

    assert manager.tail_requests == [MAX_TAIL_CHARS]


def test_a_tiny_or_huge_tail_is_clamped_to_the_allowed_range(client, manager):
    client.get(f"{BASE}/root-1/background-jobs/job-a/output?tail_chars=5")
    client.get(f"{BASE}/root-1/background-jobs/job-a/output?tail_chars=9999999")

    assert manager.tail_requests == [MIN_TAIL_CHARS, MAX_TAIL_CHARS]


def test_truncation_is_reported(client, manager):
    manager.result = ("the end", True)

    response = client.get(f"{BASE}/root-1/background-jobs/job-a/output")

    assert response.json()["truncated"] is True
    assert response.json()["output"] == "the end"


def test_an_unknown_job_is_a_404(client, manager):
    response = client.get(f"{BASE}/root-1/background-jobs/job-missing/output")

    assert response.status_code == 404
    assert manager.tail_requests == []


def test_an_unknown_task_is_a_404(client, manager):
    response = client.get(f"{BASE}/nope/background-jobs/job-a/output")

    assert response.status_code == 404
