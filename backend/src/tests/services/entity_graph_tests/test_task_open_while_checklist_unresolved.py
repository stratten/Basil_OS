"""A task whose last turn finished still shows as open while its checklist has live items, and finishes once they are resolved."""

from __future__ import annotations

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import get_sync_connection
from api.services.entity_graph.sync import sync_agent_task_in_tx, sync_checklist_item_in_tx
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

ROOT_ID = "task-root"


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "open_checklist.db"))


def _seed(ks: SQLiteKnowledgeService, *, task_status: str, item_statuses: list[str], archived_items: int = 0) -> None:
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, chain_sequence_number, timestamp, title, original_prompt, transcribed_prompt, status, latest_status) VALUES (?, ?, 0, '2026-12-18T00:00:00Z', 'Chain', 'p', 'p', ?, ?)",
            (ROOT_ID, ROOT_ID, task_status, task_status),
        )
        conn.execute(
            "INSERT INTO agent_work_sessions (id, agent_task_id, root_task_id, goal, collection_type) VALUES ('session-1', ?, ?, 'goal', 'checklist')",
            (ROOT_ID, ROOT_ID),
        )
        for index, status in enumerate(item_statuses):
            conn.execute(
                "INSERT INTO agent_checklist_items (id, session_id, origin, title, status, sort_order) VALUES (?, 'session-1', 'agent', ?, ?, ?)",
                (f"item-{index}", f"Item {index}", status, index),
            )
        for index in range(archived_items):
            conn.execute(
                "INSERT INTO agent_checklist_items (id, session_id, origin, title, status, sort_order, archived_at) VALUES (?, 'session-1', 'agent', 'Old', 'pending', 99, CURRENT_TIMESTAMP)",
                (f"archived-{index}",),
            )
        conn.commit()


def _sync_task(ks: SQLiteKnowledgeService, status: str) -> None:
    with get_sync_connection(ks.db_path) as conn:
        sync_agent_task_in_tx(conn, root_task_id=ROOT_ID, title="Chain", status=status)
        conn.commit()


async def _task_node(ks: SQLiteKnowledgeService) -> dict:
    result = await GraphViewQueryEngine(ks.db_path).execute(
        GraphViewSpec(title="Tasks", entity_types=["agent_task"], include_edges=False)
    )
    return next(node for node in result["nodes"] if node["source_record_id"] == ROOT_ID)


@pytest.mark.asyncio
@pytest.mark.parametrize("task_status", ["completed", "failed", "canceled"])
async def test_a_finished_task_with_a_live_checklist_item_is_open(ks, task_status):
    _seed(ks, task_status=task_status, item_statuses=["done", "pending"])
    _sync_task(ks, task_status)
    node = await _task_node(ks)
    assert node["work_state"] == "open"
    assert node["waiting_on_user"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("live_status", ["pending", "in_progress", "waiting_user", "waiting_external"])
async def test_every_unresolved_item_status_keeps_the_task_open(ks, live_status):
    _seed(ks, task_status="completed", item_statuses=["done", live_status])
    _sync_task(ks, "completed")
    assert (await _task_node(ks))["work_state"] == "open"


@pytest.mark.asyncio
async def test_a_task_whose_items_are_all_resolved_is_done(ks):
    _seed(ks, task_status="completed", item_statuses=["done", "dropped"])
    _sync_task(ks, "completed")
    assert (await _task_node(ks))["work_state"] == "done"


@pytest.mark.asyncio
async def test_archived_items_do_not_keep_a_task_open(ks):
    _seed(ks, task_status="completed", item_statuses=["done"], archived_items=2)
    _sync_task(ks, "completed")
    assert (await _task_node(ks))["work_state"] == "done"


@pytest.mark.asyncio
async def test_an_archived_task_stays_archived_with_live_items(ks):
    _seed(ks, task_status="completed", item_statuses=["pending"])
    with get_sync_connection(ks.db_path) as conn:
        conn.execute("UPDATE agent_tasks SET archived_at = CURRENT_TIMESTAMP WHERE id = ?", (ROOT_ID,))
        conn.commit()
    _sync_task(ks, "archived")
    with get_sync_connection(ks.db_path) as conn:
        row = conn.execute(
            "SELECT ws.work_state FROM graph_entities e JOIN entity_work_state ws ON ws.entity_id = e.id WHERE e.source_record_id = ?",
            (ROOT_ID,),
        ).fetchone()
    assert row["work_state"] == "archived"


@pytest.mark.asyncio
async def test_resolving_the_last_live_item_finishes_the_task(ks):
    _seed(ks, task_status="completed", item_statuses=["pending"])
    with get_sync_connection(ks.db_path) as conn:
        sync_agent_task_in_tx(conn, root_task_id=ROOT_ID, title="Chain", status="completed")
        conn.commit()
    assert (await _task_node(ks))["work_state"] == "open"
    with get_sync_connection(ks.db_path) as conn:
        conn.execute("UPDATE agent_checklist_items SET status = 'done' WHERE id = 'item-0'")
        item = {"id": "item-0", "title": "Item 0", "status": "done", "detail": ""}
        sync_checklist_item_in_tx(conn, item=item, session_id="session-1")
        conn.commit()
    assert (await _task_node(ks))["work_state"] == "done"


@pytest.mark.asyncio
async def test_hide_finished_keeps_a_finished_task_that_has_live_items(ks):
    _seed(ks, task_status="completed", item_statuses=["pending"])
    _sync_task(ks, "completed")
    result = await GraphViewQueryEngine(ks.db_path).execute(
        GraphViewSpec(title="Tasks", entity_types=["agent_task"], include_edges=False, hide_finished=True)
    )
    assert [node["source_record_id"] for node in result["nodes"]] == [ROOT_ID]
