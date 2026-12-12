"""Closing the waiting user interactions left on finished tasks runs after startup and never holds the write lock while it scans."""

from __future__ import annotations

import json
import sqlite3
from contextlib import closing

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations.restart_recovery import (
    STALE_INTERACTION_WRITE_BATCH_SIZE,
    apply_stale_interaction_changes,
    find_stale_waiting_interactions,
)
from api.services.agent_processing.lifecycle.runtime.user_interaction_timeline import build_user_interaction_entry


def _waiting_timeline(interaction_id: str = "ap-1") -> str:
    return json.dumps([
        {"type": "step", "text": "before"},
        build_user_interaction_entry(interaction_id=interaction_id, kind="approval", prompt="ls"),
    ])


def _set_timeline(service: SQLiteKnowledgeService, task_id: str, timeline: str) -> None:
    with closing(sqlite3.connect(service.db_path)) as conn:
        conn.execute("UPDATE agent_tasks SET execution_timeline = ? WHERE id = ?", (timeline, task_id))
        conn.commit()


def _timeline(service: SQLiteKnowledgeService, task_id: str) -> str:
    with closing(sqlite3.connect(service.db_path)) as conn:
        return conn.execute("SELECT execution_timeline FROM agent_tasks WHERE id = ?", (task_id,)).fetchone()[0]


async def _store(service: SQLiteKnowledgeService, task_id: str, status: str) -> None:
    await service.store_agent_task(
        agent_task_id=task_id,
        original_prompt="Prompt",
        transcribed_prompt="Prompt",
        status=status,
    )


def _interaction_statuses(timeline_json: str) -> list[str]:
    return [
        entry["metadata"]["user_interaction"]["status"]
        for entry in json.loads(timeline_json)
        if isinstance(entry.get("metadata"), dict) and "user_interaction" in entry["metadata"]
    ]


@pytest.mark.asyncio
async def test_a_finished_task_with_a_waiting_interaction_is_closed(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    for status in ("completed", "failed", "canceled"):
        await _store(service, f"task-{status}", status)
        _set_timeline(service, f"task-{status}", _waiting_timeline())

    closed = await service.agent_task_service.close_stale_waiting_interactions()

    assert closed == 3
    for status in ("completed", "failed", "canceled"):
        assert _interaction_statuses(_timeline(service, f"task-{status}")) == ["canceled"]


@pytest.mark.asyncio
async def test_a_task_that_can_still_be_answered_is_left_alone(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    for status in ("processing", "awaiting_user_input", "paused"):
        await _store(service, f"task-{status}", status)
        _set_timeline(service, f"task-{status}", _waiting_timeline())
    before = {status: _timeline(service, f"task-{status}") for status in ("processing", "awaiting_user_input", "paused")}

    closed = await service.agent_task_service.close_stale_waiting_interactions()

    assert closed == 0
    for status, original in before.items():
        assert _timeline(service, f"task-{status}") == original


@pytest.mark.asyncio
async def test_timelines_without_a_waiting_interaction_are_not_rewritten(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    await _store(service, "task-plain", "completed")
    await _store(service, "task-empty", "completed")
    await _store(service, "task-answered", "completed")
    plain = json.dumps([{"type": "step", "text": "no questions here"}])
    answered = json.dumps([build_user_interaction_entry(interaction_id="ap-9", kind="approval", prompt="ls", status="approved")])
    _set_timeline(service, "task-plain", plain)
    _set_timeline(service, "task-empty", "")
    _set_timeline(service, "task-answered", answered)

    closed = await service.agent_task_service.close_stale_waiting_interactions()

    assert closed == 0
    assert _timeline(service, "task-plain") == plain
    assert _timeline(service, "task-empty") == ""
    assert _timeline(service, "task-answered") == answered


@pytest.mark.asyncio
async def test_a_malformed_timeline_is_skipped_and_the_rest_still_close(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    await _store(service, "task-broken", "completed")
    await _store(service, "task-good", "completed")
    broken = '{"user_interaction": "waiting" not json'
    _set_timeline(service, "task-broken", broken)
    _set_timeline(service, "task-good", _waiting_timeline())

    closed = await service.agent_task_service.close_stale_waiting_interactions()

    assert closed == 1
    assert _timeline(service, "task-broken") == broken
    assert _interaction_statuses(_timeline(service, "task-good")) == ["canceled"]


@pytest.mark.asyncio
async def test_many_tasks_close_across_several_write_batches(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    task_count = STALE_INTERACTION_WRITE_BATCH_SIZE * 2 + 7
    for index in range(task_count):
        await _store(service, f"task-{index}", "completed")
        _set_timeline(service, f"task-{index}", _waiting_timeline(f"ap-{index}"))

    closed = await service.agent_task_service.close_stale_waiting_interactions()

    assert closed == task_count
    assert await service.agent_task_service.close_stale_waiting_interactions() == 0, "A second pass finds nothing left to close"
    for index in (0, STALE_INTERACTION_WRITE_BATCH_SIZE, task_count - 1):
        assert _interaction_statuses(_timeline(service, f"task-{index}")) == ["canceled"]


@pytest.mark.asyncio
async def test_a_timeline_that_changed_after_the_scan_is_not_overwritten(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    await _store(service, "task-race", "completed")
    _set_timeline(service, "task-race", _waiting_timeline())

    with closing(sqlite3.connect(service.db_path)) as conn:
        conn.row_factory = sqlite3.Row
        changes = find_stale_waiting_interactions(conn)
    assert len(changes) == 1

    newer = json.dumps([{"type": "step", "text": "written after the scan"}])
    _set_timeline(service, "task-race", newer)

    with closing(sqlite3.connect(service.db_path)) as conn:
        assert apply_stale_interaction_changes(conn, changes) == 0
        conn.commit()

    assert _timeline(service, "task-race") == newer


@pytest.mark.asyncio
async def test_interrupting_active_tasks_no_longer_scans_finished_timelines(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    await _store(service, "task-done", "completed")
    _set_timeline(service, "task-done", _waiting_timeline())
    original = _timeline(service, "task-done")

    await service.agent_task_service.mark_interrupted_active_agent_tasks()

    assert _timeline(service, "task-done") == original, "The cleanup is a separate step that runs after startup"
