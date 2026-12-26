"""The independence setting: how a chain's level resolves, what the agent reads at each level, the auto-approve fact, and who may change the level."""

from __future__ import annotations

import sqlite3
from types import SimpleNamespace

import pytest
import pytest_asyncio
from fastapi.testclient import TestClient

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.security.backend_credentials import BACKEND_TOKEN_HEADER, get_backend_credential_store
from api.main import app
from api.services.agent_processing.lifecycle.execution_graph import system_prompts
from api.services.agent_processing.lifecycle.runtime import agent_independence_prompt as prompt
from api.services.agent_processing.tools.safety.task_auto_approve import clear_all_task_auto_approve, set_task_auto_approve

ROUTE = "/api/v1/agent-tasks/independence/root-1"


@pytest_asyncio.fixture
async def knowledge(tmp_path, monkeypatch):
    service = SQLiteKnowledgeService(tmp_path / "knowledge.db")
    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: service)
    monkeypatch.setattr("api.routes.agent_tasks.task_independence_routes.get_sqlite_knowledge_service", lambda: service)
    return service


@pytest.fixture(autouse=True)
def _clean_switches():
    clear_all_task_auto_approve()
    yield
    clear_all_task_auto_approve()


def _set_default(monkeypatch, value) -> None:
    preferences = SimpleNamespace(agent_task=SimpleNamespace(independence_default=value))
    monkeypatch.setattr("api.core.preferences.preferences_io.load_preferences", lambda: preferences)


def _db(service: SQLiteKnowledgeService) -> str:
    return service.agent_checklist_repository.db_path


def test_the_compact_budget_matches_the_system_prompt_budget() -> None:
    assert prompt.COMPACT_BUDGET_TOKENS == system_prompts.COMPACT_PROMPT_BUDGET_TOKENS


def test_a_chain_with_no_saved_level_uses_the_settings_default_then_the_factory_default(knowledge, monkeypatch) -> None:
    _set_default(monkeypatch, "careful")
    assert prompt.effective_level(_db(knowledge), "root-1") == ("careful", "default")

    _set_default(monkeypatch, "not-a-level")
    assert prompt.effective_level(_db(knowledge), "root-1") == (prompt.FACTORY_DEFAULT_LEVEL, "default")

    monkeypatch.setattr("api.core.preferences.preferences_io.load_preferences", lambda: (_ for _ in ()).throw(RuntimeError("unreadable")))
    assert prompt.effective_level(_db(knowledge), "root-1") == (prompt.FACTORY_DEFAULT_LEVEL, "default")


def test_a_saved_chain_level_beats_the_settings_default_and_stays_per_chain(knowledge, monkeypatch) -> None:
    _set_default(monkeypatch, "independent")
    prompt.write_chain_level(_db(knowledge), "root-1", "careful")
    prompt.write_chain_level(_db(knowledge), "root-1", "balanced")

    assert prompt.effective_level(_db(knowledge), "root-1") == ("balanced", "chain")
    assert prompt.effective_level(_db(knowledge), "root-2") == ("independent", "default")


def test_a_default_change_does_not_move_a_chain_that_saved_its_own_level(knowledge, monkeypatch) -> None:
    _set_default(monkeypatch, "independent")
    prompt.write_chain_level(_db(knowledge), "root-1", "careful")
    _set_default(monkeypatch, "balanced")

    assert prompt.effective_level(_db(knowledge), "root-1") == ("careful", "chain")


def test_the_table_check_rejects_an_unknown_level_and_a_stored_unknown_value_is_ignored(knowledge) -> None:
    with pytest.raises(sqlite3.IntegrityError):
        with sqlite3.connect(_db(knowledge)) as conn:
            conn.execute("INSERT INTO agent_chain_settings (root_task_id, independence_level) VALUES ('root-x', 'reckless')")


def test_the_schema_is_idempotent_on_an_existing_database(knowledge) -> None:
    prompt.write_chain_level(_db(knowledge), "root-1", "careful")
    SQLiteKnowledgeService(_db(knowledge))

    assert prompt.read_chain_level(_db(knowledge), "root-1") == "careful"


def test_the_factory_default_is_balanced_and_says_nothing() -> None:
    assert prompt.FACTORY_DEFAULT_LEVEL == "balanced"
    assert prompt.build_independence_section(prompt.FACTORY_DEFAULT_LEVEL) == ""


def test_each_level_reads_differently_and_balanced_says_nothing() -> None:
    independent = prompt.build_independence_section("independent")
    careful = prompt.build_independence_section("careful")

    assert "setting for this task: high" in independent and "take it without asking" in independent
    assert "setting for this task: low" in careful and "recommend the next step" in careful
    assert prompt.build_independence_section("balanced") == ""
    for text in (independent, careful):
        assert "outrank anything you wrote earlier" in text and "follow-up check" in text


def test_no_level_text_mentions_auto_approve_or_what_is_already_allowed() -> None:
    for level in ("careful", "independent"):
        for budget in (None, 8_000):
            text = prompt.build_independence_section(level, prompt_budget_tokens=budget).lower()
            assert "auto-approve" not in text and "whitelist" not in text and "allowed command" not in text and "always allow" not in text


