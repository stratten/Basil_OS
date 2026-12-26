"""The details payload says what sits behind an entity and which fields the owner may edit, with full values."""

from __future__ import annotations

from pathlib import Path

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.repository import (
    upsert_entity_locked,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.services.entity_graph.entity_details import get_entity_details
from api.services.entity_graph.sync import sync_checklist_item_in_tx, sync_todo_item_in_tx

LONG_DETAIL = "Detail sentence. " * 100


@pytest.fixture
def ks(tmp_path: Path) -> SQLiteKnowledgeService:
    return SQLiteKnowledgeService(db_path=str(tmp_path / "basil_details_record.db"))


def _entity_id(conn, source_table: str, record_id: str) -> str:
    return conn.execute(
        "SELECT id FROM graph_entities WHERE source_table = ? AND source_record_id = ?", (source_table, record_id)
    ).fetchone()["id"]


@pytest.mark.asyncio
async def test_a_checklist_item_reports_its_revision_root_task_and_full_editable_values(ks):
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, timestamp, title, original_prompt, transcribed_prompt, status) VALUES ('task-d', 'task-d', '2026-12-15T00:00:00Z', 'Details', 'Details', 'Details', 'in_progress')"
        )
        conn.execute("INSERT INTO agent_work_sessions (id, agent_task_id, root_task_id, goal, collection_type) VALUES ('sess-d', 'task-d', 'task-d', 'Details', 'general')")
        conn.execute("INSERT INTO agent_checklists (session_id) VALUES ('sess-d')")
        conn.execute(
            "INSERT INTO agent_checklist_items (id, session_id, origin, title, detail, status, revision) VALUES ('item-d', 'sess-d', 'agent', 'Confirm the venue', ?, 'pending', 3)",
            (LONG_DETAIL,),
        )
        sync_checklist_item_in_tx(conn, item={"id": "item-d", "title": "Confirm the venue", "status": "pending"}, session_id="sess-d")
        entity_id = _entity_id(conn, "agent_checklist_items", "item-d")
        conn.commit()

    details = await get_entity_details(ks.db_path, entity_id)

    assert details["record"]["revision"] == 3 and details["record"]["root_task_id"] == "task-d" and details["record"]["archived"] is False
    by_key = {field["key"]: field for field in details["editable_fields"]}
    assert list(by_key) == ["title", "detail", "status", "required", "waiting_on", "note"]
    assert by_key["detail"]["value"] == LONG_DETAIL and len(by_key["detail"]["value"]) > 600
    assert {option["value"] for option in by_key["status"]["options"]} >= {"pending", "waiting_user", "done", "dropped"}
    assert by_key["required"]["value"] is False


@pytest.mark.asyncio
async def test_a_todo_reports_its_revision_and_selects(ks):
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO todo_items (id, title, description, status, responsibility, priority, due_at, created_by_kind) VALUES ('todo-d', 'Send the contract', 'Soon', 'open', 'user', 'high', '2026-12-30T10:00:00Z', 'user')"
        )
        sync_todo_item_in_tx(conn, todo_row={"id": "todo-d", "title": "Send the contract", "status": "open"})
        entity_id = _entity_id(conn, "todo_items", "todo-d")
        conn.commit()

    details = await get_entity_details(ks.db_path, entity_id)

    by_key = {field["key"]: field for field in details["editable_fields"]}
    assert details["record"]["revision"] == 1
    assert by_key["priority"]["value"] == "high" and by_key["responsibility"]["value"] == "user"
    assert by_key["due_at"]["kind"] == "date" and by_key["due_at"]["value"] == "2026-12-30"
    assert by_key["title"]["max_length"] == 240


@pytest.mark.asyncio
async def test_a_topic_is_editable_a_contact_and_an_external_record_are_not_and_aliases_are_listed(ks):
    with get_sync_connection(ks.db_path) as conn:
        topic = upsert_entity_locked(conn, entity_type="topic", display_name="Pricing", canonical_key="topic:pricing", summary="How we price")["id"]
        contact = upsert_entity_locked(conn, entity_type="contact", display_name="Dana Lee", canonical_key="contact:default:dana@example.com")["id"]
        external = upsert_entity_locked(conn, entity_type="external_record", display_name="Thread", canonical_key="external:gmail:thread:t-1")["id"]
        conn.commit()

    topic_details = await get_entity_details(ks.db_path, topic)
    contact_details = await get_entity_details(ks.db_path, contact)
    external_details = await get_entity_details(ks.db_path, external)

    assert [field["key"] for field in topic_details["editable_fields"]] == ["display_name", "summary"]
    assert topic_details["record"]["graph_native"] is True and topic_details["record"]["aliases_editable"] is True
    assert "Pricing" in topic_details["aliases"]
    assert contact_details["editable_fields"] == [] and contact_details["record"]["aliases_editable"] is True
    assert external_details["editable_fields"] == [] and external_details["record"]["aliases_editable"] is False


