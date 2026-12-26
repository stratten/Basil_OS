"""A graph node for an agent task says whether it changed after the user last viewed it, and marking it viewed clears the flag."""

from __future__ import annotations

import sqlite3

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import get_sync_connection
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.schema_management.agent_tasks.migrations import (
    migrate_agent_tasks_table,
)
from api.dependencies import get_sqlite_knowledge_service
from api.routes.agent_tasks import viewed_routes
from api.services.entity_graph.sync import sync_agent_task_in_tx
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

ROOT_ID = "task-root"


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "unread_flag.db"))


def _seed_and_sync(ks: SQLiteKnowledgeService, status: str, *, archived: bool = False) -> None:
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, chain_sequence_number, timestamp, title, original_prompt, transcribed_prompt, status, latest_status, archived_at) VALUES (?, ?, 0, '2026-12-18T00:00:00Z', 'Chain', 'p', 'p', ?, ?, ?)",
            (ROOT_ID, ROOT_ID, status, status, "2026-12-18 00:00:00" if archived else None),
        )
        sync_agent_task_in_tx(conn, root_task_id=ROOT_ID, title="Chain", status=status)
        conn.commit()


def _set_times(ks: SQLiteKnowledgeService, updated_at: str, last_viewed_at: str | None) -> None:
    with get_sync_connection(ks.db_path) as conn:
        conn.execute("UPDATE agent_tasks SET updated_at = ?, last_viewed_at = ? WHERE id = ?", (updated_at, last_viewed_at, ROOT_ID))
        conn.commit()


async def _task_node(ks: SQLiteKnowledgeService) -> dict:
    result = await GraphViewQueryEngine(ks.db_path).execute(
        GraphViewSpec(title="Tasks", entity_types=["agent_task"], include_edges=False)
    )
    return next(node for node in result["nodes"] if node["source_record_id"] == ROOT_ID)


@pytest.mark.asyncio
async def test_a_finished_task_that_was_never_viewed_is_unread(ks):
    _seed_and_sync(ks, "completed")
    _set_times(ks, "2026-12-20 10:00:00", None)
    assert (await _task_node(ks))["unread"] is True


@pytest.mark.asyncio
async def test_a_task_updated_after_its_last_view_is_unread_and_one_viewed_after_its_update_is_not(ks):
    _seed_and_sync(ks, "completed")
    _set_times(ks, "2026-12-20 10:00:00", "2026-12-20 09:00:00")
    assert (await _task_node(ks))["unread"] is True
    _set_times(ks, "2026-12-20 10:00:00", "2026-12-20 10:00:00")
    assert (await _task_node(ks))["unread"] is False
    _set_times(ks, "2026-12-20 10:00:00", "2026-12-20 11:30:00")
    assert (await _task_node(ks))["unread"] is False


@pytest.mark.asyncio
async def test_a_running_task_is_not_flagged_but_a_paused_one_is(ks):
    _seed_and_sync(ks, "processing")
    _set_times(ks, "2026-12-20 10:00:00", None)
    assert (await _task_node(ks))["unread"] is False
    with get_sync_connection(ks.db_path) as conn:
        sync_agent_task_in_tx(conn, root_task_id=ROOT_ID, title="Chain", status="paused")
        conn.commit()
    assert (await _task_node(ks))["unread"] is True


@pytest.mark.asyncio
async def test_an_archived_task_is_not_flagged(ks):
    _seed_and_sync(ks, "completed", archived=True)
    _set_times(ks, "2026-12-20 10:00:00", None)
    result = await GraphViewQueryEngine(ks.db_path).execute(
        GraphViewSpec(title="Tasks", entity_types=["agent_task"], include_edges=False, include_archived=True)
    )
    node = next((n for n in result["nodes"] if n["source_record_id"] == ROOT_ID), None)
    assert node is None or node["unread"] is False


@pytest.mark.asyncio
async def test_a_non_task_node_is_never_flagged(ks):
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO graph_entities (id, entity_type, display_name, canonical_key, source_table, source_record_id, summary) VALUES ('todo-1', 'todo', 'A to-do', 'todo:1', 'todo_items', '1', '')"
        )
        conn.execute("INSERT INTO entity_work_state (entity_id, work_state) VALUES ('todo-1', 'open')")
        conn.commit()
    result = await GraphViewQueryEngine(ks.db_path).execute(GraphViewSpec(title="All", entity_types=["todo"], include_edges=False))
    assert [node["id"] for node in result["nodes"]] == ["todo-1"]
    assert result["nodes"][0]["unread"] is False


@pytest.fixture
def client(ks):
    app = FastAPI()
    app.include_router(viewed_routes.router, prefix="/api/v1/agent-tasks")
    app.dependency_overrides[get_sqlite_knowledge_service] = lambda: ks
    return TestClient(app)


@pytest.mark.asyncio
async def test_marking_a_chain_viewed_clears_the_flag_from_any_turn_without_touching_updated_at(ks, client):
    _seed_and_sync(ks, "completed")
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, previous_task_id, chain_sequence_number, timestamp, original_prompt, transcribed_prompt, status) VALUES ('turn2', ?, ?, 1, '2026-12-18T01:00:00Z', 'q', 'q', 'completed')",
            (ROOT_ID, ROOT_ID),
        )
        conn.commit()
    _set_times(ks, "2026-12-20 10:00:00", None)
    assert (await _task_node(ks))["unread"] is True
    assert client.put("/api/v1/agent-tasks/viewed/turn2").json() == {"success": True}
    assert (await _task_node(ks))["unread"] is False
    with sqlite3.connect(ks.db_path) as conn:
        assert conn.execute("SELECT updated_at FROM agent_tasks WHERE id = ?", (ROOT_ID,)).fetchone()[0] == "2026-12-20 10:00:00"


def test_marking_a_missing_task_viewed_is_a_404(client):
    assert client.put("/api/v1/agent-tasks/viewed/nope").status_code == 404


def test_the_migration_adds_the_column_once_and_marks_existing_chains_viewed(tmp_path):
    database = SQLiteKnowledgeService(tmp_path / "legacy.db")
    with sqlite3.connect(database.db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, chain_sequence_number, timestamp, original_prompt, transcribed_prompt, status) VALUES ('old', 'old', 0, '2026-01-01T00:00:00Z', 'p', 'p', 'completed')"
        )
        conn.execute("ALTER TABLE agent_tasks DROP COLUMN last_viewed_at")
        conn.row_factory = sqlite3.Row
        migrate_agent_tasks_table(conn)
        seeded = conn.execute("SELECT last_viewed_at FROM agent_tasks WHERE id = 'old'").fetchone()[0]
        conn.execute("UPDATE agent_tasks SET last_viewed_at = NULL WHERE id = 'old'")
        migrate_agent_tasks_table(conn)
        after_second_run = conn.execute("SELECT last_viewed_at FROM agent_tasks WHERE id = 'old'").fetchone()[0]
    assert seeded is not None
    assert after_second_run is None
