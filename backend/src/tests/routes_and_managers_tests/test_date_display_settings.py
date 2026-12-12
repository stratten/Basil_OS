"""The general settings carry a date format and a time format next to the relative/absolute style."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from api.core.models.preference_models.ui_and_capture import GeneralSettings
from api.main import app

pytestmark = pytest.mark.use_temp_home

client = TestClient(app)


def _general() -> dict:
    response = client.get("/settings/general")
    assert response.status_code == 200
    return response.json()["settings"]


def test_new_settings_default_to_the_system_formats() -> None:
    settings = GeneralSettings()
    assert (settings.date_display_style, settings.date_format, settings.time_format) == ("relative", "system", "system")


def test_a_file_saved_before_the_new_fields_with_absolute_keeps_its_numeric_look() -> None:
    settings = GeneralSettings.model_validate({"has_completed_onboarding": True, "date_display_style": "absolute"})
    assert (settings.date_format, settings.time_format) == ("ymd_numeric", "12h")


def test_a_file_saved_before_the_new_fields_with_relative_follows_the_system() -> None:
    settings = GeneralSettings.model_validate({"date_display_style": "relative"})
    assert (settings.date_format, settings.time_format) == ("system", "system")


def test_an_explicit_choice_is_not_overridden_by_the_migration() -> None:
    settings = GeneralSettings.model_validate({"date_display_style": "absolute", "date_format": "dmy_text", "time_format": "24h"})
    assert (settings.date_format, settings.time_format) == ("dmy_text", "24h")


def test_put_updates_only_the_fields_that_were_sent() -> None:
    before = _general()
    response = client.put("/settings/general", json={"date_format": "dmy_numeric"})
    assert response.status_code == 200
    after = _general()
    assert after["date_format"] == "dmy_numeric"
    assert after["time_format"] == before["time_format"]
    assert after["date_display_style"] == before["date_display_style"]


def test_put_persists_the_time_format_across_a_reload() -> None:
    assert client.put("/settings/general", json={"time_format": "24h", "date_format": "mdy_text"}).status_code == 200
    reloaded = _general()
    assert (reloaded["date_format"], reloaded["time_format"]) == ("mdy_text", "24h")


@pytest.mark.parametrize("body", [{"date_format": "yy-mm"}, {"time_format": "36h"}, {"date_display_style": "sometimes"}])
def test_put_rejects_a_value_outside_the_allowed_set(body: dict) -> None:
    assert client.put("/settings/general", json=body).status_code == 422
