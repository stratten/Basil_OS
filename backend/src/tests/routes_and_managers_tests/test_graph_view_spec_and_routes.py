"""Tests for declarative GraphViewSpec query execution, coverage warnings, REST endpoints, and work_ledger route classification."""

from __future__ import annotations

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.app_control.route_classification import EXISTING_TOOL, classify_route
from api.services.entity_graph.service import EntityGraphService
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec


def test_graph_routes_are_classified_under_work_ledger():
    for method, path in (
        ("POST", "/api/v1/graph/entities/resolve"),
        ("POST", "/api/v1/graph/edges"),
        ("POST", "/api/v1/graph/edges/{edge_id}/review"),
        ("POST", "/api/v1/graph/views/query"),
    ):
        rule = classify_route(method, path)
        assert rule is not None
        assert rule.disposition == EXISTING_TOOL
        assert rule.tool == "work_ledger"


@pytest.mark.asyncio
async def test_graph_view_spec_groups_by_client_and_reports_coverage_warnings(tmp_path):
    db_path = str(tmp_path / "basil_view.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    service = EntityGraphService(ks)
    await service.define_entity_type(type_key="client", label="Client", plural_label="Clients", is_hub=True)

    acme = await service.resolve_record_entity(entity_type="client", display_name="Acme Corp")
    t1 = await service.resolve_record_entity(entity_type="agent_task", source_record_id="t-1", display_name="Ship Acme audit")
    t2 = await service.resolve_record_entity(entity_type="agent_task", source_record_id="t-2", display_name="Unassigned cleanup")
    await service.link_entities(from_entity_id=t1["id"], to_entity_id=acme["id"], edge_type="belongs_to", role="client")
    await service.set_entity_attribute(entity_id=t1["id"], attr_key="effort", value=5)

    engine = GraphViewQueryEngine(db_path)
    spec = GraphViewSpec(
        title="Active Work by Client",
        entity_types=["agent_task"],
        group_by="client",
        group_by_mode="entity_ref",
        size_metric="effort",
    )
    result = await engine.execute(spec)
    assert result["stats"]["node_count"] == 2
    labels = [g["label"] for g in result["groups"]]
    assert "Acme Corp" in labels
    assert "Unassigned (client)" in labels
    assert any("missing 'client'" in w for w in result["coverage_warnings"])
    assert any("do not have 'effort' set" in w for w in result["coverage_warnings"])


@pytest.mark.asyncio
async def test_graph_view_balanced_sort_search_and_pagination(tmp_path):
    db_path = str(tmp_path / "basil_balanced.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    service = EntityGraphService(ks)

    from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.repository import (
        upsert_work_state_locked,
    )
    from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
        get_sync_connection,
    )

    # Create many waiting_user checklist items plus meetings and open todos.
    waiting_ids = []
    for idx in range(10):
        ent = await service.resolve_record_entity(
            entity_type="checklist_item",
            source_record_id=f"chk-{idx}",
            display_name=f"Review decision {idx}",
        )
        waiting_ids.append(ent["id"])
    for idx in range(3):
        await service.resolve_record_entity(
            entity_type="meeting",
            source_record_id=f"mtg-{idx}",
            display_name=f"Weekly Sync {idx}",
        )
    todo_ent = await service.resolve_record_entity(
        entity_type="todo",
        source_record_id="todo-alpha",
        display_name="Ship alpha checklist fix",
    )
    with get_sync_connection(db_path) as conn:
        for wid in waiting_ids:
            upsert_work_state_locked(conn, entity_id=wid, work_state="waiting_user", waiting_on_user=True)
        upsert_work_state_locked(conn, entity_id=todo_ent["id"], work_state="open", waiting_on_user=False)
        conn.commit()

    engine = GraphViewQueryEngine(db_path)
    balanced = await engine.execute(
        GraphViewSpec(
            title="Meetings and Linked Work",
            entity_types=["meeting", "todo", "checklist_item"],
            group_by_mode="entity_type",
            sort_mode="balanced",
            limit=5,
        )
    )
    returned_types = {n["entity_type"] for n in balanced["nodes"]}
    assert returned_types == {"meeting", "todo", "checklist_item"}
    assert balanced["stats"]["total_matching_count"] == 14
    assert balanced["stats"]["has_more"] is True

    searched = await engine.execute(
        GraphViewSpec(
            title="Search alpha",
            entity_types=["meeting", "todo", "checklist_item"],
            search_query="alpha",
            limit=10,
        )
    )
    assert searched["stats"]["node_count"] == 1
    assert searched["nodes"][0]["display_name"] == "Ship alpha checklist fix"

