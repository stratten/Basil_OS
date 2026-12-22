"""A task paused on a pending approval waits on the user in the graph, so the Constellation does not show it as running."""

from __future__ import annotations

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import get_sync_connection
from api.services.entity_graph.sync import sync_agent_task_in_tx
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "awaiting_approval.db"))


def _seed_and_sync(ks: SQLiteKnowledgeService, task_id: str, status: str) -> None:
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, timestamp, title, original_prompt, transcribed_prompt, status) VALUES (?, ?, '2026-12-18T00:00:00Z', ?, ?, ?, ?)",
            (task_id, task_id, task_id, task_id, task_id, status),
        )
        sync_agent_task_in_tx(conn, root_task_id=task_id, title=task_id, status=status)
        conn.commit()


@pytest.mark.asyncio
async def test_a_task_holding_an_approval_waits_on_the_user_and_a_running_task_does_not(ks):
    _seed_and_sync(ks, "task-approval", "awaiting_user_input")
    _seed_and_sync(ks, "task-running", "processing")

    result = await GraphViewQueryEngine(ks.db_path).execute(
        GraphViewSpec(title="Tasks", entity_types=["agent_task"], include_edges=False)
    )
    by_source = {node["source_record_id"]: node for node in result["nodes"]}
    assert by_source["task-approval"]["work_state"] == "waiting_user"
    assert by_source["task-approval"]["waiting_on_user"] is True
    assert by_source["task-running"]["work_state"] == "in_progress"
    assert by_source["task-running"]["waiting_on_user"] is False


@pytest.mark.asyncio
async def test_the_waiting_only_filter_includes_the_task_holding_an_approval(ks):
    _seed_and_sync(ks, "task-approval", "awaiting_user_input")
    _seed_and_sync(ks, "task-running", "processing")

    result = await GraphViewQueryEngine(ks.db_path).execute(
        GraphViewSpec(title="Waiting", entity_types=["agent_task"], waiting_on_user_only=True, include_edges=False)
    )
    assert {node["source_record_id"] for node in result["nodes"]} == {"task-approval"}
