"""Routes behind the task window's background jobs tray: list, Stop, and Dismiss, each resolved to the task chain's root."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, Dict, List

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routes.agent_tasks import background_job_routes
from api.routes.agent_tasks.core_routes import router as agent_task_router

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
    """Records what the routes ask of the manager; a job is a SimpleNamespace with the fields the routes read."""

    def __init__(self) -> None:
        self.jobs: Dict[str, SimpleNamespace] = {}
        self.stop_calls: List[tuple] = []
        self.dismissed: List[tuple] = []

    def add(self, job_id: str, *, running: bool, root: str = "root-1") -> None:
        self.jobs[(root, job_id)] = SimpleNamespace(job_id=job_id, is_running=running)

    def get(self, root: str, job_id: str):
        return self.jobs.get((root, job_id))

    async def stop(self, root: str, job_id: str, *, by_user: bool = False):
        self.stop_calls.append((root, job_id, by_user))
        job = self.jobs.get((root, job_id))
        if job is not None:
            job.is_running = False
        return job

    def dismiss(self, root: str, job_id: str):
        self.dismissed.append((root, job_id))
        return self.jobs.get((root, job_id))

    def ui_snapshot(self, root: str) -> List[Dict[str, Any]]:
        return [{"job_id": job_id, "running": job.is_running} for (job_root, job_id), job in self.jobs.items() if job_root == root]


@pytest.fixture
def manager(monkeypatch) -> _FakeManager:
    fake = _FakeManager()
    monkeypatch.setattr(background_job_routes, "get_background_job_manager", lambda: fake)
    return fake


@pytest.fixture
def client() -> TestClient:
    records = {
        "root-1": SimpleNamespace(id="root-1", root_task_id="root-1"),
        "turn-2": SimpleNamespace(id="turn-2", root_task_id="root-1"),
        "legacy": SimpleNamespace(id="legacy", root_task_id=None),
    }
    app = FastAPI()
    app.include_router(agent_task_router)
    app.dependency_overrides[background_job_routes.get_sqlite_knowledge_service] = lambda: _FakeKnowledgeService(records)
    return TestClient(app)


def test_listing_resolves_a_later_turn_to_the_chain_root(client, manager):
    manager.add("job-a", running=True)

    response = client.get(f"{BASE}/turn-2/background-jobs")

    assert response.status_code == 200
    assert response.json() == {"root_task_id": "root-1", "jobs": [{"job_id": "job-a", "running": True}]}


def test_a_task_with_no_root_is_its_own_chain(client, manager):
    manager.add("job-z", running=True, root="legacy")

    response = client.get(f"{BASE}/legacy/background-jobs")

    assert response.json()["root_task_id"] == "legacy"
    assert [job["job_id"] for job in response.json()["jobs"]] == ["job-z"]


def test_listing_an_unknown_task_is_a_404(client, manager):
    response = client.get(f"{BASE}/nope/background-jobs")

    assert response.status_code == 404


def test_stop_is_a_stop_by_the_user_and_returns_the_new_list(client, manager):
    manager.add("job-a", running=True)

    response = client.post(f"{BASE}/turn-2/background-jobs/job-a/stop")

    assert response.status_code == 200
    assert manager.stop_calls == [("root-1", "job-a", True)]
    assert response.json()["jobs"] == [{"job_id": "job-a", "running": False}]


def test_stopping_an_unknown_job_is_a_404(client, manager):
    response = client.post(f"{BASE}/root-1/background-jobs/job-nope/stop")

    assert response.status_code == 404


def test_a_job_of_another_chain_cannot_be_stopped(client, manager):
    manager.add("job-other", running=True, root="someone-else")

    response = client.post(f"{BASE}/root-1/background-jobs/job-other/stop")

    assert response.status_code == 404
    assert manager.jobs[("someone-else", "job-other")].is_running is True


def test_a_finished_job_can_be_dismissed(client, manager):
    manager.add("job-a", running=False)

    response = client.post(f"{BASE}/root-1/background-jobs/job-a/dismiss")

    assert response.status_code == 200
    assert manager.dismissed == [("root-1", "job-a")]


def test_a_running_job_cannot_be_dismissed(client, manager):
    manager.add("job-a", running=True)

    response = client.post(f"{BASE}/root-1/background-jobs/job-a/dismiss")

    assert response.status_code == 409
    assert manager.dismissed == []


def test_dismissing_an_unknown_job_is_a_404(client, manager):
    response = client.post(f"{BASE}/root-1/background-jobs/job-nope/dismiss")

    assert response.status_code == 404
    assert manager.dismissed == []
