"""Graph views can be ordered by one field, report which fields apply, and keep finished items that belong to open tasks."""

from __future__ import annotations

import sqlite3
from typing import Any, Optional

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "view_sort.db"))


async def _ensure_task(ks: SQLiteKnowledgeService, root_id: str, status: str) -> None:
    conn = sqlite3.connect(ks.db_path)
    try:
        exists = conn.execute("SELECT 1 FROM agent_tasks WHERE id = ?", (root_id,)).fetchone() is not None
    finally:
        conn.close()
    if not exists:
        await ks.store_agent_task(agent_task_id=root_id, original_prompt="Task", transcribed_prompt="Task", status=status)


async def _add(ks: SQLiteKnowledgeService, title: str, *, root_id: str = "root-sort", task_status: str = "processing") -> str:
    await _ensure_task(ks, root_id, task_status)
    context = {"agent_task_id": root_id, "root_task_id": root_id}
    await AgentChecklistService(ks).model_add(context, title=title, status="in_progress")
    conn = sqlite3.connect(ks.db_path)
    try:
        item_id = conn.execute("SELECT id FROM agent_checklist_items WHERE title = ?", (title,)).fetchone()[0]
    finally:
        conn.close()
    entity = await ks.entity_graph_repository.find_by_source("agent_checklist_items", item_id)
    assert entity is not None
    return entity["id"]


def _sql(ks: SQLiteKnowledgeService, statement: str, *values: Any) -> None:
    conn = sqlite3.connect(ks.db_path)
    try:
        cursor = conn.execute(statement, values)
        assert cursor.rowcount >= 1
        conn.commit()
    finally:
        conn.close()


def _set_times(ks: SQLiteKnowledgeService, title: str, *, created: str, updated: str) -> None:
    _sql(ks, "UPDATE agent_checklist_items SET created_at = ?, updated_at = ? WHERE title = ?", created, updated, title)


def _set_priority(ks: SQLiteKnowledgeService, entity_id: str, priority: Optional[float]) -> None:
    _sql(ks, "UPDATE entity_work_state SET priority_num = ? WHERE entity_id = ?", priority, entity_id)


async def _run(ks: SQLiteKnowledgeService, **spec_fields: Any) -> dict:
    fields: dict = {"entity_types": ["checklist_item"], "include_edges": False, **spec_fields}
    return await GraphViewQueryEngine(ks.db_path).execute(GraphViewSpec(title="Sort", **fields))


def _titles(result: dict) -> list:
    return [node["display_name"] for node in result["nodes"]]


@pytest.mark.asyncio
async def test_sort_by_created_orders_by_the_checklist_items_own_creation_time(ks):
    await _add(ks, "Alpha")
    await _add(ks, "Bravo")
    await _add(ks, "Charlie")
    _set_times(ks, "Alpha", created="2026-01-02 00:00:00", updated="2026-03-01 00:00:00")
    _set_times(ks, "Bravo", created="2026-01-03 00:00:00", updated="2026-02-01 00:00:00")
    _set_times(ks, "Charlie", created="2026-01-01 00:00:00", updated="2026-01-15 00:00:00")
    assert _titles(await _run(ks, sort_by="created", sort_dir="desc")) == ["Bravo", "Alpha", "Charlie"]
    assert _titles(await _run(ks, sort_by="created", sort_dir="asc")) == ["Charlie", "Alpha", "Bravo"]


@pytest.mark.asyncio
async def test_sort_by_activity_uses_the_source_record_update_time(ks):
    await _add(ks, "Alpha")
    await _add(ks, "Bravo")
    _set_times(ks, "Alpha", created="2026-01-01 00:00:00", updated="2026-03-01 00:00:00")
    _set_times(ks, "Bravo", created="2026-01-02 00:00:00", updated="2026-02-01 00:00:00")
    assert _titles(await _run(ks, sort_by="activity")) == ["Alpha", "Bravo"]
    assert _titles(await _run(ks, sort_by="activity", sort_dir="asc")) == ["Bravo", "Alpha"]


@pytest.mark.asyncio
async def test_sort_by_name_is_case_insensitive(ks):
    await _add(ks, "bravo")
    await _add(ks, "Alpha")
    assert _titles(await _run(ks, sort_by="name", sort_dir="asc")) == ["Alpha", "bravo"]


@pytest.mark.asyncio
async def test_items_with_no_value_come_last_in_both_directions(ks):
    high = await _add(ks, "High")
    low = await _add(ks, "Low")
    await _add(ks, "None")
    _set_priority(ks, high, 5)
    _set_priority(ks, low, 1)
    assert _titles(await _run(ks, sort_by="priority", sort_dir="desc")) == ["High", "Low", "None"]
    assert _titles(await _run(ks, sort_by="priority", sort_dir="asc")) == ["Low", "High", "None"]


