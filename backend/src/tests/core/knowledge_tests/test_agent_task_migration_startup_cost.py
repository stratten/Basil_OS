"""The agent task migration must not redo settled work on every launch, because it runs while the database's single write lock is held."""

from __future__ import annotations

import sqlite3
from contextlib import closing

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.schema_management.agent_tasks.migrations import (
    legacy_rows_missing_from_agent_tasks,
    migrate_agent_tasks_table,
)


async def _service_with_chain(tmp_path) -> SQLiteKnowledgeService:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    for task_id in ("root-a", "follow-a", "root-b"):
        await service.store_agent_task(
            agent_task_id=task_id,
            original_prompt="Prompt",
            transcribed_prompt="Prompt",
            status="completed",
        )
    with closing(sqlite3.connect(service.db_path)) as conn:
        conn.execute("UPDATE agent_tasks SET root_task_id = id, previous_task_id = NULL, chain_sequence_number = 1")
        conn.execute(
            "UPDATE agent_tasks SET root_task_id = 'root-a', chain_sequence_number = 2 WHERE id = 'follow-a'"
        )
        conn.commit()
    return service


def _run_migration(service: SQLiteKnowledgeService) -> list[str]:
    statements: list[str] = []
    with closing(sqlite3.connect(service.db_path)) as conn:
        conn.row_factory = sqlite3.Row
        conn.set_trace_callback(statements.append)
        migrate_agent_tasks_table(conn)
        conn.commit()
    return statements


def _previous(service: SQLiteKnowledgeService, task_id: str):
    with closing(sqlite3.connect(service.db_path)) as conn:
        return conn.execute("SELECT previous_task_id FROM agent_tasks WHERE id = ?", (task_id,)).fetchone()[0]


@pytest.mark.asyncio
async def test_a_chain_root_is_not_rewritten_but_a_follow_up_still_gets_its_previous_task(tmp_path) -> None:
    service = await _service_with_chain(tmp_path)

    statements = _run_migration(service)

    assert _previous(service, "follow-a") == "root-a"
    assert _previous(service, "root-a") is None
    assert _previous(service, "root-b") is None
    chain_updates = [s for s in statements if "UPDATE agent_tasks SET previous_task_id" in s]
    assert len(chain_updates) == 1, f"Only the follow-up needs a write, saw: {chain_updates}"
    assert "follow-a" in chain_updates[0]


@pytest.mark.asyncio
async def test_a_second_run_writes_no_chain_links_at_all(tmp_path) -> None:
    service = await _service_with_chain(tmp_path)
    _run_migration(service)

    statements = _run_migration(service)

    assert [s for s in statements if "UPDATE agent_tasks SET previous_task_id" in s] == []


@pytest.mark.asyncio
async def test_an_empty_previous_task_is_still_normalized_to_null(tmp_path) -> None:
    service = await _service_with_chain(tmp_path)
    with closing(sqlite3.connect(service.db_path)) as conn:
        conn.execute("UPDATE agent_tasks SET previous_task_id = '' WHERE id = 'root-b'")
        conn.commit()

    _run_migration(service)

    assert _previous(service, "root-b") is None


@pytest.mark.asyncio
async def test_a_fully_copied_legacy_table_is_not_read_again(tmp_path) -> None:
    service = await _service_with_chain(tmp_path)
    with closing(sqlite3.connect(service.db_path)) as conn:
        conn.execute("CREATE TABLE minions AS SELECT * FROM agent_tasks")
        conn.commit()

    statements = _run_migration(service)

    assert [s for s in statements if "INSERT OR IGNORE INTO agent_tasks" in s] == []


@pytest.mark.asyncio
async def test_a_legacy_row_that_is_missing_is_still_copied(tmp_path) -> None:
    service = await _service_with_chain(tmp_path)
    with closing(sqlite3.connect(service.db_path)) as conn:
        conn.execute("CREATE TABLE minions AS SELECT * FROM agent_tasks")
        conn.execute("DELETE FROM agent_tasks WHERE id = 'root-b'")
        conn.commit()
        conn.row_factory = sqlite3.Row
        assert legacy_rows_missing_from_agent_tasks(conn) is True

    statements = _run_migration(service)

    assert [s for s in statements if "INSERT OR IGNORE INTO agent_tasks" in s]
    with closing(sqlite3.connect(service.db_path)) as conn:
        assert conn.execute("SELECT COUNT(*) FROM agent_tasks WHERE id = 'root-b'").fetchone()[0] == 1
        conn.row_factory = sqlite3.Row
        assert legacy_rows_missing_from_agent_tasks(conn) is False
