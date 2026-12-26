"""Remove from Pensieve hides a graph-only entity for good, Restore brings it back, and the impact summary names what will happen."""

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
from api.services.entity_graph.entity_removal import (
    list_removed_entities,
    removal_impact,
    remove_entity_from_pensieve,
    restore_entity_to_pensieve,
    update_graph_only_entity,
)


@pytest.fixture
def ks(tmp_path: Path) -> SQLiteKnowledgeService:
    return SQLiteKnowledgeService(db_path=str(tmp_path / "basil_removal.db"))


def _topic(ks, name="Pricing", key="topic:pricing", entity_type="topic", actor="system"):
    with get_sync_connection(ks.db_path) as conn:
        entity = upsert_entity_locked(conn, entity_type=entity_type, display_name=name, canonical_key=key, actor=actor)
        conn.commit()
    return entity["id"]


def _link(ks, first, second):
    with get_sync_connection(ks.db_path) as conn:
        upsert_edge_locked(conn, from_entity_id=first, to_entity_id=second, edge_type="relates_to", origin="user", actor="user")
        conn.commit()


def _count(ks, sql, *params):
    with get_sync_connection(ks.db_path) as conn:
        return conn.execute(sql, params).fetchone()[0]


@pytest.mark.asyncio
async def test_remove_hides_the_entity_and_a_later_resolve_of_the_same_key_does_not_make_a_visible_copy(ks):
    entity_id = _topic(ks)

    removed = await remove_entity_from_pensieve(ks.db_path, entity_id)
    again_id = _topic(ks, actor="agent")

    assert removed["removed"] is True and removed["entity_type"] == "topic"
    assert again_id == entity_id
    assert _count(ks, "SELECT COUNT(*) FROM graph_entities WHERE entity_type = 'topic'") == 1
    assert _count(ks, "SELECT COUNT(*) FROM graph_entities WHERE entity_type = 'topic' AND status = 'active'") == 0
    assert [row["entity_id"] for row in await list_removed_entities(ks.db_path)] == [entity_id]


@pytest.mark.asyncio
async def test_restore_brings_back_the_same_row_with_its_links(ks):
    first = _topic(ks)
    second = _topic(ks, "Budget", "topic:budget")
    _link(ks, first, second)
    await remove_entity_from_pensieve(ks.db_path, first)

    restored = await restore_entity_to_pensieve(ks.db_path, first)

    assert restored["restored"] is True and restored["links_restored"] == 1
    assert _count(ks, "SELECT COUNT(*) FROM graph_entities WHERE id = ? AND status = 'active'", first) == 1
    assert await list_removed_entities(ks.db_path) == []


@pytest.mark.asyncio
async def test_remove_is_idempotent_and_restore_of_a_visible_entity_is_refused(ks):
    entity_id = _topic(ks)
    with pytest.raises(EntityGraphError, match="not removed"):
        await restore_entity_to_pensieve(ks.db_path, entity_id)
    await remove_entity_from_pensieve(ks.db_path, entity_id)
    assert (await remove_entity_from_pensieve(ks.db_path, entity_id))["removed"] is True
    assert await remove_entity_from_pensieve(ks.db_path, "missing") is None
    assert await restore_entity_to_pensieve(ks.db_path, "missing") is None


@pytest.mark.asyncio
async def test_an_entity_that_mirrors_a_record_cannot_be_hidden(ks):
    with get_sync_connection(ks.db_path) as conn:
        mirrored = upsert_entity_locked(
            conn, entity_type="todo", display_name="Call the clinic", source_table="todo_items", source_record_id="todo-1"
        )["id"]
        conn.commit()
    with pytest.raises(EntityGraphError, match="Delete the record"):
        await remove_entity_from_pensieve(ks.db_path, mirrored)


