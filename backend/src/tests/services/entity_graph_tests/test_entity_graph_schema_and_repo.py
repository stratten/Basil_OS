"""Tests for Global Entity Graph schema idempotency, primary record shadow nodes, user-lock protection, agent_auto Undo, and entity_ref edge delegation."""

from __future__ import annotations

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
    EntityGraphError,
    EntityGraphPermissionError,
)


@pytest.mark.asyncio
async def test_migration_is_idempotent_and_seeds_builtins(tmp_path):
    db_path = str(tmp_path / "basil_graph.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    ks._schema_manager.initialize_db()
    defs = await ks.entity_graph_repository.list_attribute_definitions()
    keys = {d["key"] for d in defs}
    assert {"severity", "priority", "effort", "due_at"}.issubset(keys)
    # Fresh installs must not hardcode vertical-specific types like 'client'.
    types = await ks.entity_graph_repository.list_entity_type_definitions()
    type_keys = {t["type_key"] for t in types}
    assert {"agent_task", "checklist_item", "todo", "meeting", "conversation", "external_record", "topic", "concept"}.issubset(type_keys)
    assert "client" not in type_keys


@pytest.mark.asyncio
async def test_all_primary_records_and_user_lock_protection(tmp_path):
    db_path = str(tmp_path / "basil_graph.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    repo = ks.entity_graph_repository

    # Register custom 'account' type and an entity_ref attribute pointing to it.
    await repo.define_entity_type(type_key="account", label="Account", plural_label="Accounts", is_hub=True)
    await repo.define_attribute(
        key="account",
        label="Account",
        value_type="entity_ref",
        target_entity_type="account",
    )

    meeting = await repo.upsert_entity(
        entity_type="meeting",
        display_name="Acme Q4 Planning",
        source_table="meetings",
        source_record_id="mtg-001",
    )
    account = await repo.upsert_entity(
        entity_type="account",
        display_name="Acme Corp",
        canonical_key="account:acme corp",
        origin="user",
        actor="user",
    )
    # User-authored edge cannot be overwritten by an agent.
    user_edge = await repo.upsert_edge(
        from_entity_id=meeting["id"],
        to_entity_id=account["id"],
        edge_type="belongs_to",
        role="account",
        origin="user",
        actor="user",
    )
    assert user_edge["last_actor"] == "user"
    with pytest.raises(EntityGraphPermissionError):
        await repo.upsert_edge(
            from_entity_id=meeting["id"],
            to_entity_id=account["id"],
            edge_type="belongs_to",
            role="account",
            origin="agent_auto",
            actor="agent",
        )

    # entity_ref attribute delegates cleanly into a real belongs_to edge.
    task = await repo.upsert_entity(
        entity_type="agent_task",
        display_name="Draft Acme Proposal",
        source_table="agent_tasks",
        source_record_id="task-001",
    )
    ref_result = await repo.set_attribute(
        entity_id=task["id"],
        attr_key="account",
        value=account["id"],
        origin="agent_auto",
        actor="agent",
        reason="Matched Acme Corp from meeting notes",
    )
    assert ref_result["kind"] == "entity_ref_edge"
    assert ref_result["edge"]["edge_type"] == "belongs_to"
    assert ref_result["edge"]["to_entity_id"] == account["id"]

    # One-click Undo transitions agent_auto edge to undone and records user as last_actor.
    undone = await repo.update_edge_state(edge_id=ref_result["edge"]["id"], state="undone", actor="user")
    assert undone is not None
    assert undone["state"] == "undone"
    assert undone["last_actor"] == "user"

    # Reject self-referential edges and invalid attribute keys.
    with pytest.raises(EntityGraphError):
        await repo.upsert_edge(from_entity_id=task["id"], to_entity_id=task["id"], edge_type="relates_to")
    with pytest.raises(EntityGraphError):
        await repo.set_attribute(entity_id=task["id"], attr_key="123-bad!!", value="x")
