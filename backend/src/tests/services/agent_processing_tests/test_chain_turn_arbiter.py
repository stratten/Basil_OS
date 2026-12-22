"""One active user turn per chain: a follow-up replaces the earlier user turn it follows, and nothing else."""

from __future__ import annotations

import asyncio
import logging
from types import SimpleNamespace
from typing import Any, Dict, List

import pytest

from api.services.agent_processing.lifecycle.planning.agent_context_assembler import AgentContextAssembler
from api.services.agent_processing.lifecycle.submission.agent_task_processing.agent_task_cancellation import AgentTaskCancellationRegistry
from api.services.agent_processing.lifecycle.submission.agent_task_processing.agent_task_orchestrator import AgentTaskOrchestrator
from api.services.agent_processing.lifecycle.submission.chain_turn_arbiter import (
    ChainTurnArbiter,
    executed_actions,
    supersession_payload,
)


def _turn(turn_id: str, status: str, *, origin_type: str | None = None, timeline: list | None = None, result_data: dict | None = None) -> SimpleNamespace:
    return SimpleNamespace(
        id=turn_id,
        root_task_id="root",
        status=status,
        origin_type=origin_type,
        transcribed_prompt=f"Request {turn_id}",
        original_prompt=f"Request {turn_id}",
        execution_timeline=timeline,
        result_data=result_data,
    )


class _Db:
    def __init__(self, turns: List[SimpleNamespace], delegated_children: set[str] | None = None, lookup_error: bool = False) -> None:
        self.turns = turns
        self.delegated_agent_repository = SimpleNamespace(get_run_for_child=self._run_for_child)
        self._delegated_children = delegated_children or set()
        self._lookup_error = lookup_error

    async def _run_for_child(self, turn_id: str):
        if self._lookup_error:
            raise RuntimeError("lookup failed")
        return object() if turn_id in self._delegated_children else None

    async def get_agent_task_chain(self, root_task_id: str):
        return list(self.turns)

    async def get_agent_task(self, task_id: str):
        return next((turn for turn in self.turns if turn.id == task_id), None)


class _Orchestrator:
    def __init__(self, db: _Db, fail_for: set[str] | None = None) -> None:
        self.db = db
        self.fail_for = fail_for or set()
        self.superseded: List[tuple[str, str, Dict[str, Any]]] = []

    async def supersede_agent_task(self, turn_id: str, superseded_by: str, payload: Dict[str, Any]) -> bool:
        if turn_id in self.fail_for:
            raise RuntimeError("could not stop")
        await asyncio.sleep(0)
        self.superseded.append((turn_id, superseded_by, payload))
        for turn in self.db.turns:
            if turn.id == turn_id:
                turn.status = "canceled"
        return True


def _arbiter(turns: List[SimpleNamespace], **kwargs) -> tuple[ChainTurnArbiter, _Orchestrator, _Db]:
    db = _Db(turns, delegated_children=kwargs.pop("delegated_children", None), lookup_error=kwargs.pop("lookup_error", False))
    orchestrator = _Orchestrator(db, fail_for=kwargs.pop("fail_for", None))
    return ChainTurnArbiter(db_service=db, orchestrator=orchestrator), orchestrator, db


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["capturing", "routing", "processing", "awaiting_user_input", "paused"])
async def test_an_active_user_turn_is_superseded(status):
    arbiter, orchestrator, _db = _arbiter([_turn("root", "completed"), _turn("t1", status)])

    stopped = await arbiter.supersede_active_turns("root", "new")

    assert stopped == ["t1"]
    assert [(turn_id, by) for turn_id, by, _payload in orchestrator.superseded] == [("t1", "new")]


@pytest.mark.asyncio
async def test_finished_turns_the_new_turn_itself_and_turns_waiting_on_delegated_work_are_left_alone():
    arbiter, orchestrator, _db = _arbiter([
        _turn("done", "completed"),
        _turn("failed", "failed"),
        _turn("canceled", "canceled"),
        _turn("waiting-delegates", "awaiting_delegation"),
        _turn("new", "capturing"),
    ])

    assert await arbiter.supersede_active_turns("root", "new") == []
    assert orchestrator.superseded == []


@pytest.mark.asyncio
async def test_turns_with_an_origin_and_delegated_children_are_exempt():
    arbiter, orchestrator, _db = _arbiter(
        [
            _turn("scheduled", "processing", origin_type="scheduled_follow_up"),
            _turn("agent-follow-up", "processing", origin_type="agent_follow_up"),
            _turn("child", "processing"),
            _turn("ordinary", "processing"),
        ],
        delegated_children={"child"},
    )

    assert await arbiter.supersede_active_turns("root", "new") == ["ordinary"]


