"""Tests for unified Task-Chain and Global Standing Rules storage, turn-start loading, mid-turn updates, verifier evidence, and carry-over."""

from __future__ import annotations

import pytest
import pytest_asyncio

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.agent_processing.lifecycle.execution_graph.agent_graph_nodes import _node_load_standing_rules
from api.services.agent_processing.lifecycle.execution_graph.agent_graph_runtime import route_after_create_tools
from api.services.agent_processing.lifecycle.execution_graph.agent_loop_model_recovery import AgentRunFlags
from api.services.agent_processing.lifecycle.execution_graph.agent_loop_standing_rules import StandingRulesMiddleware
from api.services.agent_processing.lifecycle.execution_graph.agent_progress_system import PlanningState
from api.services.agent_processing.lifecycle.runtime.agent_standing_rules_prompt import (
    build_standing_rules_prompt_section,
)
from api.services.agent_processing.lifecycle.runtime.agent_standing_rules_service import (
    AgentStandingRulesService,
    finalizer_standing_rules_block,
)

CONTEXT = {"agent_task_id": "turn-1", "root_task_id": "root-1", "user_agent_task": "Consolidate hours"}


@pytest_asyncio.fixture
async def wired(tmp_path, monkeypatch):
    service = SQLiteKnowledgeService(tmp_path / "knowledge.db")
    await service.store_agent_task(agent_task_id="root-1", original_prompt="Consolidate hours", transcribed_prompt="Consolidate hours", status="processing")
    published = []

    async def capture(self, message):
        published.append(message)

    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: service)
    monkeypatch.setattr(
        "api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster.AgentTaskEventBroadcaster.broadcast",
        capture,
    )
    monkeypatch.setattr(
        "api.services.agent_processing.lifecycle.execution_graph.agent_loop_standing_rules.get_current_agent_context",
        lambda: CONTEXT,
    )
    return service, published


@pytest.mark.asyncio
async def test_repository_crud_revision_conflict_user_protection_and_promotion(wired):
    knowledge, _ = wired
    rules_service = AgentStandingRulesService(knowledge)
    session = await rules_service.session_for_root("root-1", create=True)
    repo = knowledge.agent_standing_rules_repository

    created = await repo.create_rule(
        scope="chain",
        session_id=session["id"],
        title="No post-invoice edits",
        body="Never modify time entries that are already on a sent invoice.",
        actor="user",
    )
    assert created["created"] is True
    rule = created["rule"]
    assert rule["title"] == "No post-invoice edits" and rule["enabled"] is True and rule["revision"] == 1

    # Agent cannot overwrite a user-owned rule
    blocked = await repo.update_rule(rule_id=rule["id"], changes={"body": "Changed by agent"}, actor="agent")
    assert blocked and "forbidden" in blocked

    # Stale revision returns conflict
    stale = await repo.update_rule(rule_id=rule["id"], changes={"enabled": False}, expected_revision=99, actor="user")
    assert stale and stale.get("conflict") is True

    # Global rules cannot be auto-created by agent
    with pytest.raises(ValueError, match="cannot be auto-created"):
        await repo.create_rule(scope="global", session_id=None, body="Global auto rule", origin="agent_auto", actor="agent")

    # Promote chain rule to global
    promoted = await repo.promote_chain_rule(rule_id=rule["id"], session_id=session["id"])
    assert promoted and promoted["created"] is True
    assert promoted["rule"]["scope"] == "global"
    assert promoted["rule"]["promoted_from_rule_id"] == rule["id"]


