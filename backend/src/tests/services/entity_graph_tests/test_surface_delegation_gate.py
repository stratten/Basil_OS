"""The delegation gate: surface requests that must not start agents or use other tools until the user agrees."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.agent_processing.lifecycle.execution_graph.agent_loop_delegation_gate import (
    DelegationGateMiddleware,
    is_delegation_gated,
)
from api.services.agent_processing.lifecycle.execution_graph.execution_options import (
    build_surface_context_prompt_section,
    prepare_surface_steering_broadcast,
)
from api.services.agent_processing.tools.internal_basil_tools.work_ledger_tool import _work_ledger_impl

SURFACE = {"surface": "pensieve", "surface_instance_id": "gl_gate", "current_spec": {"title": "All Open Work"}}


def test_gate_requires_surface_context_and_no_confirmation():
    assert is_delegation_gated({"confirm_before_delegating": True, "surface_context": SURFACE}) is True
    assert is_delegation_gated({"confirm_before_delegating": True, "delegation_confirmed": True, "surface_context": SURFACE}) is False
    assert is_delegation_gated({"confirm_before_delegating": False, "surface_context": SURFACE}) is False
    assert is_delegation_gated({"confirm_before_delegating": True}) is False
    assert is_delegation_gated({"confirm_before_delegating": True, "surface_context": {}}) is False
    assert is_delegation_gated(None) is False


@pytest.mark.asyncio
async def test_middleware_runs_work_ledger_and_refuses_everything_else():
    middleware = DelegationGateMiddleware()
    calls = []

    async def handler(request):
        calls.append(request.tool_call["name"])
        return "ran"

    for allowed in ("work_ledger", "load_tool_family", "stored_result"):
        request = SimpleNamespace(tool_call={"name": allowed, "id": "c1"})
        assert await middleware.awrap_tool_call(request, handler) == "ran"
    assert calls == ["work_ledger", "load_tool_family", "stored_result"]

    refused = await middleware.awrap_tool_call(SimpleNamespace(tool_call={"name": "run_shell_command", "id": "c2"}), handler)
    assert refused.status == "error"
    assert refused.tool_call_id == "c2"
    assert "propose_delegation" in refused.content
    assert calls == ["work_ledger", "load_tool_family", "stored_result"]


def test_prompt_changes_with_the_gate_and_carries_the_routing_rules():
    gated = build_surface_context_prompt_section(SURFACE, delegation_gated=True)
    open_run = build_surface_context_prompt_section(SURFACE)
    assert "propose_delegation" in gated
    assert "propose_delegation" not in open_run
    assert "use your full Basil tools" in open_run
    assert "use your full Basil tools" not in gated
    for section in (gated, open_run):
        assert "never an entity" in section
        assert "the view itself" in section
        assert "draft_reply" in section


def test_new_surface_events_pass_through_untagged():
    for event in ("graph_delegation_proposed", "graph_reply_drafted"):
        payload = {"event_type": event, "agent_task_id": "t1", "session_type": None}
        assert prepare_surface_steering_broadcast(payload) is payload


@pytest.fixture
def broadcast_log(tmp_path, monkeypatch):
    ks = SQLiteKnowledgeService(db_path=str(tmp_path / "gate.db"))
    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: ks)
    sent = []

    async def _fake_broadcast(self, message_data):
        sent.append(message_data)

    monkeypatch.setattr(
        "api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster.AgentTaskEventBroadcaster.broadcast",
        _fake_broadcast,
    )
    return ks, sent


@pytest.mark.asyncio
async def test_propose_delegation_broadcasts_a_card_and_validates_input(broadcast_log):
    _, sent = broadcast_log
    ok = json.loads(await _work_ledger_impl(
        action="propose_delegation",
        delegation_prompt="Export the 300 overdue items to a CSV and email it to Miriam.",
        reason="This needs an agent.",
        surface_instance_id="gl_gate",
    ))
    assert ok["success"] is True and ok["proposed"] is True
    event = sent[-1]
    assert event["event_type"] == "graph_delegation_proposed"
    assert event["surface_instance_id"] == "gl_gate"
    assert event["prompt"].startswith("Export the 300")
    assert event["summary"] == "This needs an agent."

    empty = json.loads(await _work_ledger_impl(action="propose_delegation", delegation_prompt="   "))
    assert empty["success"] is False
    too_long = json.loads(await _work_ledger_impl(action="propose_delegation", delegation_prompt="x" * 8001))
    assert too_long["success"] is False
    assert len(sent) == 1


@pytest.mark.asyncio
async def test_draft_reply_only_drafts_for_replyable_entities(broadcast_log):
    ks, sent = broadcast_log
    task_entity = await ks.entity_graph_repository.upsert_entity(
        entity_type="agent_task", display_name="Vendor follow-up", source_table="agent_tasks", source_record_id="root-1",
    )
    todo_entity = await ks.entity_graph_repository.upsert_entity(
        entity_type="todo", display_name="Buy milk", source_table="todos", source_record_id="todo-1",
    )

    ok = json.loads(await _work_ledger_impl(
        action="draft_reply", target_entity_id=task_entity["id"], draft_text="Yes, approve it.", surface_instance_id="gl_gate",
    ))
    assert ok["success"] is True
    assert sent[-1]["event_type"] == "graph_reply_drafted"
    assert sent[-1]["entity_id"] == task_entity["id"]
    assert sent[-1]["draft_text"] == "Yes, approve it."
    assert sent[-1]["display_name"] == "Vendor follow-up"

    sent_before = len(sent)
    for kwargs in (
        {"target_entity_id": todo_entity["id"], "draft_text": "hello"},
        {"target_entity_id": "missing", "draft_text": "hello"},
        {"target_entity_id": task_entity["id"], "draft_text": ""},
        {"target_entity_id": task_entity["id"], "draft_text": "y" * 4001},
        {"draft_text": "hello"},
    ):
        result = json.loads(await _work_ledger_impl(action="draft_reply", **kwargs))
        assert result["success"] is False
    assert len(sent) == sent_before


class _FakeCoordinator:
    _llm_model = object()
    _websocket_manager = None

    async def _ensure_llm_components_initialized(self, context=None):
        return None


class _FakeAnalyzer:
    def __init__(self, llm_model=None):
        pass

    async def analyze_request(self, request, context):
        return {"analysis": "stub"}


@pytest.mark.asyncio
@pytest.mark.parametrize("gated", [True, False])
async def test_analyze_node_skips_the_escalation_judge_only_when_gated(monkeypatch, gated):
    from api.services.agent_processing.lifecycle.execution_graph import agent_graph_nodes, execution_options
    from api.services.agent_processing.lifecycle.execution_graph.agent_progress_system import PlanningState

    judge_calls = []

    async def _fake_judge(model, user_request, surface_context=None):
        judge_calls.append(user_request)
        return execution_options.SurfaceSteeringDecision(escalate=False, reason="stub")

    monkeypatch.setattr(agent_graph_nodes, "_get_run_coordinator", lambda state: _FakeCoordinator())
    monkeypatch.setattr(agent_graph_nodes, "RequestAnalyzer", _FakeAnalyzer)
    monkeypatch.setattr(execution_options, "decide_surface_steering_escalation", _fake_judge)

    options = {
        "skip_skill_check": True,
        "skip_standing_rules": True,
        "ephemeral_if_read_only": True,
        "confirm_before_delegating": gated,
        "surface_context": SURFACE,
    }
    state = PlanningState(user_agent_task="send everyone an email", context={"execution_options": options})
    updates = await agent_graph_nodes._node_analyze_request(state)

    assert state.context["surface_escalation_evaluated"] is True
    assert "escalated_to_full_pipeline" not in updates
    if gated:
        assert judge_calls == []
        assert state.context["surface_delegation_gated"] is True
    else:
        assert judge_calls == ["send everyone an email"]
        assert "surface_delegation_gated" not in state.context


@pytest.mark.asyncio
async def test_confirmed_delegation_escalates_without_asking_the_judge(monkeypatch):
    from api.services.agent_processing.lifecycle.execution_graph import agent_graph_nodes, execution_options
    from api.services.agent_processing.lifecycle.execution_graph.agent_progress_system import PlanningState

    async def _judge_must_not_run(*args, **kwargs):
        raise AssertionError("the escalation judge must not run after the user pressed Start")

    monkeypatch.setattr(agent_graph_nodes, "_get_run_coordinator", lambda state: _FakeCoordinator())
    monkeypatch.setattr(agent_graph_nodes, "RequestAnalyzer", _FakeAnalyzer)
    monkeypatch.setattr(execution_options, "decide_surface_steering_escalation", _judge_must_not_run)

    options = {
        "skip_skill_check": True,
        "skip_standing_rules": True,
        "ephemeral_if_read_only": True,
        "confirm_before_delegating": True,
        "delegation_confirmed": True,
        "surface_context": SURFACE,
    }
    state = PlanningState(user_agent_task="send everyone an email", context={"execution_options": options})
    await agent_graph_nodes._node_analyze_request(state)

    assert state.context.get("surface_delegation_gated") is None
    assert state.context["surface_escalation_evaluated"] is True
