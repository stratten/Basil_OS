"""The quit prompt's two routes: every running job across chains, and the person's keep decision."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, Dict, List

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routes.agent_tasks import background_job_routes
from api.routes.agent_tasks.core_routes import router as agent_task_router
from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_persistence import (
    KEPT_JOB_MAX_RUNTIME_SECONDS,
)

BASE = "/api/v1/agent-tasks"


class _FakeManager:
    def __init__(self) -> None:
        self.jobs: List[SimpleNamespace] = []
        self.decisions: List[List[str]] = []

    def running_jobs_all(self):
        return self.jobs

    def ui_view(self, job) -> Dict[str, Any]:
        return {"job_id": job.job_id, "status": "running"}

    def record_quit_decision(self, keep_job_ids):
        self.decisions.append(list(keep_job_ids))
        return [job_id for job_id in keep_job_ids if any(job.job_id == job_id for job in self.jobs)]


@pytest.fixture
def manager(monkeypatch) -> _FakeManager:
    fake = _FakeManager()
    monkeypatch.setattr(background_job_routes, "get_background_job_manager", lambda: fake)
    return fake


@pytest.fixture
def client() -> TestClient:
    app = FastAPI()
    app.include_router(agent_task_router)
    return TestClient(app)


def test_running_jobs_of_every_chain_come_back_with_their_chain(client, manager):
    manager.jobs = [SimpleNamespace(job_id="job-a", root_task_id="root-1"), SimpleNamespace(job_id="job-b", root_task_id="root-2")]

    response = client.get(f"{BASE}/background-jobs/running")

    assert response.status_code == 200
    assert response.json() == {
        "jobs": [
            {"job_id": "job-a", "status": "running", "root_task_id": "root-1"},
            {"job_id": "job-b", "status": "running", "root_task_id": "root-2"},
        ],
        "kept_max_runtime_seconds": KEPT_JOB_MAX_RUNTIME_SECONDS,
    }


def test_no_running_jobs_is_an_empty_list(client, manager):
    assert client.get(f"{BASE}/background-jobs/running").json()["jobs"] == []


def test_a_keep_decision_is_recorded_and_the_kept_ids_come_back(client, manager):
    manager.jobs = [SimpleNamespace(job_id="job-a", root_task_id="root-1")]

    response = client.post(f"{BASE}/background-jobs/quit-decision", json={"keep_job_ids": ["job-a", "job-gone"]})

    assert response.status_code == 200
    assert response.json() == {"kept_job_ids": ["job-a"]}
    assert manager.decisions == [["job-a", "job-gone"]]


def test_an_empty_decision_keeps_nothing(client, manager):
    response = client.post(f"{BASE}/background-jobs/quit-decision", json={})

    assert response.status_code == 200
    assert response.json() == {"kept_job_ids": []}
    assert manager.decisions == [[]]


def test_a_malformed_decision_is_rejected(client, manager):
    response = client.post(f"{BASE}/background-jobs/quit-decision", json={"keep_job_ids": "job-a"})

    assert response.status_code == 422
    assert manager.decisions == []
