"""A task that is running a follow-up turn shows as running in the graph, whatever its first turn finished as and whichever write touches its node."""

from __future__ import annotations

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import get_sync_connection
from api.services.entity_graph.sync import sync_agent_task_in_tx, sync_checklist_item_in_tx
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

ROOT_ID = "task-root"


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "newest_turn.db"))


def _seed_chain(ks: SQLiteKnowledgeService, *, newest_status: str) -> None:
    """A root row whose own status is the first turn's (completed), plus a second turn in the given status."""
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, chain_sequence_number, timestamp, title, original_prompt, transcribed_prompt, status, latest_status) VALUES (?, ?, 0, '2026-12-18T00:00:00Z', 'Chain', 'p', 'p', 'completed', ?)",
            (ROOT_ID, ROOT_ID, newest_status),
        )
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, chain_sequence_number, timestamp, title, original_prompt, transcribed_prompt, status) VALUES ('task-turn-2', ?, 1, '2026-12-19T00:00:00Z', 'Chain', 'p', 'p', ?)",
            (ROOT_ID, newest_status),
        )
        conn.commit()


def _seed_session_and_checklist_item(ks: SQLiteKnowledgeService) -> dict:
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO agent_work_sessions (id, agent_task_id, root_task_id, goal, collection_type) VALUES ('session-1', ?, ?, 'goal', 'checklist')",
            (ROOT_ID, ROOT_ID),
        )
        conn.commit()
    return {"id": "item-1", "title": "Step", "status": "pending", "detail": ""}


async def _task_node(ks: SQLiteKnowledgeService) -> dict:
    result = await GraphViewQueryEngine(ks.db_path).execute(
        GraphViewSpec(title="Tasks", entity_types=["agent_task"], include_edges=False)
    )
    return next(node for node in result["nodes"] if node["source_record_id"] == ROOT_ID)


@pytest.mark.asyncio
async def test_a_sync_that_names_no_status_uses_the_newest_turn_not_the_first(ks):
    _seed_chain(ks, newest_status="processing")
    with get_sync_connection(ks.db_path) as conn:
        sync_agent_task_in_tx(conn, root_task_id=ROOT_ID, title="Chain")
        conn.commit()
    assert (await _task_node(ks))["work_state"] == "in_progress"


@pytest.mark.asyncio
async def test_a_checklist_item_write_does_not_turn_a_running_task_into_a_finished_one(ks):
    _seed_chain(ks, newest_status="processing")
    item = _seed_session_and_checklist_item(ks)
    with get_sync_connection(ks.db_path) as conn:
        sync_agent_task_in_tx(conn, root_task_id=ROOT_ID, title="Chain", status="processing")
        sync_checklist_item_in_tx(conn, item=item, session_id="session-1")
        conn.commit()
    assert (await _task_node(ks))["work_state"] == "in_progress"


@pytest.mark.asyncio
async def test_a_checklist_item_write_leaves_a_finished_task_finished(ks):
    _seed_chain(ks, newest_status="completed")
    item = _seed_session_and_checklist_item(ks)
    with get_sync_connection(ks.db_path) as conn:
        sync_agent_task_in_tx(conn, root_task_id=ROOT_ID, title="Chain", status="completed")
        sync_checklist_item_in_tx(conn, item=item, session_id="session-1")
        conn.commit()
    assert (await _task_node(ks))["work_state"] == "done"


@pytest.mark.asyncio
async def test_a_sync_with_no_status_keeps_an_archived_task_archived(ks):
    _seed_chain(ks, newest_status="completed")
    with get_sync_connection(ks.db_path) as conn:
        conn.execute("UPDATE agent_tasks SET archived_at = CURRENT_TIMESTAMP WHERE id = ?", (ROOT_ID,))
        sync_agent_task_in_tx(conn, root_task_id=ROOT_ID, title="Chain")
        conn.commit()
        row = conn.execute(
            "SELECT ws.work_state FROM graph_entities e JOIN entity_work_state ws ON ws.entity_id = e.id WHERE e.source_record_id = ?",
            (ROOT_ID,),
        ).fetchone()
    assert row["work_state"] == "archived"
