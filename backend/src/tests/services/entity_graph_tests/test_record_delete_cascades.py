"""Deleting a record removes its graph node and links, so no one-sided node is left and nothing comes back on the next sync."""

from __future__ import annotations

from pathlib import Path

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.services.entity_graph.sync import backfill_active_work_ledger, remove_record_graph_entity_in_tx, sync_todo_item_in_tx
from api.services.todos.repository import TodoRepository


@pytest.fixture
def ks(tmp_path: Path) -> SQLiteKnowledgeService:
    return SQLiteKnowledgeService(db_path=str(tmp_path / "basil_cascade.db"))


def _count(ks: SQLiteKnowledgeService, sql: str, *params) -> int:
    with get_sync_connection(ks.db_path) as conn:
        return conn.execute(sql, params).fetchone()[0]


@pytest.mark.asyncio
async def test_deleting_a_todo_removes_its_graph_node_and_it_does_not_return(ks):
    repo = TodoRepository(db_path=ks.db_path)
    detail, _created = await repo.create_todo_item_with_source(
        title="Send the contract",
        description="",
        notes="",
        due_at=None,
        priority="normal",
        status="open",
        responsibility="user",
        created_by_kind="user",
        created_by_id=None,
        idempotency_key=None,
        idempotency_payload_hash=None,
        source_kind=None,
        source_id=None,
        source_locator=None,
        source_excerpt=None,
    )
    assert _count(ks, "SELECT COUNT(*) FROM graph_entities WHERE source_table = 'todo_items' AND source_record_id = ?", detail.id) == 1
    await repo.delete_todo_item_with_expected_revision(todo_id=detail.id, expected_revision=detail.revision)
    assert _count(ks, "SELECT COUNT(*) FROM graph_entities WHERE source_table = 'todo_items' AND source_record_id = ?", detail.id) == 0
    with get_sync_connection(ks.db_path) as conn:
        backfill_active_work_ledger(conn, limit=50)
        conn.commit()
    assert _count(ks, "SELECT COUNT(*) FROM graph_entities WHERE source_table = 'todo_items' AND source_record_id = ?", detail.id) == 0


def test_removing_a_record_node_deletes_its_edges_and_aliases(ks):
    with get_sync_connection(ks.db_path) as conn:
        todo = sync_todo_item_in_tx(conn, todo_row={"id": "todo-x", "title": "Send the contract", "status": "pending"})
        removed = remove_record_graph_entity_in_tx(conn, source_table="todo_items", source_record_id="todo-x")
        conn.commit()
        assert removed == {"entity_id": todo["id"], "links_removed": 0}
        assert conn.execute("SELECT COUNT(*) FROM entity_aliases WHERE entity_id = ?", (todo["id"],)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM entity_work_state WHERE entity_id = ?", (todo["id"],)).fetchone()[0] == 0
        assert remove_record_graph_entity_in_tx(conn, source_table="todo_items", source_record_id="todo-x") is None
