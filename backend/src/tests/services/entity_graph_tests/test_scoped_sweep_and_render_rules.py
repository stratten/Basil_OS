"""Comprehensive unit tests for scoped entity-link sweep, bulk entity upsert, schema CRUD, saved-view delete, and declarative GraphViewSpec render_rules."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
    EntityGraphError,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.services.entity_graph.scoped_sweep import _fts_phrase, run_scoped_entity_sweep
from api.services.entity_graph.service import EntityGraphService
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec


def _seed_local_history_records(db_path: str) -> None:
    """Insert representative local tasks, surface_steering task, todos, meeting transcript FTS, and conversations."""
    now = datetime.now(timezone.utc).isoformat()
    with get_sync_connection(db_path) as conn:
        conn.execute(
            """
            INSERT INTO agent_tasks (id, root_task_id, title, original_prompt, transcribed_prompt, status, session_type, timestamp, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'completed', 'agent_task', ?, ?, ?)
            """,
            (
                "task-cf-1",
                "task-cf-1",
                "Prepare Cloud First migration checklist",
                "Draft the rollout schedule for Cloud First enterprise launch.",
                "Draft the rollout schedule for Cloud First enterprise launch.",
                now,
                now,
                now,
            ),
        )
        conn.execute(
            """
            INSERT INTO agent_tasks (id, root_task_id, title, original_prompt, transcribed_prompt, status, session_type, timestamp, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'completed', 'surface_steering', ?, ?, ?)
            """,
            (
                "task-steer-hidden",
                "task-steer-hidden",
                "Show Cloud First map",
                "Show me everything connected to Cloud First",
                "Show me everything connected to Cloud First",
                now,
                now,
                now,
            ),
        )
        conn.execute(
            """
            INSERT INTO todo_items (id, title, description, status, priority, created_by_kind, created_at, updated_at)
            VALUES (?, ?, ?, 'open', 'high', 'user', ?, ?)
            """,
            (
                "todo-cf-1",
                "Send Cloud First SOW redlines",
                "Follow up with Miriam on Cloud First pricing terms.",
                now,
                now,
            ),
        )
        conn.execute(
            """
            INSERT INTO meeting_transcript_fts (meeting_id, name, purpose, participants, transcript)
            VALUES (?, ?, ?, ?, ?)
            """,
            (
                "mtg-cf-1",
                "Weekly Ops Sync",
                "Reviewed quarterly milestones.",
                "Miriam, Stratten",
                "We discussed Cloud First onboarding timelines and deliverable sign-off.",
            ),
        )
        conn.execute(
            """
            INSERT INTO conversations (id, title, created_at, updated_at)
            VALUES (?, ?, ?, ?)
            """,
            ("conv-cf-1", "Random Architecture Chat", now, now),
        )
        conn.execute(
            """
            INSERT INTO conversation_messages (id, conversation_id, role, content, timestamp)
            VALUES (?, ?, 'user', ?, ?)
            """,
            (
                "msg-cf-1",
                "conv-cf-1",
                'Can you summarize the Cloud-First "alpha" OR rollout notes from last week?',
                now,
            ),
        )


def test_fts_phrase_escapes_special_characters_and_operators():
    assert _fts_phrase('Cloud-First "alpha" OR NOT') == '"Cloud-First ""alpha"" OR NOT"'
    assert _fts_phrase("a") is None
    assert _fts_phrase("   ") is None


@pytest.mark.asyncio
async def test_scoped_sweep_model_scoring_tiers_and_user_lock_protection(tmp_path, monkeypatch):
    """Scoped sweep discovers tasks/todos/meetings/conversations (skipping surface_steering), applies model confidence tiers, and respects user-locked edges."""
    db_path = str(tmp_path / "scoped_sweep.db")
    knowledge = SQLiteKnowledgeService(db_path=db_path)
    _seed_local_history_records(db_path)
    service = EntityGraphService(knowledge)

    await service.define_entity_type(type_key="client", label="Client", plural_label="Clients", is_hub=True)
    client = await service.resolve_record_entity(entity_type="client", display_name="Cloud First")

    async def fake_model_call(model, messages, **kwargs):
        user_text = messages[-1]["content"]
        idx = user_text.index("CANDIDATES:\n") + len("CANDIDATES:\n")
        candidates = json.loads(user_text[idx:])
        decisions = []
        for cand in candidates:
            cid = cand["candidate_id"]
            if cid.startswith("agent_task:"):
                decisions.append({"candidate_id": cid, "confidence": 0.93, "edge_type": "belongs_to", "reason": "Direct Cloud First task"})
            elif cid.startswith("todo:"):
                decisions.append({"candidate_id": cid, "confidence": 0.68, "edge_type": "belongs_to", "reason": "Plausible Cloud First todo"})
            elif cid.startswith("meeting:"):
                decisions.append({"candidate_id": cid, "confidence": 0.91, "edge_type": "about", "reason": "Transcript discusses Cloud First"})
            else:
                decisions.append({"candidate_id": cid, "confidence": 0.25, "edge_type": "relates_to", "reason": "Incidental mention"})
        return json.dumps({"decisions": decisions})

    monkeypatch.setattr(
        "api.services.agent_processing.lifecycle.execution_graph.agent_model_caller.call_agent_model_with_messages",
        fake_model_call,
    )

    result = await run_scoped_entity_sweep(
        db_path,
        entity_id=client["id"],
        terms=['Cloud-First "alpha" OR'],
        include_turn_content=True,
        score_with_model=True,
        llm_model=SimpleNamespace(name="mock-model"),
    )

    assert result["model_scored"] is True
    assert result["candidates_scanned"] == 4  # task-cf-1, todo-cf-1, mtg-cf-1, conv-cf-1 (NOT task-steer-hidden)
    assert result["auto_linked_count"] == 2  # task-cf-1 + mtg-cf-1
    assert result["suggested_count"] == 1  # todo-cf-1
    assert result["skipped_count"] == 1  # conv-cf-1

    linked_titles = {edge["title"] for edge in result["auto_linked"] + result["suggested"]}
    assert "Show Cloud First map" not in linked_titles

    # User undoes the auto-linked task edge -> subsequent sweep must NOT re-link it
    task_edge = next(e for e in result["auto_linked"] if e["entity_type"] == "agent_task")
    await service.undo_or_review_edge(edge_id=task_edge["edge_id"], action="undo")

    second = await run_scoped_entity_sweep(
        db_path,
        entity_id=client["id"],
        include_turn_content=True,
        score_with_model=True,
        llm_model=SimpleNamespace(name="mock-model"),
    )
    assert second["auto_linked_count"] == 0
    assert all(e["entity_type"] != "agent_task" for e in second["auto_linked"] + second["suggested"])


@pytest.mark.asyncio
async def test_scoped_sweep_falls_back_to_suggested_without_model(tmp_path, monkeypatch):
    """When no reasoning model is available, scoped sweep never auto-applies edges—it creates suggested edges only."""
    db_path = str(tmp_path / "sweep_nomodel.db")
    knowledge = SQLiteKnowledgeService(db_path=db_path)
    _seed_local_history_records(db_path)
    service = EntityGraphService(knowledge)

    await service.define_entity_type(type_key="client", label="Client", plural_label="Clients", is_hub=True)
    client = await service.resolve_record_entity(entity_type="client", display_name="Cloud First")

    async def _no_model(*args, **kwargs):
        return None

    monkeypatch.setattr(
        "api.dependencies.get_model_usage_service",
        lambda: SimpleNamespace(get_model_for_task=_no_model),
    )

    result = await run_scoped_entity_sweep(
        db_path,
        entity_id=client["id"],
        include_turn_content=True,
        score_with_model=True,
    )
    assert result["model_scored"] is False
    assert result["auto_linked_count"] == 0
    assert result["suggested_count"] >= 3
    assert len(result["auto_linked"]) == 0
    assert len(result["suggested"]) == result["suggested_count"]


@pytest.mark.asyncio
async def test_bulk_upsert_entities_schema_crud_and_saved_view_delete(tmp_path):
    """Verify bulk_upsert_entities, update_entity_type, delete_attribute_definition, and delete_saved_view."""
    db_path = str(tmp_path / "schema_crud.db")
    knowledge = SQLiteKnowledgeService(db_path=db_path)
    service = EntityGraphService(knowledge)

    await service.define_entity_type(type_key="client", label="Client", plural_label="Clients", is_hub=True)
    await service.define_entity_type(type_key="deliverable", label="Deliverable", plural_label="Deliverables", is_hub=False)
    attr_def = await knowledge.entity_graph_repository.define_attribute(
        key="delivery_stage",
        label="Delivery Stage",
        entity_type="deliverable",
        value_type="enum",
        enum_values=["draft", "in_review", "shipped"],
    )

    client = await service.resolve_record_entity(entity_type="client", display_name="Cloud First")
    bulk = await service.bulk_upsert_entities(
        items=[
            {
                "entity_type": "deliverable",
                "display_name": "Discovery Architecture Deck",
                "aliases": ["Arch Deck"],
                "attributes": {"delivery_stage": "in_review"},
                "link_to_entity_ids": [client["id"]],
            },
            {
                "entity_type": "deliverable",
                "display_name": "Migration Runbook",
                "attributes": {"delivery_stage": "draft"},
                "link_to_entity_ids": [client["id"]],
            },
        ]
    )
    assert bulk["count"] == 2
    assert bulk["edges_created"] == 2
    assert len(bulk["entities"]) == 2
    first_nb = await knowledge.entity_graph_repository.get_entity_neighborhood(bulk["entities"][0]["id"])
    assert any(a["attr_key"] == "delivery_stage" and a["value"] == "in_review" for a in first_nb["attributes"])

    # Update custom type + archive/restore
    updated = await service.update_entity_type(type_key="deliverable", label="Client Deliverable", is_hub=True, status="archived")
    assert updated["label"] == "Client Deliverable"
    assert updated["is_hub"] is True
    assert updated["status"] == "archived"

    # Builtin types cannot be archived
    with pytest.raises(EntityGraphError):
        await service.update_entity_type(type_key="agent_task", status="archived")

    # Custom attribute definition can be deleted; builtin cannot
    assert await service.delete_attribute_definition(attr_def["id"]) is True
    all_defs = await knowledge.entity_graph_repository.list_attribute_definitions()
    builtin_def = next(d for d in all_defs if d["is_builtin"])
    with pytest.raises(EntityGraphError):
        await service.delete_attribute_definition(builtin_def["id"])

    # Saved view create + delete
    saved = await service.save_view(
        name="Temporary View",
        spec=GraphViewSpec(title="Temporary View", entity_types=["client", "deliverable"]).model_dump(),
        pinned=True,
    )
    assert any(v["id"] == saved["id"] for v in await knowledge.entity_graph_repository.list_saved_views())
    assert await service.delete_saved_view(saved["id"]) is True
    assert all(v["id"] != saved["id"] for v in await knowledge.entity_graph_repository.list_saved_views())


@pytest.mark.asyncio
async def test_render_rules_and_view_derived_node_metrics(tmp_path):
    """GraphViewQueryEngine preserves render_rules and computes hop_distance, has_local_work_links, is_overdue, and is_stale_external."""
    db_path = str(tmp_path / "render_rules.db")
    knowledge = SQLiteKnowledgeService(db_path=db_path)
    service = EntityGraphService(knowledge)

    await service.define_entity_type(type_key="client", label="Client", plural_label="Clients", is_hub=True)
    await service.define_entity_type(type_key="deliverable", label="Deliverable", plural_label="Deliverables", is_hub=False)

    client = await service.resolve_record_entity(entity_type="client", display_name="Cloud First")
    deliv_unlinked = await service.resolve_record_entity(entity_type="deliverable", display_name="Unlinked Deliverable")
    deliv_linked = await service.resolve_record_entity(entity_type="deliverable", display_name="Linked Deliverable")
    todo = await service.resolve_record_entity(
        entity_type="todo",
        display_name="Review Linked Deliverable",
        source_record_id="todo-1",
    )
    ext_res = await service.upsert_external_record(
        source_system="salesforce",
        ref_kind="opportunity",
        external_id="101",
        display_name="SF Opp #101",
        open_url="https://salesforce.example/101",
        link_to_entity_ids=[client["id"]],
    )
    ext = ext_res["entity"]

    await service.link_entities(from_entity_id=deliv_unlinked["id"], to_entity_id=client["id"], edge_type="belongs_to")
    await service.link_entities(from_entity_id=deliv_linked["id"], to_entity_id=client["id"], edge_type="belongs_to")
    await service.link_entities(from_entity_id=todo["id"], to_entity_id=deliv_linked["id"], edge_type="belongs_to")

    past_due = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    stale_synced = (datetime.now(timezone.utc) - timedelta(hours=72)).isoformat()
    with get_sync_connection(db_path) as conn:
        conn.execute(
            """
            INSERT INTO entity_work_state (entity_id, work_state, waiting_on_user, due_at, updated_at)
            VALUES (?, 'open', 0, ?, ?)
            ON CONFLICT(entity_id) DO UPDATE SET due_at = excluded.due_at
            """,
            (deliv_unlinked["id"], past_due, datetime.now(timezone.utc).isoformat()),
        )
        conn.execute(
            "UPDATE graph_entities SET last_synced_at = ? WHERE id = ?",
            (stale_synced, ext["id"]),
        )

    spec = GraphViewSpec(
        title="Cloud First Deliverables",
        layout="constellation_3d",
        focus_entity_id=client["id"],
        max_hops=2,
        entity_types=["client", "deliverable", "todo", "external_record"],
        render_rules=[
            {
                "id": "unlinked_deliv",
                "label": "Deliverable missing local work",
                "when": {"entity_types": ["deliverable"], "has_local_work_links": False},
                "style": {"color": "danger", "glow": "pulse", "scale": 1.35, "legend_label": "No linked work"},
            }
        ],
    )

    engine = GraphViewQueryEngine(db_path)
    result = await engine.execute(spec)

    assert len(result["spec"]["render_rules"]) == 1
    assert result["spec"]["render_rules"][0]["style"]["color"] == "danger"

    nodes_by_id = {n["id"]: n for n in result["nodes"]}
    assert nodes_by_id[client["id"]]["hop_distance"] == 0
    assert nodes_by_id[deliv_unlinked["id"]]["hop_distance"] == 1
    assert nodes_by_id[deliv_unlinked["id"]]["has_local_work_links"] is False
    assert nodes_by_id[deliv_unlinked["id"]]["is_overdue"] is True
    assert nodes_by_id[deliv_linked["id"]]["has_local_work_links"] is True
    assert nodes_by_id[todo["id"]]["hop_distance"] == 2
    assert nodes_by_id[ext["id"]]["is_stale_external"] is True
