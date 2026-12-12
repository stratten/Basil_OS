"""Tests that task event notifications name the chain they belong to, so a window never mistakes a retry or follow-up turn for a new chain."""

from __future__ import annotations

import asyncio
import sys
from types import SimpleNamespace

from api.services.agent_processing.lifecycle.submission.agent_task_processing.agent_task_event_handlers import AgentTaskEventHandlers

TASK_ID = "turn-3"
CHAIN_DATA = {"root_task_id": "root-1", "previous_task_id": "turn-2"}


class RecordingWebSocketManager:
    def __init__(self) -> None:
        self.sent: list[dict] = []

    async def broadcast(self, message: dict) -> None:
        self.sent.append(message)


def _handlers() -> tuple[AgentTaskEventHandlers, RecordingWebSocketManager]:
    manager = RecordingWebSocketManager()
    handlers = AgentTaskEventHandlers(db_service=None, websocket_manager=manager)
    return handlers, manager


def _event(agent_task_data: dict) -> SimpleNamespace:
    return SimpleNamespace(agent_task_id=TASK_ID, agent_task_data=agent_task_data)


def _run(coroutine_factory) -> None:
    """Run a handler inside an event loop and let the broadcast tasks it schedules finish."""

    async def runner() -> None:
        coroutine_factory()
        await asyncio.sleep(0)
        await asyncio.sleep(0)

    asyncio.run(runner())


def test_notification_gains_chain_identity_from_chain_source() -> None:
    handlers, manager = _handlers()

    _run(lambda: handlers._send_frontend_notification(TASK_ID, {"event_type": "agent_task_progress"}, chain_source=CHAIN_DATA))

    assert manager.sent == [
        {
            "event_type": "agent_task_progress",
            "root_task_id": "root-1",
            "previous_task_id": "turn-2",
            "agent_task_id": TASK_ID,
            "timestamp": manager.sent[0]["timestamp"],
        }
    ]


def test_notification_keeps_identity_it_already_names() -> None:
    handlers, manager = _handlers()

    _run(lambda: handlers._send_frontend_notification(TASK_ID, {"event_type": "agent_task_progress", "root_task_id": "named-root"}, chain_source=CHAIN_DATA))

    assert manager.sent[0]["root_task_id"] == "named-root"
    assert manager.sent[0]["previous_task_id"] == "turn-2"


def test_notification_adds_nothing_when_the_task_has_no_chain() -> None:
    handlers, manager = _handlers()

    _run(lambda: handlers._send_frontend_notification(TASK_ID, {"event_type": "agent_task_progress"}, chain_source={"root_task_id": None, "previous_task_id": ""}))
    _run(lambda: handlers._send_frontend_notification(TASK_ID, {"event_type": "agent_task_progress"}, chain_source=None))

    assert all("root_task_id" not in message and "previous_task_id" not in message for message in manager.sent)
    assert len(manager.sent) == 2


def test_processing_started_names_the_chain(monkeypatch) -> None:
    monkeypatch.setitem(sys.modules, "api.main", SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace())))
    handlers, manager = _handlers()

    async def no_processing(agent_task_id: str) -> None:
        return None

    monkeypatch.setattr(handlers, "_perform_processing", no_processing)

    _run(lambda: handlers.handle_processing_started(_event(CHAIN_DATA), None))

    progress = [message for message in manager.sent if message["event_type"] == "agent_task_progress"]
    assert len(progress) == 1
    assert progress[0]["step"] == "Processing request"
    assert progress[0]["root_task_id"] == "root-1"
    assert progress[0]["previous_task_id"] == "turn-2"


def test_routing_failure_names_the_chain() -> None:
    handlers, manager = _handlers()
    monkeypatched_release = []
    handlers._release_lifecycle_for_task = lambda task_id, reason: monkeypatched_release.append((task_id, reason))

    _run(lambda: handlers.handle_routing_failed(_event(CHAIN_DATA), None))

    assert manager.sent[0]["event_type"] == "agent_task_result"
    assert manager.sent[0]["root_task_id"] == "root-1"
    assert manager.sent[0]["previous_task_id"] == "turn-2"


def test_clarification_request_names_the_chain() -> None:
    handlers, manager = _handlers()

    _run(lambda: handlers.handle_routing_needs_clarification(_event({**CHAIN_DATA, "operation_parameters": {"clarification_message": "Which one?"}}), None))

    assert manager.sent[0]["requires_clarification"] is True
    assert manager.sent[0]["root_task_id"] == "root-1"
    assert manager.sent[0]["previous_task_id"] == "turn-2"