def test_a_small_prompt_budget_gets_the_short_paragraph() -> None:
    full = prompt.build_independence_section("independent")
    short = prompt.build_independence_section("independent", prompt_budget_tokens=8_000)

    assert len(short) < len(full)
    assert "outrank anything you wrote earlier" in short


@pytest.mark.asyncio
async def test_the_section_follows_the_chain_level_and_ignores_the_auto_approve_switch(knowledge, monkeypatch) -> None:
    _set_default(monkeypatch, "independent")
    context = {"root_task_id": "root-1", "agent_task_id": "turn-3"}

    assert "setting for this task: high" in await prompt.independence_section(knowledge, context)

    prompt.write_chain_level(_db(knowledge), "root-1", "balanced")
    set_task_auto_approve("root-1", True)
    assert await prompt.independence_section(knowledge, context) == ""

    prompt.write_chain_level(_db(knowledge), "root-1", "careful")
    section = await prompt.independence_section(knowledge, context)
    assert "setting for this task: low" in section and "auto-approve" not in section.lower()


@pytest.mark.asyncio
async def test_a_missing_context_or_a_broken_store_gives_no_section_and_no_failure(knowledge) -> None:
    assert await prompt.independence_section(knowledge, None) == ""
    assert await prompt.independence_section(knowledge, {}) == ""
    assert await prompt.independence_section(object(), {"root_task_id": "root-1"}) == ""


def test_the_section_lands_in_the_turn_context() -> None:
    block = system_prompts.build_turn_runtime_context(independence_section=prompt.build_independence_section("careful"))

    assert "setting for this task: low" in block


def test_the_route_reads_the_level_and_the_default(knowledge, monkeypatch) -> None:
    _set_default(monkeypatch, "careful")

    body = TestClient(app).get(ROUTE).json()

    assert body == {"level": "careful", "source": "default", "default_level": "careful"}


def test_the_host_credential_can_set_the_level_and_the_web_credential_cannot(knowledge, monkeypatch) -> None:
    _set_default(monkeypatch, "independent")
    web = TestClient(app, headers={BACKEND_TOKEN_HEADER: get_backend_credential_store().current().webview_token})

    assert web.put(ROUTE, json={"level": "careful"}).status_code == 403
    assert web.get(ROUTE).json()["source"] == "default"

    response = TestClient(app).put(ROUTE, json={"level": "careful"})
    assert response.status_code == 200
    assert response.json() == {"level": "careful", "source": "chain", "default_level": "independent"}
    assert web.get(ROUTE).json()["level"] == "careful"


def test_an_unknown_level_and_a_blank_task_id_are_rejected(knowledge) -> None:
    client = TestClient(app)

    assert client.put(ROUTE, json={"level": "reckless"}).status_code == 422
    assert client.put(ROUTE, json={}).status_code == 422
    assert client.put("/api/v1/agent-tasks/independence/%20", json={"level": "careful"}).status_code == 400
    assert client.put(f"/api/v1/agent-tasks/independence/{'x' * 300}", json={"level": "careful"}).status_code == 400


def test_a_scheduled_follow_up_prompt_marks_its_check_text_as_the_agents_own_stale_note() -> None:
    from api.services.agent_follow_ups.follow_up_scheduler import build_follow_up_prompt

    text = build_follow_up_prompt({"instructions": "Check the sandbox build. Do not approve the deployment.", "reason": "build running"})

    assert "Check: Check the sandbox build. Do not approve the deployment." in text
    assert "your own earlier note, not the user's instruction" in text
    assert "the user's latest messages and their independence setting outrank it" in text


def test_the_follow_up_tool_tells_the_agent_not_to_write_its_own_cautions_into_the_check() -> None:
    from api.services.agent_processing.tools.internal_basil_tools.agent_follow_up_tool import ScheduleAgentFollowUpInput

    fields = ScheduleAgentFollowUpInput.model_fields

    assert "Do not add cautions of your own" in fields["check_instructions"].description
    assert "quote the user's own words" in fields["check_instructions"].description
    assert "not a restriction" in fields["reason"].description


def test_both_authority_headers_say_the_agents_own_notes_never_outrank_the_user() -> None:
    from api.services.agent_processing.lifecycle.runtime import agent_authority_prompt

    assert "never outrank the user's words" in agent_authority_prompt.FULL_HEADER
    assert "never outrank these words" in agent_authority_prompt.COMPACT_HEADER


def test_the_settings_route_saves_a_valid_default_and_rejects_an_unknown_one(monkeypatch) -> None:
    from api.core.models.preference_models.ui_and_capture import AgentTaskPreferences
    from api.routes.settings_routes import voice_routes

    stored = SimpleNamespace(agent_task=AgentTaskPreferences())
    saved: list[object] = []
    monkeypatch.setattr(voice_routes, "load_preferences", lambda: stored)
    monkeypatch.setattr(voice_routes, "save_preferences", lambda preferences: saved.append(preferences))
    client = TestClient(app)

    assert stored.agent_task.independence_default == "balanced"
    assert client.put("/settings/agent-task", json={"independence_default": "reckless"}).status_code == 422
    assert saved == []

    response = client.put("/settings/agent-task", json={"independence_default": "careful"})

    assert response.status_code == 200
    assert response.json()["updated_settings"]["independence_default"] == "careful"
    assert stored.agent_task.independence_default == "careful"
    assert len(saved) == 1
