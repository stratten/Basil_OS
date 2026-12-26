"""The entity details call resolves created time, last activity, and similar fields from the base record, only where a value is present."""

from __future__ import annotations

import sqlite3
from typing import Any

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.entity_graph.entity_details import get_entity_details
from api.services.entity_graph.service import EntityGraphService


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "entity_details.db"))


def _sql(ks: SQLiteKnowledgeService, statement: str, *values: Any) -> None:
    conn = sqlite3.connect(ks.db_path)
    try:
        cursor = conn.execute(statement, values)
        assert cursor.rowcount >= 1
        conn.commit()
    finally:
        conn.close()


async def _checklist_entity(ks: SQLiteKnowledgeService, title: str) -> str:
    await ks.store_agent_task(agent_task_id="root-details", original_prompt="Prepare the quarterly review", transcribed_prompt="Prepare the quarterly review", status="processing")
    await AgentChecklistService(ks).model_add({"agent_task_id": "root-details", "root_task_id": "root-details"}, title=title, status="in_progress")
    conn = sqlite3.connect(ks.db_path)
    try:
        item_id = conn.execute("SELECT id FROM agent_checklist_items WHERE title = ?", (title,)).fetchone()[0]
    finally:
        conn.close()
    entity = await ks.entity_graph_repository.find_by_source("agent_checklist_items", item_id)
    assert entity is not None
    return entity["id"]


def _by_label(details: dict) -> dict:
    return {item["label"]: item for item in details["fields"]}


@pytest.mark.asyncio
async def test_a_checklist_item_reports_its_own_times_and_its_owning_task(ks):
    entity_id = await _checklist_entity(ks, "Send the agenda")
    _sql(ks, "UPDATE agent_checklist_items SET created_at = '2026-02-03 04:05:06', updated_at = '2026-02-04 05:06:07' WHERE title = 'Send the agenda'")
    details = await get_entity_details(ks.db_path, entity_id)
    fields = _by_label(details)
    assert fields["Created"]["value"] == "2026-02-03T04:05:06Z"
    assert fields["Created"]["kind"] == "datetime"
    assert fields["Last updated"]["value"] == "2026-02-04T05:06:07Z"
    assert "Added to the graph" not in fields
    assert details["entity_type"] == "checklist_item"
    owner = details["owner_task"]
    assert owner["id"] == "root-details"
    assert owner["title"]
    assert owner["is_open"] is True
    assert owner["entity_id"]


@pytest.mark.asyncio
async def test_fields_with_no_value_are_left_out(ks):
    entity_id = await _checklist_entity(ks, "Bare item")
    details = await get_entity_details(ks.db_path, entity_id)
    labels = set(_by_label(details))
    assert "Waiting on" not in labels
    assert "Recheck at" not in labels
    assert "Archived" not in labels
    assert "Priority" not in labels


@pytest.mark.asyncio
async def test_work_state_numbers_and_active_attributes_are_listed_with_labels(ks):
    entity_id = await _checklist_entity(ks, "Rated item")
    _sql(ks, "UPDATE entity_work_state SET priority_num = 4 WHERE entity_id = ?", entity_id)
    _sql(ks, "INSERT INTO attribute_definitions (id, entity_type, key, label, value_type) VALUES ('d1', 'checklist_item', 'deal_size', 'Deal size', 'number')")
    _sql(ks, "INSERT INTO entity_attributes (id, entity_id, attr_key, value_type, num_value) VALUES ('a1', ?, 'deal_size', 'number', 12000)", entity_id)
    _sql(ks, "INSERT INTO entity_attributes (id, entity_id, attr_key, value_type, num_value, state) VALUES ('a2', ?, 'priority', 'number', 9, 'active')", entity_id)
    _sql(ks, "INSERT INTO entity_attributes (id, entity_id, attr_key, value_type, text_value, state) VALUES ('a3', ?, 'region', 'text', 'EMEA', 'dismissed')", entity_id)
    details = await get_entity_details(ks.db_path, entity_id)
    assert _by_label(details)["Priority"]["value"] == 4
    attributes = {item["key"]: item for item in details["attributes"]}
    assert attributes["deal_size"]["label"] == "Deal size"
    assert attributes["deal_size"]["value"] == 12000
    assert "priority" not in attributes
    assert "region" not in attributes


@pytest.mark.asyncio
async def test_a_graph_only_entity_has_its_graph_times_and_attributes_and_no_source_fields(ks):
    service = EntityGraphService(ks)
    await service.define_entity_type(type_key="client", label="Client", plural_label="Clients", is_hub=True)
    client = await service.resolve_record_entity(entity_type="client", display_name="Acme Corp")
    await service.set_entity_attribute(entity_id=client["id"], attr_key="effort", value=3)
    details = await get_entity_details(ks.db_path, client["id"])
    fields = _by_label(details)
    assert "Added to the graph" in fields
    assert details["owner_task"] is None
    assert details["display_name"] == "Acme Corp"


@pytest.mark.asyncio
async def test_a_source_table_that_is_missing_or_unsafe_yields_no_source_fields(ks):
    service = EntityGraphService(ks)
    meeting = await service.resolve_record_entity(entity_type="meeting", source_record_id="m-1", display_name="Weekly sync")
    _sql(ks, "UPDATE graph_entities SET source_table = 'no_such_table' WHERE id = ?", meeting["id"])
    assert (await get_entity_details(ks.db_path, meeting["id"]))["fields"][0]["label"] == "Added to the graph"
    _sql(ks, "UPDATE graph_entities SET source_table = 'agent_tasks; DROP TABLE graph_entities' WHERE id = ?", meeting["id"])
    details = await get_entity_details(ks.db_path, meeting["id"])
    assert details is not None
    assert details["fields"][0]["label"] == "Added to the graph"


@pytest.mark.asyncio
async def test_an_unknown_entity_returns_none(ks):
    assert await get_entity_details(ks.db_path, "does-not-exist") is None


@pytest.mark.asyncio
async def test_long_text_is_clipped(ks):
    entity_id = await _checklist_entity(ks, "Clip me")
    _sql(ks, "UPDATE agent_checklist_items SET waiting_on = ? WHERE title = 'Clip me'", "word " * 400)
    details = await get_entity_details(ks.db_path, entity_id)
    value = _by_label(details)["Waiting on"]["value"]
    assert len(value) <= 600
    assert value.endswith("…")
