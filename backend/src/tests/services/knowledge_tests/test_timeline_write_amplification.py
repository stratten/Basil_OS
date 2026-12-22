"""Saving an agent turn's timeline must not cost a chain-wide summary pass unless something the summary reads has changed.

During a burst of follow-ups, 24 running turns saved their timelines about 4,000 times in 36 minutes. Each save re-read the chain, rewrote the root summary and synced the graph while holding the single SQLite write slot, which pinned the lock for about 87 percent of the window and made unrelated writes, such as a transcription history row, wait 30 seconds and fail.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations import context_updates
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations.root_summary import (
    recompute_root_summary,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
    initialize_sqlite_database_mode,
    reset_sqlite_connection_state_for_tests,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.schema_manager import (
    SchemaManager,
)

SENTINEL = "2000-01-01 00:00:00"


@pytest.fixture
def db_path(tmp_path: Path):
    reset_sqlite_connection_state_for_tests()
    path = str(tmp_path / "timeline_writes.db")
    initialize_sqlite_database_mode(path)
    SchemaManager(path).initialize_db()
    yield path
    reset_sqlite_connection_state_for_tests()


def _insert_task(db_path: str, task_id: str, sequence: int, status: str, prompt: str) -> None:
    conn = get_sync_connection(db_path)
    try:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, chain_sequence_number, timestamp, original_prompt, transcribed_prompt, status) "
            "VALUES (?, 'root-1', ?, ?, ?, ?, ?)",
            (task_id, sequence, f"2026-11-18 10:00:0{sequence}", prompt, prompt, status),
        )
        conn.commit()
    finally:
        conn.close()


def _row(db_path: str, sql: str, *params):
    conn = get_sync_connection(db_path)
    try:
        return conn.execute(sql, params).fetchone()
    finally:
        conn.close()


def _execute(db_path: str, sql: str, *params) -> None:
    conn = get_sync_connection(db_path)
    try:
        conn.execute(sql, params)
        conn.commit()
    finally:
        conn.close()


def _entry(entry_id: str) -> dict:
    return {"id": entry_id, "type": "step", "title": f"step {entry_id}"}


@pytest.mark.asyncio
async def test_resaving_an_identical_timeline_writes_nothing(db_path):
    _insert_task(db_path, "root-1", 1, "processing", "find the zebra report")
    timeline = [_entry("a"), _entry("b")]
    await context_updates.update_execution_timeline(db_path, "root-1", timeline)
    _execute(db_path, "UPDATE agent_tasks SET updated_at = ? WHERE id = 'root-1'", SENTINEL)

    await context_updates.update_execution_timeline(db_path, "root-1", timeline)

    assert _row(db_path, "SELECT updated_at FROM agent_tasks WHERE id = 'root-1'")["updated_at"] == SENTINEL

    await context_updates.update_execution_timeline(db_path, "root-1", [*timeline, _entry("c")])

    row = _row(db_path, "SELECT updated_at, execution_timeline FROM agent_tasks WHERE id = 'root-1'")
    assert row["updated_at"] != SENTINEL
    assert [entry["id"] for entry in json.loads(row["execution_timeline"])] == ["a", "b", "c"]


@pytest.mark.asyncio
async def test_resaving_an_identical_active_timeline_reports_success_without_writing(db_path):
    _insert_task(db_path, "root-1", 1, "processing", "find the zebra report")
    timeline = [_entry("a")]
    assert await context_updates.update_execution_timeline_if_active(db_path, "root-1", timeline) is True
    _execute(db_path, "UPDATE agent_tasks SET updated_at = ? WHERE id = 'root-1'", SENTINEL)

    assert await context_updates.update_execution_timeline_if_active(db_path, "root-1", timeline) is True

    assert _row(db_path, "SELECT updated_at FROM agent_tasks WHERE id = 'root-1'")["updated_at"] == SENTINEL


@pytest.mark.asyncio
async def test_a_timeline_save_on_a_running_chain_skips_the_summary_pass_once_it_is_indexed(db_path):
    _insert_task(db_path, "root-1", 1, "processing", "find the zebra report")
    await context_updates.update_execution_timeline(db_path, "root-1", [_entry("a")])
    assert _row(db_path, "SELECT 1 FROM agent_task_search_index_state WHERE root_task_id = 'root-1'") is not None
    _execute(
        db_path,
        "UPDATE agent_tasks SET result_data = ? WHERE id = 'root-1'",
        json.dumps({"message": "Found the aardvark file"}),
    )

    await context_updates.update_execution_timeline(db_path, "root-1", [_entry("a"), _entry("b")])

    assert _row(db_path, "SELECT result_preview FROM agent_tasks WHERE id = 'root-1'")["result_preview"] is None


@pytest.mark.asyncio
async def test_the_first_timeline_save_on_an_unindexed_running_chain_still_indexes_it(db_path):
    _insert_task(db_path, "root-1", 1, "processing", "find the zebra report")
    assert _row(db_path, "SELECT 1 FROM agent_task_search_index_state WHERE root_task_id = 'root-1'") is None

    await context_updates.update_execution_timeline(db_path, "root-1", [_entry("a")])

    assert _row(db_path, "SELECT 1 FROM agent_task_search_index_state WHERE root_task_id = 'root-1'") is not None
    assert _row(db_path, "SELECT turn_count FROM agent_tasks WHERE id = 'root-1'")["turn_count"] == 1


@pytest.mark.asyncio
async def test_a_timeline_save_on_a_finished_chain_still_refreshes_the_summary(db_path):
    _insert_task(db_path, "root-1", 1, "completed", "find the zebra report")
    conn = get_sync_connection(db_path)
    try:
        recompute_root_summary(conn, "root-1")
        conn.execute(
            "UPDATE agent_tasks SET result_data = ? WHERE id = 'root-1'",
            (json.dumps({"message": "Found the aardvark file"}),),
        )
        conn.commit()
    finally:
        conn.close()

    await context_updates.update_execution_timeline(db_path, "root-1", [_entry("a")])

    assert _row(db_path, "SELECT result_preview FROM agent_tasks WHERE id = 'root-1'")["result_preview"] == "Found the aardvark file"