@pytest.mark.asyncio
async def test_sort_by_an_attribute_key(ks):
    first = await _add(ks, "First")
    second = await _add(ks, "Second")
    await _add(ks, "Third")
    _sql(ks, "INSERT INTO attribute_definitions (id, entity_type, key, label, value_type) VALUES ('def-1', 'checklist_item', 'deal_size', 'Deal size', 'number')")
    _sql(ks, "INSERT INTO entity_attributes (id, entity_id, attr_key, value_type, num_value) VALUES ('a1', ?, 'deal_size', 'number', 10)", first)
    _sql(ks, "INSERT INTO entity_attributes (id, entity_id, attr_key, value_type, num_value) VALUES ('a2', ?, 'deal_size', 'number', 90)", second)
    assert _titles(await _run(ks, sort_by="attr:deal_size", sort_dir="desc")) == ["Second", "First", "Third"]


@pytest.mark.asyncio
async def test_an_unknown_or_malformed_sort_key_is_ignored_with_a_warning(ks):
    await _add(ks, "Alpha")
    for bad in ("nonsense", "attr:", "attr:bad key; DROP TABLE graph_entities"):
        result = await _run(ks, sort_by=bad)
        assert _titles(result) == ["Alpha"]
        assert any("was ignored" in warning for warning in result["coverage_warnings"])
    conn = sqlite3.connect(ks.db_path)
    try:
        assert conn.execute("SELECT COUNT(*) FROM graph_entities").fetchone()[0] >= 1
    finally:
        conn.close()


@pytest.mark.asyncio
async def test_sortable_fields_include_only_fields_that_have_a_value_in_view(ks):
    only = await _add(ks, "Only")
    await _add(ks, "Other")
    result = await _run(ks)
    keys = [field["key"] for field in result["sortable_fields"]]
    assert keys == ["activity", "created", "name"]
    _set_priority(ks, only, 3)
    _sql(ks, "INSERT INTO attribute_definitions (id, entity_type, key, label, value_type) VALUES ('def-2', 'checklist_item', 'deal_size', 'Deal size', 'number')")
    _sql(ks, "INSERT INTO entity_attributes (id, entity_id, attr_key, value_type, num_value) VALUES ('a3', ?, 'deal_size', 'number', 4)", only)
    result = await _run(ks)
    fields = {field["key"]: field for field in result["sortable_fields"]}
    assert set(fields) == {"activity", "created", "name", "priority", "attr:deal_size"}
    assert fields["priority"]["count"] == 1
    assert fields["attr:deal_size"]["label"] == "Deal size"
    assert (await _run(ks, entity_types=["todo"]))["sortable_fields"] == []


@pytest.mark.asyncio
async def test_sortable_fields_follow_the_filters(ks):
    rated = await _add(ks, "Rated")
    await _add(ks, "Plain")
    _set_priority(ks, rated, 4)
    narrowed = await _run(ks, work_states=["done"])
    assert narrowed["sortable_fields"] == []
    still = await _run(ks, min_priority=1)
    assert "priority" in [field["key"] for field in still["sortable_fields"]]


@pytest.mark.asyncio
async def test_default_order_is_unchanged_without_sort_by(ks):
    await _add(ks, "Alpha")
    result = await _run(ks)
    assert result["spec"]["sort_by"] is None
    assert result["spec"]["sort_dir"] == "desc"


@pytest.mark.asyncio
async def test_keep_finished_on_open_tasks_keeps_finished_items_of_open_tasks_only(ks):
    open_done = await _add(ks, "Done on open task", root_id="root-open", task_status="processing")
    closed_done = await _add(ks, "Done on closed task", root_id="root-closed", task_status="completed")
    open_live = await _add(ks, "Live on open task", root_id="root-open", task_status="processing")
    _sql(ks, "UPDATE entity_work_state SET work_state = 'done' WHERE entity_id IN (?, ?)", open_done, closed_done)

    hidden = await _run(ks, hide_finished=True)
    assert set(_titles(hidden)) == {"Live on open task"}

    kept = await _run(ks, hide_finished=True, keep_finished_on_open_tasks=True)
    assert set(_titles(kept)) == {"Done on open task", "Live on open task"}

    unaffected = await _run(ks, keep_finished_on_open_tasks=True)
    assert set(_titles(unaffected)) == {"Done on open task", "Done on closed task", "Live on open task"}
    assert open_live and closed_done


@pytest.mark.asyncio
async def test_keep_finished_on_open_tasks_does_not_keep_an_archived_open_task(ks):
    item = await _add(ks, "Done under archived task", root_id="root-archived", task_status="processing")
    _sql(ks, "UPDATE entity_work_state SET work_state = 'done' WHERE entity_id = ?", item)
    _sql(ks, "UPDATE agent_tasks SET archived_at = '2026-01-01 00:00:00' WHERE id = 'root-archived'")
    kept = await _run(ks, hide_finished=True, keep_finished_on_open_tasks=True, include_archived_tasks=True)
    assert _titles(kept) == []


@pytest.mark.asyncio
async def test_every_node_reports_its_last_activity_as_a_utc_timestamp(ks):
    await _add(ks, "Alpha")
    await _add(ks, "Bravo")
    _set_times(ks, "Alpha", created="2026-01-01 00:00:00", updated="2026-03-01 08:30:00")
    _set_times(ks, "Bravo", created="2026-01-02 00:00:00", updated="2026-02-01 00:00:00")
    stamps = {node["display_name"]: node["last_activity_at"] for node in (await _run(ks))["nodes"]}
    assert stamps == {"Alpha": "2026-03-01T08:30:00Z", "Bravo": "2026-02-01T00:00:00Z"}