@pytest.mark.asyncio
async def test_a_conversation_reports_its_facts_and_title_and_a_missing_record_reports_nothing_editable(ks):
    with get_sync_connection(ks.db_path) as conn:
        conn.execute("INSERT INTO conversations (id, title, message_count, is_active) VALUES ('conv-d', 'Trip planning', 4, 1)")
        conversation = upsert_entity_locked(
            conn, entity_type="conversation", display_name="Trip planning", source_table="conversations", source_record_id="conv-d"
        )["id"]
        orphan = upsert_entity_locked(
            conn, entity_type="todo", display_name="Gone", source_table="todo_items", source_record_id="todo-gone"
        )["id"]
        conn.commit()

    details = await get_entity_details(ks.db_path, conversation)
    orphan_details = await get_entity_details(ks.db_path, orphan)

    assert {field["label"] for field in details["fields"]} >= {"Created", "Messages", "Active"}
    assert details["editable_fields"][0]["key"] == "title" and details["editable_fields"][0]["value"] == "Trip planning"
    assert orphan_details["editable_fields"] == [] and orphan_details["record"]["revision"] is None


@pytest.mark.asyncio
async def test_a_todo_shows_its_due_and_completed_dates_as_calendar_days(ks):
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO todo_items (id, title, description, status, responsibility, priority, due_at, completed_at, created_by_kind) VALUES ('todo-e', 'File the taxes', '', 'completed', 'user', 'normal', '2026-12-30T00:00:00Z', '2026-12-29T00:00:00Z', 'user')"
        )
        sync_todo_item_in_tx(conn, todo_row={"id": "todo-e", "title": "File the taxes", "status": "completed"})
        entity_id = _entity_id(conn, "todo_items", "todo-e")
        conn.commit()

    details = await get_entity_details(ks.db_path, entity_id)

    facts = {field["label"]: field for field in details["fields"]}
    assert facts["Due"]["kind"] == "date" and facts["Due"]["value"] == "2026-12-30"
    assert facts["Completed"]["kind"] == "date" and facts["Completed"]["value"] == "2026-12-29"


def test_the_fact_labels_match_the_literals_the_web_modal_and_todo_pane_assert():
    from api.services.entity_graph.entity_details import _SOURCE_FIELDS

    assert [label for _column, label, _kind in _SOURCE_FIELDS["agent_checklist_items"]] == [
        "Created", "Last updated", "Status", "Required", "Waiting on", "Recheck at", "Added by", "How it was finished", "Archived",
    ]
    assert [label for _column, label, _kind in _SOURCE_FIELDS["todo_items"]] == [
        "Created", "Last updated", "Completed", "Due", "Status", "Priority", "Responsibility",
    ]


@pytest.mark.asyncio
async def test_a_todo_shows_the_words_its_own_screen_uses_not_the_stored_values(ks):
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT INTO todo_items (id, title, description, status, responsibility, priority, created_by_kind) VALUES ('todo-w', 'Review the draft', '', 'ready_for_review', 'unspecified', 'high', 'user')"
        )
        sync_todo_item_in_tx(conn, todo_row={"id": "todo-w", "title": "Review the draft", "status": "ready_for_review"})
        entity_id = _entity_id(conn, "todo_items", "todo-w")
        conn.commit()

    details = await get_entity_details(ks.db_path, entity_id)

    facts = {field["label"]: field["value"] for field in details["fields"]}
    assert facts["Status"] == "Ready for review"
    assert facts["Priority"] == "High"
    assert facts["Responsibility"] == "Unspecified"


def test_stored_values_read_as_the_words_the_record_screens_use():
    from api.services.entity_graph.entity_details_record import fact_value_label

    checklist = {
        "pending": "To do", "in_progress": "In progress", "waiting_user": "Needs your input",
        "waiting_external": "Waiting on someone else", "done": "Done", "dropped": "Dropped",
    }
    for stored, shown in checklist.items():
        assert fact_value_label("agent_checklist_items", "status", stored) == shown
    assert fact_value_label("agent_checklist_items", "origin", "agent") == "Basil"
    assert fact_value_label("agent_checklist_items", "origin", "user") == "You"
    assert fact_value_label("agent_checklist_items", "origin", "carried") == "Carried"
    assert fact_value_label("agent_checklist_items", "done_basis", "inferred") == "Marked done by Basil from what it could see"
    assert fact_value_label("agent_checklist_items", "done_basis", "Linked to shared checklist item in Trip") == "Linked to shared checklist item in Trip"
    assert fact_value_label("todo_items", "status", "canceled") == "Canceled"
    assert fact_value_label("todo_items", "status", "in_progress") == "In progress"
    assert fact_value_label("agent_tasks", "latest_status", "waiting_user") == "Waiting user"
    assert fact_value_label("todo_items", "status", "some_new_status") == "Some new status"
    assert fact_value_label("conversations", "title", "left_alone_here") == "left_alone_here"
    assert fact_value_label("todo_items", "status", "") == ""
