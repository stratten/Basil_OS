"""Active-time and idle-timeout budgets: cloud gets 2 hours active / 10 minutes idle, local gets 4 hours active / 20 minutes idle."""

from __future__ import annotations

import pytest

from api.services.agent_processing.lifecycle.execution_graph import execution_limits as limits


@pytest.fixture
def registry(monkeypatch):
    models = {"local-qwen": {"location": "local"}, "cloud-claude": {"location": "cloud"}}
    monkeypatch.setattr("api.core.models.models_registry.schema.get_model", lambda model_id: models.get(model_id))


def test_a_local_model_gets_the_four_hour_active_budget(registry):
    assert limits.agent_run_max_active_seconds("local-qwen") == 4 * 60 * 60


@pytest.mark.parametrize("model_id", ["cloud-claude", "unknown-model", "", None, 42])
def test_everything_else_gets_the_two_hour_active_budget(registry, model_id):
    assert limits.agent_run_max_active_seconds(model_id) == 2 * 60 * 60


def test_idle_timeouts_separate_cloud_and_local_models(registry):
    assert limits.agent_run_idle_timeout_seconds("cloud-claude") == 10 * 60
    assert limits.agent_run_idle_timeout_seconds(None) == 10 * 60
    assert limits.agent_run_idle_timeout_seconds("local-qwen") == 20 * 60


def test_registry_failure_falls_back_to_the_cloud_budget(monkeypatch):
    def broken(_model_id):
        raise RuntimeError("registry unavailable")

    monkeypatch.setattr("api.core.models.models_registry.schema.get_model", broken)

    assert limits.agent_run_max_active_seconds("local-qwen") == 2 * 60 * 60
    assert limits.agent_run_idle_timeout_seconds("local-qwen") == 10 * 60


def test_the_wall_clock_guard_outlasts_the_active_budget(registry):
    assert limits.workflow_wallclock_limit_seconds("cloud-claude") == 2 * 60 * 60 + 300
    assert limits.workflow_wallclock_limit_seconds(None) == 2 * 60 * 60 + 300
    local = limits.workflow_wallclock_limit_seconds("local-qwen")
    assert local > limits.agent_run_max_active_seconds("local-qwen")


def test_the_limit_message_names_minutes_or_hours():
    assert "20 minute(s)" in limits.active_time_limit_message(1200)
    assert "2 hour(s)" in limits.active_time_limit_message(2 * 60 * 60)
    assert "4 hour(s)" in limits.active_time_limit_message(4 * 60 * 60)
    assert "1.5 hour(s)" in limits.active_time_limit_message(5400)
    assert "not counted" in limits.active_time_limit_message(1200)
    assert "10 minute(s)" in limits.idle_time_limit_message(600)
    assert "no progress or output" in limits.idle_time_limit_message(600)
    assert "not counted" in limits.idle_time_limit_message(600)
