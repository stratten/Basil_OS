from datetime import datetime
from types import SimpleNamespace

import pytest

from api.services.agent_processing.lifecycle.submission import AgentTaskSubmissionService


def _turn(task_id: str, sequence: int, root_task_id: str | None = None):
    return SimpleNamespace(
        id=task_id,
        root_task_id=root_task_id,
        previous_task_id=None,
        chain_sequence_number=sequence,
        transcribed_prompt=f"turn {sequence}",
        timestamp=datetime(2026, 12, 9, 8, sequence, 0),
        status="completed",
        result_data=None,
        operation_parameters=None,
        accumulated_artifacts=None,
    )


class _Db:
    def __init__(self, turns):
        self.turns = {turn.id: turn for turn in turns}

    async def get_agent_task(self, agent_task_id):
        return self.turns.get(agent_task_id)

    async def get_agent_task_chain(self, root_task_id):
        members = [t for t in self.turns.values() if t.id == root_task_id or t.root_task_id == root_task_id]
        return sorted(members, key=lambda t: t.chain_sequence_number)


def _service(*turns):
    return SimpleNamespace(db_service=_Db(turns))


CHAIN = (_turn("root", 0), _turn("middle", 1, "root"), _turn("latest", 2, "root"))


@pytest.mark.asyncio
async def test_a_reply_typed_on_a_card_that_never_reached_the_database_joins_the_chain_it_follows():
    context = await AgentTaskSubmissionService._build_chain_context(
        _service(*CHAIN), "ghost-card", previous_task_id="latest"
    )

    assert context is not None
    assert context["root_task_id"] == "root"
    assert context["previous_task_id"] == "latest"
    assert context["chain_sequence_number"] == 3
    assert [item["id"] for item in context["accumulated_artifacts"]["chain_agentTasks"]] == ["root", "middle", "latest"]


@pytest.mark.asyncio
async def test_the_chain_root_is_used_when_the_previous_turn_is_itself_the_root():
    context = await AgentTaskSubmissionService._build_chain_context(
        _service(*CHAIN), "ghost-card", previous_task_id="root"
    )

    assert context["root_task_id"] == "root"
    assert context["previous_task_id"] == "root"


@pytest.mark.asyncio
async def test_a_known_root_is_not_replaced_by_the_previous_turn():
    other = (_turn("other-root", 0), _turn("other-turn", 1, "other-root"))

    context = await AgentTaskSubmissionService._build_chain_context(
        _service(*CHAIN, *other), "root", previous_task_id="other-turn"
    )

    assert context["root_task_id"] == "root"
    assert context["previous_task_id"] == "other-turn"


@pytest.mark.asyncio
async def test_a_turn_id_given_as_the_root_still_resolves_to_its_chain():
    context = await AgentTaskSubmissionService._build_chain_context(_service(*CHAIN), "middle")

    assert context["root_task_id"] == "root"


@pytest.mark.asyncio
async def test_nothing_is_joined_when_neither_the_root_nor_the_previous_turn_exists():
    assert await AgentTaskSubmissionService._build_chain_context(
        _service(*CHAIN), "ghost-card", previous_task_id="ghost-previous"
    ) is None


@pytest.mark.asyncio
async def test_nothing_is_joined_when_the_root_is_missing_and_no_previous_turn_is_named():
    assert await AgentTaskSubmissionService._build_chain_context(_service(*CHAIN), "ghost-card") is None


@pytest.mark.asyncio
async def test_a_previous_turn_equal_to_the_missing_root_is_not_looked_up_twice():
    db = _Db(CHAIN)
    calls = []
    original = db.get_agent_task

    async def counting_get(agent_task_id):
        calls.append(agent_task_id)
        return await original(agent_task_id)

    db.get_agent_task = counting_get

    assert await AgentTaskSubmissionService._build_chain_context(
        SimpleNamespace(db_service=db), "ghost-card", previous_task_id="ghost-card"
    ) is None
    assert calls == ["ghost-card"]


@pytest.mark.asyncio
async def test_the_fast_lane_check_reads_the_chain_the_previous_turn_belongs_to(monkeypatch):
    import api.services.agent_processing.lifecycle.submission.agent_task_submission_service as submission_module
    from unittest.mock import AsyncMock

    from api.services.agent_processing.lifecycle.submission.fast_lane_intent_gate import FastLaneDecision

    service = object.__new__(AgentTaskSubmissionService)
    service.db_service = _Db(CHAIN)
    service._resolve_fast_lane_model = AsyncMock(return_value=object())
    seen = {}

    async def fake_evaluate(model, agent_task, conversation_history):
        seen["history"] = conversation_history
        return FastLaneDecision(can_answer_from_context=False, confidence=0.9, reason="x")

    monkeypatch.setattr(submission_module, "evaluate_fast_lane_intent", fake_evaluate)

    operation = await service.determine_operation_type("Check it", root_task_id="ghost-card", previous_task_id="latest")

    assert operation == "multi_step_workflow"
    assert "turn 0" in seen["history"]
