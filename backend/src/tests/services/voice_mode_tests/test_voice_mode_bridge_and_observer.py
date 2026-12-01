import json
from types import SimpleNamespace

import pytest

from api.services.voice_mode import task_observer
from api.services.voice_mode.event_tap import VoiceEventTap
from api.services.voice_mode.task_observer import MAX_TRACKED_TASKS, TaskObserver


@pytest.mark.asyncio
async def test_event_tap_forwards_dictionaries_and_parsed_json_only():
    seen = []

    async def handler(event):
        seen.append(event)

    tap = VoiceEventTap(handler)
    await tap.send_json({"event_type": "a"})
    await tap.send_json(["not", "a", "dict"])
    await tap.send_text(json.dumps({"event_type": "b"}))
    await tap.send_text("not json")
    await tap.send_text(json.dumps([1, 2]))
    await tap.send_text(None)
    assert seen == [{"event_type": "a"}, {"event_type": "b"}]


def test_tap_registration_adds_and_removes_the_connection():
    from api.services.websocket_connection_manager import active_connections

    async def ignore(event):
        return None

    tap = VoiceEventTap(ignore)
    tap.register()
    assert tap in active_connections
    tap.unregister()
    tap.unregister()
    assert tap not in active_connections


class FakeKnowledge:
    def __init__(self):
        self.callbacks = []

    def register_agent_task_callback(self, callback):
        self.callbacks.append(callback)

    def unregister_agent_task_callback(self, callback):
        self.callbacks.remove(callback)


class FakeDirectory:
    def __init__(self, origins=None):
        self.origins = origins or {}
        self.lookups = []

    async def get(self, task_id):
        self.lookups.append(task_id)
        if task_id not in self.origins:
            return None
        return SimpleNamespace(origin_type=self.origins[task_id])


def _observer(origins=None, report_status=False):
    log = []

    async def on_terminal(task_id, status):
        log.append(("terminal", task_id, status))

    async def on_attention(task_id):
        log.append(("attention", task_id))

    async def on_cleared(task_id):
        log.append(("cleared", task_id))

    async def on_status(task_id, status):
        log.append(("status", task_id, status))

    knowledge = FakeKnowledge()
    directory = FakeDirectory(origins)
    observer = TaskObserver(knowledge, directory, on_terminal=on_terminal, on_attention=on_attention, on_attention_cleared=on_cleared, on_status=on_status if report_status else None)
    return SimpleNamespace(observer=observer, log=log, knowledge=knowledge, directory=directory)


def _event(task_id="t1", status=None, event_type="status_changed", data=None):
    return SimpleNamespace(event_type=event_type, agent_task_id=task_id, new_status=status, agent_task_data=data)


@pytest.mark.asyncio
async def test_observer_registers_and_unregisters_its_callback():
    harness = _observer()
    harness.observer.start()
    assert len(harness.knowledge.callbacks) == 1
    harness.observer.stop()
    assert harness.knowledge.callbacks == []


@pytest.mark.asyncio
async def test_observer_reports_terminal_statuses_once_for_spoken_origins():
    harness = _observer({"t1": None, "t2": "conversation", "t3": "scheduled", "t5": "wake_word"})
    for task_id in ("t1", "t2", "t3", "t5"):
        await harness.observer.handle_event(_event(task_id, "completed"))
        await harness.observer.handle_event(_event(task_id, "COMPLETED "))
    assert harness.log == [("terminal", "t1", "completed"), ("terminal", "t2", "completed")]
    await harness.observer.handle_event(_event("t1", "failed"))
    assert harness.log[-1] == ("terminal", "t1", "failed")


@pytest.mark.asyncio
async def test_observer_uses_origin_from_event_data_without_a_lookup():
    harness = _observer()
    await harness.observer.handle_event(_event("t1", None, data={"status": "completed", "origin_type": "conversation"}))
    await harness.observer.handle_event(_event("t2", "completed", data={"origin_type": "scheduled"}))
    assert harness.log == [("terminal", "t1", "completed")] and harness.directory.lookups == []


@pytest.mark.asyncio
async def test_observer_treats_unknown_tasks_as_not_spoken():
    harness = _observer()
    await harness.observer.handle_event(_event("ghost", "completed"))
    assert harness.log == []


@pytest.mark.asyncio
async def test_observer_attention_lifecycle_and_cancellation():
    harness = _observer({"t1": None})
    await harness.observer.handle_event(_event("t1", "running"))
    await harness.observer.handle_event(_event("t1", "awaiting_user_input"))
    await harness.observer.handle_event(_event("t1", "needs_clarification"))
    await harness.observer.handle_event(_event("t1", "running"))
    await harness.observer.handle_event(_event("t1", "needs_clarification", event_type="clarification_added"))
    await harness.observer.handle_event(_event("t1", "canceled"))
    assert harness.log == [
        ("attention", "t1"),
        ("attention", "t1"),
        ("cleared", "t1"),
        ("attention", "t1"),
        ("cleared", "t1"),
    ]


@pytest.mark.asyncio
async def test_observer_ignores_unhandled_events_and_malformed_fields():
    harness = _observer({"t1": None})
    await harness.observer.handle_event(_event("t1", "completed", event_type="deleted"))
    await harness.observer.handle_event(_event(None, "completed"))
    await harness.observer.handle_event(_event("  ", "completed"))
    await harness.observer.handle_event(_event("t1", None))
    await harness.observer.handle_event(_event("t1", "   "))
    await harness.observer.handle_event(_event("t1", 7))
    await harness.observer.handle_event(None)
    assert harness.log == []


@pytest.mark.asyncio
async def test_observer_survives_callback_failures_and_bounds_its_memory(monkeypatch):
    async def broken(task_id, status):
        raise RuntimeError("speech failed")

    harness = _observer({"t1": None})
    harness.observer._on_terminal = broken
    await harness.observer.handle_event(_event("t1", "completed"))

    monkeypatch.setattr(task_observer, "MAX_TRACKED_TASKS", 5)
    for index in range(12):
        await harness.observer.handle_event(_event(f"task-{index}", "running"))
    assert len(harness.observer._last_status) == 5 and "task-11" in harness.observer._last_status
    assert MAX_TRACKED_TASKS == 500


@pytest.mark.asyncio
async def test_observer_reports_every_status_change_once_whatever_the_origin_and_works_without_a_status_callback():
    harness = _observer({"t1": "scheduled"}, report_status=True)
    for status in ("processing", "PROCESSING", "completed"):
        await harness.observer.handle_event(_event("t1", status))
    assert harness.log == [("status", "t1", "processing"), ("status", "t1", "completed")]
    quiet = _observer({"t1": None})
    await quiet.observer.handle_event(_event("t1", "completed"))
    assert quiet.log == [("terminal", "t1", "completed")]
