"""Tests for the meeting-prompt dismiss route: it passes the joined flag through to the runtime."""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routes import meeting_detection as routes


@pytest.fixture
def runtime(monkeypatch) -> MagicMock:
    fake = MagicMock()
    monkeypatch.setattr(routes, "get_meeting_detection_runtime", lambda: fake)
    return fake


@pytest.fixture
def client() -> TestClient:
    app = FastAPI()
    app.include_router(routes.router)
    return TestClient(app)


def test_dismissing_without_the_joined_flag_means_not_joined(client, runtime):
    response = client.post("/meeting-detection/prompt/dismiss", json={"prompt_key": "evt-1@100"})

    assert response.status_code == 200
    runtime.dismiss_prompt.assert_called_once_with("evt-1@100", joined=False)


def test_the_joined_flag_reaches_the_runtime(client, runtime):
    response = client.post("/meeting-detection/prompt/dismiss", json={"prompt_key": " evt-1@100 ", "joined": True})

    assert response.status_code == 200
    runtime.dismiss_prompt.assert_called_once_with("evt-1@100", joined=True)


def test_a_blank_prompt_key_is_rejected_and_nothing_is_dismissed(client, runtime):
    response = client.post("/meeting-detection/prompt/dismiss", json={"prompt_key": "   ", "joined": True})

    assert response.status_code == 400
    runtime.dismiss_prompt.assert_not_called()


def test_a_missing_runtime_is_a_503(client, monkeypatch):
    monkeypatch.setattr(routes, "get_meeting_detection_runtime", lambda: None)

    response = client.post("/meeting-detection/prompt/dismiss", json={"prompt_key": "evt-1@100"})

    assert response.status_code == 503
