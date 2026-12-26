"""A link the owner removed stays removed, a record-backed link cannot be removed, and the classification matches what the sync writes."""

from __future__ import annotations

from pathlib import Path

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import EntityGraphError
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.repository import (
    upsert_edge_locked,
    upsert_entity_locked,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.services.entity_graph.edge_classification import is_record_backed_edge
from api.services.entity_graph.service import EntityGraphService
from api.services.entity_graph.sync import sync_checklist_item_in_tx


@pytest.fixture
def ks(tmp_path: Path) -> SQLiteKnowledgeService:
    return SQLiteKnowledgeService(db_path=str(tmp_path / "basil_edges.db"))


def _two_topics(ks: SQLiteKnowledgeService) -> tuple[str, str]:
    with get_sync_connection(ks.db_path) as conn:
        first = upsert_entity_locked(conn, entity_type="topic", display_name="Pricing", canonical_key="topic:pricing")
        second = upsert_entity_locked(conn, entity_type="topic", display_name="Budget", canonical_key="topic:budget")
        conn.commit()
    return first["id"], second["id"]


def _link(ks: SQLiteKnowledgeService, from_id: str, to_id: str, *, actor: str, state: str = "active") -> dict:
    with get_sync_connection(ks.db_path) as conn:
        edge = upsert_edge_locked(
            conn,
            from_entity_id=from_id,
            to_entity_id=to_id,
            edge_type="relates_to",
            origin="system" if actor == "system" else "user",
            actor=actor,
            state=state,
        )
        conn.commit()
    return edge


@pytest.mark.asyncio
async def test_system_resync_does_not_revive_a_link_the_user_dismissed(ks):
    first, second = _two_topics(ks)
    edge = _link(ks, first, second, actor="system", state="suggested")
    await ks.entity_graph_repository.update_edge_state(edge_id=edge["id"], state="dismissed", actor="user")
    again = _link(ks, first, second, actor="system", state="active")
    assert again["state"] == "dismissed"
    assert again["last_actor"] == "user"


@pytest.mark.asyncio
async def test_the_user_can_link_again_after_removing_a_link(ks):
    first, second = _two_topics(ks)
    edge = _link(ks, first, second, actor="system")
    await ks.entity_graph_repository.update_edge_state(edge_id=edge["id"], state="dismissed", actor="user")
    relinked = _link(ks, first, second, actor="user")
    assert relinked["state"] == "active"


@pytest.mark.asyncio
async def test_a_link_an_agent_removed_is_not_protected_from_the_system(ks):
    first, second = _two_topics(ks)
    edge = _link(ks, first, second, actor="system")
    await ks.entity_graph_repository.update_edge_state(edge_id=edge["id"], state="undone", actor="agent")
    assert _link(ks, first, second, actor="system")["state"] == "active"


def test_classification_matches_every_edge_the_checklist_sync_writes(ks):
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, timestamp, title, original_prompt, transcribed_prompt, status) VALUES ('task-e', 'task-e', '2026-12-15T00:00:00Z', 'Edges', 'Edges', 'Edges', 'in_progress')"
        )
        conn.execute("INSERT INTO agent_work_sessions (id, agent_task_id, root_task_id, goal, collection_type) VALUES ('sess-e', 'task-e', 'task-e', 'Edges', 'general')")
        conn.execute("INSERT INTO agent_checklists (session_id) VALUES ('sess-e')")
        conn.execute("INSERT INTO agent_checklist_items (id, session_id, origin, title, status, revision) VALUES ('item-e', 'sess-e', 'agent', 'Review', 'pending', 1)")
        sync_checklist_item_in_tx(
            conn,
            item={
                "id": "item-e",
                "title": "Review",
                "status": "pending",
                "refs": [{"source_system": "gmail", "ref_kind": "thread", "external_id": "thread-1", "label": "Thread"}],
            },
            session_id="sess-e",
        )
        rows = conn.execute(
            """
            SELECT e.edge_type, e.role, e.origin, f.entity_type AS from_type, t.entity_type AS to_type
            FROM graph_edges e
            JOIN graph_entities f ON f.id = e.from_entity_id
            JOIN graph_entities t ON t.id = e.to_entity_id
            """
        ).fetchall()
    assert {(row["edge_type"], row["to_type"]) for row in rows} == {("belongs_to", "agent_task"), ("touches", "external_record")}
    for row in rows:
        assert is_record_backed_edge(
            edge_type=row["edge_type"], role=row["role"], origin=row["origin"], from_entity_type=row["from_type"], to_entity_type=row["to_type"]
        )


def test_a_sweep_style_link_is_not_record_backed():
    assert not is_record_backed_edge(edge_type="belongs_to", role="", origin="system", from_entity_type="checklist_item", to_entity_type="agent_task")
    assert not is_record_backed_edge(edge_type="relates_to", role="", origin="agent_auto", from_entity_type="topic", to_entity_type="topic")
    assert not is_record_backed_edge(edge_type="belongs_to", role="session", origin="user", from_entity_type="checklist_item", to_entity_type="agent_task")


@pytest.mark.asyncio
async def test_review_refuses_a_record_backed_link_and_accepts_a_graph_only_one(ks):
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, timestamp, title, original_prompt, transcribed_prompt, status) VALUES ('task-r', 'task-r', '2026-12-15T00:00:00Z', 'Review', 'Review', 'Review', 'in_progress')"
        )
        conn.execute("INSERT INTO agent_work_sessions (id, agent_task_id, root_task_id, goal, collection_type) VALUES ('sess-r', 'task-r', 'task-r', 'Review', 'general')")
        conn.execute("INSERT INTO agent_checklists (session_id) VALUES ('sess-r')")
        conn.execute("INSERT INTO agent_checklist_items (id, session_id, origin, title, status, revision) VALUES ('item-r', 'sess-r', 'agent', 'Review', 'pending', 1)")
        sync_checklist_item_in_tx(conn, item={"id": "item-r", "title": "Review", "status": "pending"}, session_id="sess-r")
        backed_edge_id = conn.execute("SELECT id FROM graph_edges WHERE edge_type = 'belongs_to'").fetchone()["id"]
        conn.commit()
    service = EntityGraphService(ks)
    with pytest.raises(EntityGraphError):
        await service.undo_or_review_edge(edge_id=backed_edge_id, action="dismiss")
    first, second = _two_topics(ks)
    graph_only = _link(ks, first, second, actor="system")
    reviewed = await service.undo_or_review_edge(edge_id=graph_only["id"], action="dismiss")
    assert reviewed["state"] == "dismissed"