@pytest.mark.asyncio
async def test_unified_turn_start_loading_and_resumed_routing(wired):
    knowledge, _ = wired
    rules_service = AgentStandingRulesService(knowledge)
    session = await rules_service.session_for_root("root-1", create=True)
    repo = knowledge.agent_standing_rules_repository

    await repo.create_rule(scope="chain", session_id=session["id"], title="AK authoritative", body="Treat AK's recorded entries as authoritative.", actor="user")
    await repo.create_rule(scope="chain", session_id=session["id"], body="Paused chain rule.", enabled=False, actor="user")
    await repo.create_rule(scope="global", session_id=None, title="Confirm invoices", body="Verify uninvoiced status before editing production billing records.", actor="user")

    # Both fresh and resumed runs route through load_standing_rules
    fresh_state = PlanningState(user_agent_task="Run", context=dict(CONTEXT))
    resumed_state = PlanningState(user_agent_task="Run", context=dict(CONTEXT), agent_resume_input="Yes")
    assert route_after_create_tools(fresh_state) == "consider_skills"
    assert route_after_create_tools(resumed_state) == "load_standing_rules"

    loaded = await _node_load_standing_rules(fresh_state)
    section = loaded["standing_rules_section"]
    assert "STANDING RULES" in section
    assert "Task-Chain Rules" in section and "AK authoritative" in section
    assert "Global Standing Rules" in section and "Confirm invoices" in section
    assert "Paused chain rule." not in section
    assert loaded["standing_rules_fingerprint"]


def test_small_model_budget_falls_back_cleanly_with_overflow_notice():
    chain_rules = [{"id": f"c{i:07d}", "title": f"Chain {i}", "body": "x" * 350, "origin": "user"} for i in range(4)]
    global_rules = [{"id": f"g{i:07d}", "title": f"Global {i}", "body": "y" * 350, "origin": "user"} for i in range(3)]

    compact = build_standing_rules_prompt_section(chain_rules, global_rules, prompt_budget_tokens=4_000)
    large = build_standing_rules_prompt_section(chain_rules, global_rules, prompt_budget_tokens=200_000)

    assert 'call task_rules(action="list")' in compact
    assert "Chain 0" in compact
    assert 'call task_rules(action="list")' not in large
    assert "Global 2" in large


@pytest.mark.asyncio
async def test_mid_turn_middleware_injects_delta_when_rules_change_during_run(wired):
    knowledge, _ = wired
    rules_service = AgentStandingRulesService(knowledge)
    session = await rules_service.session_for_root("root-1", create=True)
    repo = knowledge.agent_standing_rules_repository

    _, initial_fp = await rules_service.load_for_turn(CONTEXT)
    middleware = StandingRulesMiddleware(AgentRunFlags(), initial_fingerprint=initial_fp)

    # No change -> no message
    assert await middleware.abefore_model({"messages": []}, None) is None

    # User adds a rule mid-run -> injected before next model call
    added = await repo.create_rule(scope="chain", session_id=session["id"], body="Never send email directly; save drafts only.", actor="user")
    delta = await middleware.abefore_model({"messages": []}, None)
    assert delta is not None
    assert "[STANDING RULES UPDATED]" in delta["messages"][0].content
    assert "Never send email directly; save drafts only." in delta["messages"][0].content

    # Stable again -> no duplicate message
    assert await middleware.abefore_model({"messages": []}, None) is None

    # User undoes/disables rule -> clears cleanly
    await repo.update_rule(rule_id=added["rule"]["id"], changes={"state": "undone"}, actor="user")
    cleared = await middleware.abefore_model({"messages": []}, None)
    assert cleared is not None and "paused, undone, or removed" in cleared["messages"][0].content


@pytest.mark.asyncio
async def test_read_only_verifier_evidence_and_carry_over(wired):
    knowledge, _ = wired
    rules_service = AgentStandingRulesService(knowledge)
    session = await rules_service.session_for_root("root-1", create=True)
    await knowledge.agent_standing_rules_repository.create_rule(
        scope="chain", session_id=session["id"], title="Drafts only", body="Save email replies as drafts only.", actor="user"
    )
    await knowledge.agent_standing_rules_repository.create_rule(
        scope="global", session_id=None, body="Always verify schema before querying.", actor="user"
    )

    evidence = await finalizer_standing_rules_block(CONTEXT)
    assert "ACTIVE STANDING RULES" in evidence
    assert "do NOT change outcome" in evidence
    assert "Drafts only" in evidence and "Always verify schema before querying." in evidence

    await knowledge.store_agent_task(agent_task_id="root-2", original_prompt="Follow-up", transcribed_prompt="Follow-up", status="processing")
    copied = await rules_service.carry_over(from_root_task_id="root-1", to_root_task_id="root-2", agent_task_id="root-2")
    assert copied == 1
    snap = await rules_service.snapshot_for_root("root-2")
    assert len(snap["chain_rules"]) == 1 and snap["chain_rules"][0]["body"] == "Save email replies as drafts only."
