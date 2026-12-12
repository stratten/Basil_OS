"""PATCH /settings/transcription over HTTP."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from api.main import app

pytestmark = pytest.mark.use_temp_home

client = TestClient(app)


def _settings() -> dict:
    response = client.get("/settings/transcription")
    assert response.status_code == 200
    return response.json()["settings"]


def test_patch_changes_only_the_named_fields_over_http() -> None:
    before = _settings()

    first = client.patch("/settings/transcription", json={"widget_size": [611, 422]})
    second = client.patch("/settings/transcription", json={"is_widget_minimized": True})

    assert first.status_code == 200
    assert second.status_code == 200
    after = _settings()
    assert after["widget_size"] == [611, 422]
    assert after["is_widget_minimized"] is True
    for name, value in before.items():
        if name not in {"widget_size", "is_widget_minimized"}:
            assert after[name] == value, name
    assert second.json()["updated_settings"]["widget_size"] == [611, 422]


def test_patch_rejects_an_unknown_setting_with_422() -> None:
    before = _settings()

    response = client.patch("/settings/transcription", json={"not_a_setting": True})

    assert response.status_code == 422
    assert _settings() == before


def test_patch_rejects_an_invalid_value_with_422() -> None:
    before = _settings()

    response = client.patch("/settings/transcription", json={"auto_analyze_timing": "sideways"})

    assert response.status_code == 422
    assert _settings() == before


def test_patch_rejects_a_body_that_is_not_an_object_with_422() -> None:
    response = client.patch("/settings/transcription", json=[1, 2, 3])

    assert response.status_code == 422