@pytest.mark.asyncio
async def test_impact_names_what_will_happen_for_a_graph_only_entity_and_for_a_record(ks):
    first = _topic(ks)
    second = _topic(ks, "Budget", "topic:budget")
    _link(ks, first, second)

    graph_only = await removal_impact(ks.db_path, entity_id=first)

    assert graph_only["operation"] == "remove_from_pensieve" and graph_only["links"] == 1
    assert [warning["code"] for warning in graph_only["warnings"]] == ["not_recreated", "links_hidden"]
    missing_record = await removal_impact(ks.db_path, entity_type="checklist_item", source_record_id="no-such-item")
    assert missing_record["operation"] == "delete_record" and missing_record["entity_id"] is None
    assert [warning["code"] for warning in missing_record["warnings"]] == ["agent_may_readd"]
    assert await removal_impact(ks.db_path, entity_id="missing") is None
    with pytest.raises(EntityGraphError, match="no record behind it"):
        await removal_impact(ks.db_path, entity_type="topic", source_record_id="x")


@pytest.mark.asyncio
async def test_edit_renames_keeps_the_old_name_findable_and_manages_aliases(ks):
    entity_id = _topic(ks)

    updated = await update_graph_only_entity(
        ks.db_path, entity_id, display_name="Pricing strategy", summary="  How we price  ", add_aliases=["rates"]
    )
    trimmed = await update_graph_only_entity(ks.db_path, entity_id, remove_aliases=["rates", "Pricing strategy"])

    assert updated["display_name"] == "Pricing strategy" and updated["summary"] == "How we price"
    assert {"Pricing", "Pricing strategy", "rates"} <= set(updated["aliases"])
    assert "rates" not in trimmed["aliases"] and "Pricing strategy" in trimmed["aliases"]
    with pytest.raises(EntityGraphError, match="cannot be empty"):
        await update_graph_only_entity(ks.db_path, entity_id, display_name="   ")


@pytest.mark.asyncio
async def test_a_contact_accepts_aliases_only_and_a_mirrored_record_is_refused(ks):
    contact = _topic(ks, "Dana Lee", "contact:default:dana@example.com", entity_type="contact")
    assert (await update_graph_only_entity(ks.db_path, contact, add_aliases=["D. Lee"]))["aliases"]
    with pytest.raises(EntityGraphError, match="come from the contact"):
        await update_graph_only_entity(ks.db_path, contact, display_name="Someone else")
    with get_sync_connection(ks.db_path) as conn:
        mirrored = upsert_entity_locked(
            conn, entity_type="todo", display_name="Call", source_table="todo_items", source_record_id="todo-2"
        )["id"]
        conn.commit()
    with pytest.raises(EntityGraphError, match="Edit the record"):
        await update_graph_only_entity(ks.db_path, mirrored, summary="x")
    external = _topic(ks, "Thread", "external:gmail:thread:thread-1", entity_type="external_record")
    with pytest.raises(EntityGraphError, match="Open it there"):
        await update_graph_only_entity(ks.db_path, external, summary="x")


@pytest.mark.asyncio
async def test_the_impact_text_agrees_in_number_and_leaves_out_zero_counts(ks, monkeypatch):
    from api.services.entity_graph import entity_removal

    first = _topic(ks)
    second = _topic(ks, "Budget", "topic:budget")
    third = _topic(ks, "Hiring", "topic:hiring")
    _link(ks, first, second)
    one_link = await removal_impact(ks.db_path, entity_id=first)
    assert one_link["warnings"][1]["text"] == "Its 1 link is hidden with it and comes back if you restore it."
    _link(ks, first, third)
    two_links = await removal_impact(ks.db_path, entity_id=first)
    assert two_links["warnings"][1]["text"] == "Its 2 links are hidden with it and come back if you restore it."

    def history_text(events: int, refs: int) -> str:
        monkeypatch.setattr(entity_removal, "_checklist_counts", lambda _conn, _record_id: {"events": events, "refs": refs})
        return ""

    async def impact_texts(events: int, refs: int) -> list:
        history_text(events, refs)
        impact = await removal_impact(ks.db_path, entity_type="checklist_item", source_record_id="item-x")
        return [warning["text"] for warning in impact["warnings"] if warning["code"] == "history_deleted"]

    assert await impact_texts(2, 0) == ["Its 2 step-log entries are deleted with it."]
    assert await impact_texts(1, 0) == ["Its 1 step-log entry is deleted with it."]
    assert await impact_texts(0, 1) == ["Its 1 reference is deleted with it."]
    assert await impact_texts(3, 2) == ["Its 3 step-log entries and 2 references are deleted with it."]
    assert await impact_texts(0, 0) == []
