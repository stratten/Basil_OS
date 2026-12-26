"""Tests for editing, deleting, and clearing attribute definitions and the values set under them."""

from __future__ import annotations

import sqlite3

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
    EntityGraphError,
    EntityGraphPermissionError,
)


def _service(tmp_path) -> SQLiteKnowledgeService:
    ks = SQLiteKnowledgeService(db_path=str(tmp_path / "basil_graph.db"))
    ks._schema_manager.initialize_db()
    return ks


def _insert_legacy_builtin(db_path: str, key: str) -> str:
    """Older databases hold built-in rows that Basil no longer seeds, such as matter."""
    definition_id = f"legacy-{key}"
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT INTO attribute_definitions (id, entity_type, key, label, value_type, target_entity_type, description, is_builtin) VALUES (?, NULL, ?, ?, 'entity_ref', 'matter', '', 1)",
            (definition_id, key, key.title()),
        )
    return definition_id


@pytest.mark.asyncio
async def test_new_flags_default_on_and_are_returned(tmp_path):
    ks = _service(tmp_path)
    defn = await ks.entity_graph_repository.define_attribute(key="waiting_on", label="Waiting on", value_type="text")
    assert defn["ui_editable"] is True
    assert defn["ui_filterable"] is True
    listed = {d["key"]: d for d in await ks.entity_graph_repository.list_attribute_definitions()}
    assert listed["priority"]["ui_editable"] is True
    assert listed["waiting_on"]["ui_filterable"] is True


@pytest.mark.asyncio
async def test_seeded_builtin_is_protected_but_legacy_builtin_is_deletable(tmp_path):
    ks = _service(tmp_path)
    repo = ks.entity_graph_repository
    legacy_id = _insert_legacy_builtin(ks.db_path, "matter")
    listed = {d["key"]: d for d in await repo.list_attribute_definitions()}
    assert listed["matter"]["is_builtin"] is True
    with pytest.raises(EntityGraphPermissionError):
        await repo.delete_attribute_definition(listed["priority"]["id"])
    assert await repo.delete_attribute_definition(legacy_id) is True
    assert "matter" not in {d["key"] for d in await repo.list_attribute_definitions()}


@pytest.mark.asyncio
async def test_update_definition_changes_only_what_is_sent(tmp_path):
    ks = _service(tmp_path)
    repo = ks.entity_graph_repository
    defn = await repo.define_attribute(key="stage", label="Stage", value_type="enum", enum_values=["a", "b"], description="Old")
    updated = await repo.update_attribute_definition(defn["id"], label="  Deal stage ", ui_editable=False)
    assert updated["label"] == "Deal stage"
    assert updated["ui_editable"] is False
    assert updated["ui_filterable"] is True
    assert updated["enum_values"] == ["a", "b"]
    assert updated["description"] == "Old"
    assert updated["key"] == "stage" and updated["value_type"] == "enum"

    updated = await repo.update_attribute_definition(defn["id"], enum_values=["x", " y ", "x", ""], description="New")
    assert updated["enum_values"] == ["x", "y"]
    assert updated["description"] == "New"


@pytest.mark.asyncio
async def test_update_definition_rejects_bad_input_and_missing_rows(tmp_path):
    ks = _service(tmp_path)
    repo = ks.entity_graph_repository
    text_defn = await repo.define_attribute(key="note_k", label="Note", value_type="text")
    enum_defn = await repo.define_attribute(key="stage", label="Stage", value_type="enum", enum_values=["a"])
    with pytest.raises(EntityGraphError):
        await repo.update_attribute_definition(text_defn["id"], label="   ")
    with pytest.raises(EntityGraphError):
        await repo.update_attribute_definition(text_defn["id"], enum_values=["a"])
    with pytest.raises(EntityGraphError):
        await repo.update_attribute_definition(enum_defn["id"], enum_values=[" ", ""])
    assert await repo.update_attribute_definition("missing", label="X") is None


@pytest.mark.asyncio
async def test_usage_count_counts_distinct_entities(tmp_path):
    ks = _service(tmp_path)
    repo = ks.entity_graph_repository
    defn = await repo.define_attribute(key="waiting_on", label="Waiting on", value_type="text")
    for name in ("One", "Two"):
        task = await repo.upsert_entity(entity_type="agent_task", display_name=name, source_table="agent_tasks", source_record_id=name)
        await repo.set_attribute(entity_id=task["id"], attr_key="waiting_on", value="legal", origin="user", actor="user")
    assert await repo.count_attribute_definition_usage(defn["id"]) == {"entity_count": 2}
    assert await repo.count_attribute_definition_usage("missing") is None


