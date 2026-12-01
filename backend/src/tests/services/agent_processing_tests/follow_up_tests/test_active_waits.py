"""A window opened or reconnected during an in-run wait learns of it from the active-waits route, because the start event only reached the sockets that were open at the time."""

from __future__ import annotations

import time
from datetime import datetime

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routes.agent_tasks.core_routes import router as agent_task_router
from api.services.agent_follow_ups import wait_events
from api.services.agent_processing.lifecycle.execution_graph.tool_run_watchdog import ActiveToolRunRegistry


@pytest.fixture(autouse=True)
def _clean_registry(monkeypatch):
    async def _no_broadcast(payload, **kwargs):
        return None

    monkeypatch.setattr("api.services.websocket_connection_manager.broadcast_json_text", _no_broadcast)
    wait_events._active_waits.clear()
    yield
    wait_events._active_waits.clear()


def _now_ms() -> int:
    return round(time.time() * 1000)


@pytest.mark.asyncio
async def test_a_started_wait_is_listed_until_it_finishes():
    resume = _now_ms() + 600_000

    await wait_events.notify_wait_started("task-1", resume_at_epoch_ms=resume, reason="the suite to finish (28 of 76 done)")

    [wait] = wait_events.active_waits()
    assert (wait.agent_task_id, wait.resume_at_epoch_ms, wait.reason) == ("task-1", resume, "the suite to finish (28 of 76 done)")

    await wait_events.notify_wait_finished("task-1")

    assert wait_events.active_waits() == []


@pytest.mark.asyncio
async def test_waits_are_listed_soonest_first_and_a_second_wait_replaces_the_first_for_the_same_task():
    base = _now_ms()
    await wait_events.notify_wait_started("late", resume_at_epoch_ms=base + 500_000)
    await wait_events.notify_wait_started("soon", resume_at_epoch_ms=base + 100_000)
    await wait_events.notify_wait_started("late", resume_at_epoch_ms=base + 900_000, reason="again")

    assert [(wait.agent_task_id, wait.reason) for wait in wait_events.active_waits()] == [("soon", ""), ("late", "again")]


@pytest.mark.asyncio
async def test_a_wait_with_no_task_is_never_recorded():
    await wait_events.notify_wait_started(None, resume_at_epoch_ms=_now_ms() + 1000)
    await wait_events.notify_wait_started("", resume_at_epoch_ms=_now_ms() + 1000)

    assert wait_events.active_waits() == []


@pytest.mark.asyncio
async def test_a_wait_whose_finish_was_never_reported_is_dropped_once_long_overdue():
    overdue = _now_ms() - round((wait_events.STALE_WAIT_GRACE_SECONDS + 5) * 1000)
    await wait_events.notify_wait_started("lost", resume_at_epoch_ms=overdue)
    await wait_events.notify_wait_started("just-ended", resume_at_epoch_ms=_now_ms() - 5_000)

    assert [wait.agent_task_id for wait in wait_events.active_waits()] == ["just-ended"]


def test_the_route_lists_active_waits_and_is_empty_when_none():
    app = FastAPI()
    app.include_router(agent_task_router)
    client = TestClient(app)

    assert client.get("/api/v1/agent-tasks/waits/active").json() == {"waits": []}

    resume = _now_ms() + 120_000
    wait_events._active_waits["task-9"] = wait_events.ActiveWait("task-9", resume, "the build")

    assert client.get("/api/v1/agent-tasks/waits/active").json() == {
        "waits": [{"agent_task_id": "task-9", "resume_at_epoch_ms": resume, "reason": "the build"}]
    }


def _registry_with_a_waiting_run(**metadata):
    registry = ActiveToolRunRegistry()
    run = registry.register(run_id="run-1", agent_task_id="task-1", step_id="s1", tool_name="wait_before_checking_again", description="Executing approved tool")
    run.mark("waiting", "agent_wait_started", **metadata)
    return registry


def test_the_strip_says_what_is_awaited_and_when_the_next_check_is():
    resume_ms = round(datetime(2026, 11, 29, 12, 49, 0).timestamp() * 1000)
    registry = _registry_with_a_waiting_run(wait_reason="the suite to finish (28 of 76 done).", resume_at_epoch_ms=resume_ms)

    message = registry.assess("run-1").message

    assert message == "Waiting for the suite to finish (28 of 76 done); next check at 12:49 PM"


def test_the_waiting_message_is_stable_between_heartbeats():
    registry = _registry_with_a_waiting_run(wait_reason="the build", resume_at_epoch_ms=1_900_000_000_000)

    assert registry.assess("run-1").message == registry.assess("run-1").message


def test_a_wait_without_a_reason_or_resume_time_still_reads_plainly():
    registry = _registry_with_a_waiting_run()

    assert registry.assess("run-1").message == "Waiting before checking again"


def test_a_malformed_resume_time_is_ignored_rather_than_raising():
    registry = _registry_with_a_waiting_run(wait_reason="the build", resume_at_epoch_ms=1e30)

    assert registry.assess("run-1").message == "Waiting for the build"
