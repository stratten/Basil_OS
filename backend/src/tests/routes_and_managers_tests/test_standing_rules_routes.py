"""HTTP-level coverage for Task-Chain and Global Standing Rules routes."""

from __future__ import annotations

import asyncio

import pytest
from fastapi.testclient import TestClient

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.dependencies import get_sqlite_knowledge_service
from api.main import app

CHAIN_BASE = "/api/v1/agent-tasks"
GLOBAL_BASE = "/api/v1/agent-rules/global"


@pytest.fixture
def service(tmp_path, monkeypatch: pytest.MonkeyPatch):
    knowledge_service = SQLiteKnowledgeService(tmp_path / "standing-rules-routes.db")
    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: knowledge_service)
    app.dependency_overrides[get_sqlite_knowledge_service] = lambda: knowledge_service
    published: list = []

    async def capture(self, message):
        published.append(message)

    monkeypatch.setattr(
        "api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster.AgentTaskEventBroadcaster.broadcast",
        capture,
    )
    knowledge_service.published = published
    asyncio.run(
        knowledge_service.store_agent_task(
            agent_task_id="root-r1",
            original_prompt="Prepare weekly report",
            transcribed_prompt="Prepare weekly report",
            status="completed",
        )
    )
    asyncio.run(
        knowledge_service.store_agent_task(
            agent_task_id="follow-r1",
            original_prompt="Add appendix",
            transcribed_prompt="Add appendix",
            status="completed",
            root_task_id="root-r1",
            previous_task_id="root-r1",
            chain_sequence_number=1,
        )
    )
    try:
        yield knowledge_service
    finally:
        app.dependency_overrides.pop(get_sqlite_knowledge_service, None)


@pytest.fixture
def client(service) -> TestClient:
    return TestClient(app)


def test_empty_chain_and_global_rules_read_cleanly(client: TestClient, service):
    res = client.get(f"{CHAIN_BASE}/follow-r1/rules")
    assert res.status_code == 200
    payload = res.json()
    assert payload["root_task_id"] == "root-r1"
    assert payload["session_id"] is None
    assert payload["chain_rules"] == []
    assert payload["global_rules"] == []
    assert payload["counts"]["chain_active"] == 0

    g_res = client.get(GLOBAL_BASE)
    assert g_res.status_code == 200
    assert g_res.json()["rules"] == []


def test_chain_rule_crud_revision_conflict_undo_accept_dismiss_and_promote(client: TestClient, service):
    # Create via follow-up id resolves to root-r1
    created = client.post(
        f"{CHAIN_BASE}/follow-r1/rules",
        json={"title": "Concise tables", "body": "Keep tables under 6 columns."},
    )
    assert created.status_code == 200
    rule = created.json()["rule"]
    assert rule["scope"] == "chain"
    assert rule["origin"] == "user"
    assert rule["state"] == "active"
    assert rule["revision"] == 1
    assert any(e["event_type"] == "agent_rules_updated" and e["root_task_id"] == "root-r1" for e in service.published)

    # Patch updates body and increments revision; stale revision yields 409
    patched = client.patch(
        f"{CHAIN_BASE}/root-r1/rules/{rule['id']}",
        json={"body": "Keep tables under 5 columns.", "expected_revision": 1},
    )
    assert patched.status_code == 200
    assert patched.json()["rule"]["revision"] == 2

    conflict = client.patch(
        f"{CHAIN_BASE}/root-r1/rules/{rule['id']}",
        json={"body": "Stale edit", "expected_revision": 1},
    )
    assert conflict.status_code == 409
    assert conflict.json()["current"]["revision"] == 2

    # Undo transitions rule to undone + disabled, accept restores active + enabled
    undone = client.post(f"{CHAIN_BASE}/root-r1/rules/{rule['id']}/undo")
    assert undone.status_code == 200
    assert undone.json()["rule"]["state"] == "undone"
    assert undone.json()["rule"]["enabled"] is False

    re_accepted = client.post(f"{CHAIN_BASE}/root-r1/rules/{rule['id']}/accept")
    assert re_accepted.status_code == 200
    assert re_accepted.json()["rule"]["state"] == "active"
    assert re_accepted.json()["rule"]["enabled"] is True

    # Promote copies chain rule into active global rule
    promoted = client.post(f"{CHAIN_BASE}/root-r1/rules/{rule['id']}/promote", json={})
    assert promoted.status_code == 200
    global_rule = promoted.json()["rule"]
    assert global_rule["scope"] == "global"
    assert global_rule["state"] == "active"
    assert global_rule["promoted_from_rule_id"] == rule["id"]

    # Dismiss archives a rule, delete removes it
    dismissed = client.post(f"{CHAIN_BASE}/root-r1/rules/{rule['id']}/dismiss")
    assert dismissed.status_code == 200
    assert dismissed.json()["rule"]["state"] == "archived"

    deleted = client.delete(f"{CHAIN_BASE}/root-r1/rules/{rule['id']}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True


def test_global_rules_crud_and_suggestion_accept_dismiss(client: TestClient, service):
    created = client.post(
        GLOBAL_BASE,
        json={"title": "Units", "body": "Use metric units in summaries."},
    )
    assert created.status_code == 200
    rule = created.json()["rule"]
    assert rule["scope"] == "global"
    assert rule["enabled"] is True

    paused = client.patch(
        f"{GLOBAL_BASE}/{rule['id']}",
        json={"enabled": False, "expected_revision": 1},
    )
    assert paused.status_code == 200
    assert paused.json()["rule"]["enabled"] is False

    # Seed an agent-suggested global promotion directly and test accept + dismiss
    suggested = asyncio.run(
        service.agent_standing_rules_repository.create_rule(
            scope="global",
            session_id=None,
            title="Plain language",
            body="Avoid acronyms without defining them first.",
            origin="agent_suggested",
            state="suggested",
            reason="Recurring preference",
            actor="agent",
        )
    )["rule"]
    accepted = client.post(
        f"{GLOBAL_BASE}/{suggested['id']}/accept",
        json={"body": "Spell out acronyms on first use."},
    )
    assert accepted.status_code == 200
    assert accepted.json()["rule"]["state"] == "active"
    assert accepted.json()["rule"]["body"] == "Spell out acronyms on first use."

    second_suggested = asyncio.run(
        service.agent_standing_rules_repository.create_rule(
            scope="global",
            session_id=None,
            body="Always use emojis.",
            origin="agent_suggested",
            state="suggested",
            actor="agent",
        )
    )["rule"]
    dismissed = client.post(f"{GLOBAL_BASE}/{second_suggested['id']}/dismiss")
    assert dismissed.status_code == 200
    assert dismissed.json()["rule"]["state"] == "archived"

    deleted = client.delete(f"{GLOBAL_BASE}/{rule['id']}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True