@pytest.mark.asyncio
async def test_delete_scalar_attribute_clears_value_records_event_and_repeats_safely(tmp_path):
    ks = _service(tmp_path)
    repo = ks.entity_graph_repository
    await repo.define_attribute(key="waiting_on", label="Waiting on", value_type="text")
    task = await repo.upsert_entity(entity_type="agent_task", display_name="T", source_table="agent_tasks", source_record_id="t1")
    await repo.set_attribute(entity_id=task["id"], attr_key="waiting_on", value="legal", origin="user", actor="user")
    result = await repo.delete_entity_attribute(entity_id=task["id"], attr_key="waiting_on")
    assert result == {"values_removed": 1, "links_removed": 0}
    with sqlite3.connect(ks.db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM entity_attributes WHERE entity_id = ? AND attr_key = 'waiting_on'", (task["id"],)).fetchone()[0] == 1 - 1
        assert conn.execute("SELECT COUNT(*) FROM graph_events WHERE event_kind = 'attribute_removed'").fetchone()[0] == 1
    assert await repo.delete_entity_attribute(entity_id=task["id"], attr_key="waiting_on") == {"values_removed": 0, "links_removed": 0}


@pytest.mark.asyncio
async def test_delete_entity_ref_attribute_undoes_the_link(tmp_path):
    ks = _service(tmp_path)
    repo = ks.entity_graph_repository
    await repo.define_entity_type(type_key="account", label="Account", plural_label="Accounts", is_hub=True)
    await repo.define_attribute(key="account", label="Account", value_type="entity_ref", target_entity_type="account")
    account = await repo.upsert_entity(entity_type="account", display_name="Acme", canonical_key="account:acme", origin="user", actor="user")
    task = await repo.upsert_entity(entity_type="agent_task", display_name="T", source_table="agent_tasks", source_record_id="t1")
    ref = await repo.set_attribute(entity_id=task["id"], attr_key="account", value=account["id"], origin="user", actor="user")
    result = await repo.delete_entity_attribute(entity_id=task["id"], attr_key="account")
    assert result == {"values_removed": 0, "links_removed": 1}
    with sqlite3.connect(ks.db_path) as conn:
        state = conn.execute("SELECT state FROM graph_edges WHERE id = ?", (ref["edge"]["id"],)).fetchone()[0]
    assert state == "undone"


@pytest.mark.asyncio
async def test_delete_mirrored_attribute_clears_work_state_number(tmp_path):
    ks = _service(tmp_path)
    repo = ks.entity_graph_repository
    task = await repo.upsert_entity(entity_type="agent_task", display_name="T", source_table="agent_tasks", source_record_id="t1")
    await repo.set_attribute(entity_id=task["id"], attr_key="effort", value=3, origin="user", actor="user")
    await repo.delete_entity_attribute(entity_id=task["id"], attr_key="effort")
    with sqlite3.connect(ks.db_path) as conn:
        row = conn.execute("SELECT effort_num FROM entity_work_state WHERE entity_id = ?", (task["id"],)).fetchone()
    assert row is None or row[0] is None


@pytest.mark.asyncio
async def test_delete_attribute_on_missing_entity_errors(tmp_path):
    ks = _service(tmp_path)
    with pytest.raises(EntityGraphError):
        await ks.entity_graph_repository.delete_entity_attribute(entity_id="missing", attr_key="priority")


@pytest.mark.asyncio
async def test_entity_details_list_active_reference_links_only(tmp_path):
    from api.services.entity_graph.entity_details import get_entity_details

    ks = _service(tmp_path)
    repo = ks.entity_graph_repository
    await repo.define_entity_type(type_key="account", label="Account", plural_label="Accounts", is_hub=True)
    await repo.define_attribute(key="account", label="Account", value_type="entity_ref", target_entity_type="account")
    acme = await repo.upsert_entity(entity_type="account", display_name="Acme", canonical_key="account:acme", origin="user", actor="user")
    task = await repo.upsert_entity(entity_type="agent_task", display_name="T", source_table="agent_tasks", source_record_id="t1")
    await repo.set_attribute(entity_id=task["id"], attr_key="account", value=acme["id"], origin="user", actor="user")

    details = await get_entity_details(ks.db_path, task["id"])
    assert details["reference_links"] == [{"key": "account", "entity_id": acme["id"], "display_name": "Acme", "entity_type": "account"}]

    await repo.delete_entity_attribute(entity_id=task["id"], attr_key="account")
    details = await get_entity_details(ks.db_path, task["id"])
    assert details["reference_links"] == []