@pytest.mark.asyncio
async def test_a_turn_is_left_running_when_it_cannot_be_told_whether_it_is_a_delegated_child():
    arbiter, orchestrator, _db = _arbiter([_turn("unknown", "processing")], lookup_error=True)

    assert await arbiter.supersede_active_turns("root", "new") == []
    assert orchestrator.superseded == []


@pytest.mark.asyncio
async def test_one_turn_that_cannot_be_stopped_does_not_stop_the_rest_from_being_superseded(caplog):
    arbiter, orchestrator, _db = _arbiter([_turn("stuck", "processing"), _turn("other", "paused")], fail_for={"stuck"})

    with caplog.at_level(logging.ERROR):
        stopped = await arbiter.supersede_active_turns("root", "new")

    assert stopped == ["other"]


@pytest.mark.asyncio
async def test_the_stored_record_names_the_request_the_actions_taken_and_the_question_it_was_waiting_on():
    timeline = [
        {"type": "step", "detail_kind": "tool_input", "id": "call-1", "summary": "Send email to Heidi"},
        {"type": "step", "detail_kind": "tool_result", "id": "call-1_result", "summary": "Completed: Send email to Heidi"},
        {"type": "step", "detail_kind": "tool_input", "id": "call-2", "summary": "Delete draft"},
        {"type": "message", "summary": "ignored"},
    ]
    turn = _turn("t1", "awaiting_user_input", timeline=timeline, result_data={"checkpoint_data": {"prompt": "Which account?"}})

    payload = supersession_payload(turn, "new")

    assert payload["canceled"] is True and payload["superseded"] is True
    assert payload["superseded_by"] == "new"
    assert payload["request"] == "Request t1"
    assert payload["executed_actions"] == ["Completed: Send email to Heidi", "Started, not finished: Delete draft"]
    assert payload["was_waiting_on_user"] == "Which account?"


def test_executed_actions_ignores_missing_malformed_and_overlong_timelines():
    assert executed_actions(None) == []
    assert executed_actions("not a timeline") == []
    assert executed_actions([None, 3, {"type": "step", "detail_kind": "tool_input"}]) == []
    many = [{"type": "step", "detail_kind": "tool_input", "id": f"c{i}", "summary": f"Action {i}"} for i in range(100)]
    assert len(executed_actions(many)) == 30
    assert executed_actions(many)[-1] == "Started, not finished: Action 99"


@pytest.mark.asyncio
async def test_six_follow_ups_submitted_together_leave_only_the_last_one_active():
    turns = [_turn("root", "completed")]
    arbiter, orchestrator, db = _arbiter(turns)
    order: List[str] = []

    async def submit(turn_id: str) -> None:
        async with arbiter.chain_slot("root"):
            await arbiter.supersede_active_turns("root", turn_id)
            await asyncio.sleep(0)
            turns.append(_turn(turn_id, "processing"))
            order.append(turn_id)

    await asyncio.gather(*(submit(f"follow-{index}") for index in range(6)))

    assert [turn.id for turn in turns if turn.status == "processing"] == [order[-1]]
    assert len(orchestrator.superseded) == 5
    assert arbiter._slots == {}


@pytest.mark.asyncio
async def test_a_slot_is_released_when_the_submission_inside_it_fails():
    arbiter, _orchestrator, _db = _arbiter([_turn("root", "completed")])

    with pytest.raises(ValueError):
        async with arbiter.chain_slot("root"):
            raise ValueError("submission failed")

    async with arbiter.chain_slot("root"):
        pass
    assert arbiter._slots == {}


@pytest.mark.asyncio
async def test_chain_root_resolves_from_the_root_or_the_previous_turn_and_is_none_for_a_new_chain():
    arbiter, _orchestrator, _db = _arbiter([_turn("root", "completed")])

    assert await arbiter.chain_root_for("root", None) == "root"
    assert await arbiter.chain_root_for("missing", "root") == "root"
    assert await arbiter.chain_root_for("missing", None) is None
    assert await arbiter.chain_root_for(None, "root") is None


@pytest.mark.asyncio
async def test_canceling_one_turn_does_not_cancel_the_other_turns_that_joined_its_chain():
    registry = AgentTaskCancellationRegistry()
    registry.join_chain("root", "older")
    registry.join_chain("root", "newer")

    registry.cancel_turn_only("older")

    assert registry.is_canceled("older") is True
    assert registry.is_canceled("newer") is False


