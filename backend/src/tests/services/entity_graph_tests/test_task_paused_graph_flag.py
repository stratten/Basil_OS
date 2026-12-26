"""A paused run is stored as in progress, so the graph node carries a separate flag that says it is stopped."""

from __future__ import annotations

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import get_sync_connection
from api.services.entity_graph.sync import sync_agent_task_in_tx
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

ROOT_ID = "task-root"


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "paused_flag.db"))


def _seed_and_sync(ks: SQLiteKnowledgeService, status: str) -> None:
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, chain_sequence_number, timestamp, title, original_prompt, transcribed_prompt, status, latest_status) VALUES (?, ?, 0, '2026-12-18T00:00:00Z', 'Chain', 'p', 'p', ?, ?)",
            (ROOT_ID, ROOT_ID, status, status),
        )
        sync_agent_task_in_tx(conn, root_task_id=ROOT_ID, title="Chain", status=status)
        conn.commit()


async def _task_node(ks: SQLiteKnowledgeService) -> dict:
    result = await GraphViewQueryEngine(ks.db_path).execute(
        GraphViewSpec(title="Tasks", entity_types=["agent_task"], include_edges=False)
    )
    return next(node for node in result["nodes"] if node["source_record_id"] == ROOT_ID)


@pytest.mark.asyncio
async def test_a_paused_task_is_in_progress_and_flagged_paused(ks):
    _seed_and_sync(ks, "paused")
    node = await _task_node(ks)
    assert node["work_state"] == "in_progress"
    assert node["waiting_on_user"] is False
    assert node["paused"] is True


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["processing", "completed", "awaiting_input"])
async def test_a_task_in_any_other_state_is_not_flagged_paused(ks, status):
    _seed_and_sync(ks, status)
    node = await _task_node(ks)
    assert node["paused"] is False