@pytest.mark.asyncio
async def test_canceling_one_turn_cancels_only_its_own_running_task():
    registry = AgentTaskCancellationRegistry()
    started = asyncio.Event()

    async def run_forever():
        started.set()
        await asyncio.sleep(3600)

    older = asyncio.create_task(run_forever())
    newer = asyncio.create_task(run_forever())
    await started.wait()
    registry.join_chain("root", "older")
    registry.join_chain("root", "newer")
    registry.register_active_task("older", older)
    registry.register_active_task("newer", newer)

    assert registry.cancel_turn_only("older") is True
    with pytest.raises(asyncio.CancelledError):
        await older
    await asyncio.sleep(0)
    assert newer.done() is False
    newer.cancel()
    with pytest.raises(asyncio.CancelledError):
        await newer


def _orchestrator_with(db: Any, events: List[str], websocket: Any = None) -> AgentTaskOrchestrator:
    orchestrator = AgentTaskOrchestrator.__new__(AgentTaskOrchestrator)
    orchestrator.db_service = db
    orchestrator._cancellation = AgentTaskCancellationRegistry()
    orchestrator._processing_agent_tasks = {"t1"}
    orchestrator.websocket_manager = websocket
    orchestrator.logger = logging.getLogger("test_supersede")
    orchestrator._release_lifecycle_for_canceled_task = lambda turn_id: events.append("released")
    return orchestrator


@pytest.mark.asyncio
async def test_superseding_writes_the_durable_record_before_the_turn_is_stopped_and_tells_clients():
    events: List[str] = []
    broadcasts: List[dict] = []

    class Db:
        async def cancel_agent_tasks_if_active(self, *, agent_task_ids, result_data):
            events.append("db")
            assert agent_task_ids == ["t1"]
            assert result_data["superseded"] is True
            return 1

        async def get_agent_task(self, task_id):
            return SimpleNamespace(root_task_id="root")

    class Socket:
        async def broadcast(self, event):
            broadcasts.append(event)

    orchestrator = _orchestrator_with(Db(), events, Socket())
    original = orchestrator._cancellation.cancel_turn_only
    orchestrator._cancellation.cancel_turn_only = lambda turn_id: (events.append("cancel"), original(turn_id))[1]

    assert await orchestrator.supersede_agent_task("t1", "new", {"superseded": True}) is True

    assert events[:2] == ["db", "cancel"]
    assert "t1" not in orchestrator._processing_agent_tasks
    assert broadcasts == [{
        "event_type": "agent_task_canceled",
        "agent_task_id": "t1",
        "root_task_id": "root",
        "message": "Superseded by a newer follow-up",
        "superseded_by": "new",
    }]


@pytest.mark.asyncio
async def test_a_turn_that_already_ended_is_not_superseded_and_nothing_is_stopped_or_announced():
    events: List[str] = []

    class Db:
        async def cancel_agent_tasks_if_active(self, *, agent_task_ids, result_data):
            return 0

    orchestrator = _orchestrator_with(Db(), events, SimpleNamespace(broadcast=lambda event: events.append("broadcast")))

    assert await orchestrator.supersede_agent_task("t1", "new", {}) is False
    assert await orchestrator.supersede_agent_task("  ", "new", {}) is False
    assert events == []
    assert orchestrator._cancellation.is_canceled("t1") is False


def test_a_superseded_turn_is_shown_to_the_next_turn_with_its_actions_and_is_not_replayed_as_the_models_own_words():
    assembler = AgentContextAssembler.__new__(AgentContextAssembler)

    lines = assembler._format_superseded_turn({
        "superseded": True,
        "executed_actions": ["Completed: Send email to Heidi", "Started, not finished: Delete draft"],
        "was_waiting_on_user": "Which account?",
    })
    text = "\n".join(lines)

    assert "stopped on this turn because the user sent a newer message" in text
    assert "You were waiting for the user to answer: Which account?" in text
    assert "- Completed: Send email to Heidi" in text
    assert "- Started, not finished: Delete draft" in text
    assert "Do not repeat an action listed above" in text

    bare = "\n".join(assembler._format_superseded_turn({"superseded": True}))
    assert "had not taken any tool actions" in bare


def test_a_superseded_turns_stored_result_reports_the_superseded_outcome_without_changing_other_outcomes():
    from api.routes.agent_tasks.utils import derive_result_severity, extract_result_outcome

    stored = supersession_payload(_turn("t1", "processing"), "new")

    assert extract_result_outcome(stored) == "superseded"
    assert derive_result_severity("canceled", stored) == "neutral"
    assert extract_result_outcome({"canceled": True}) is None
    assert extract_result_outcome({"superseded": False, "result_payload": {"outcome": "partial"}}) == "partial"
    assert extract_result_outcome(None) is None
