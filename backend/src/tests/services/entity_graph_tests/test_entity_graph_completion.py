"""Comprehensive tests for Entity Graph Packages 1-5: canonical anchors, live contacts/conversations sync, atomic merge, executable coordination/shared checklists, alias-aware overlaps, graph-assisted recall, and historical relink."""

from __future__ import annotations

import json
import sqlite3
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from api.core.knowledge.personalization.contacts_manager import ContactsManager
from api.core.knowledge.sqlite.conversation_repository import ConversationRepository
from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
    EntityGraphError,
    EntityGraphRepository,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.services.entity_graph.canonical_refs import (
    canonicalize_local_file_path,
    extract_non_personal_domain,
    normalize_external_canonical_key,
    sanitize_contact_identity,
)
from api.services.entity_graph.historical_relink import HistoricalGraphRelinker
from api.services.entity_graph.service import EntityGraphService
from api.services.entity_graph.sync import (
    backfill_active_work_ledger,
    sync_agent_task_in_tx,
    sync_checklist_item_in_tx,
    sync_checklist_ref_in_tx,
    sync_contact_in_tx,
    sync_todo_item_in_tx,
    sync_todo_reference_in_tx,
    sync_todo_source_in_tx,
    unlink_todo_reference_in_tx,
)
from api.services.entity_graph.turn_context import build_work_ledger_prompt_section
from api.services.entity_graph.zettel_graph_linker import (
    GraphEntityLinkProposal,
    GraphLinkBundle,
)
from api.services.retrieval.graph_expansion import expand_query_via_entity_graph
from api.services.todos.repository import TodoRepository
from api.services.zettel import store as zettel_store
from api.services.zettel.narrative.synthesizer import SynthesisResult


@pytest.fixture
def ks(tmp_path: Path) -> SQLiteKnowledgeService:
    db_path = str(tmp_path / "basil_test.db")
    return SQLiteKnowledgeService(db_path=db_path)


def _seed_task_and_checklist(
    conn: sqlite3.Connection,
    *,
    root_task_id: str,
    task_title: str,
    session_id: str,
    item_id: str,
    item_title: str,
    status: str = "in_progress",
) -> None:
    conn.execute(
        """
        INSERT OR IGNORE INTO agent_tasks (id, root_task_id, timestamp, title, original_prompt, transcribed_prompt, status)
        VALUES (?, ?, '2026-12-15T00:00:00Z', ?, ?, ?, 'in_progress')
        """,
        (root_task_id, root_task_id, task_title, task_title, task_title),
    )
    conn.execute(
        """
        INSERT OR IGNORE INTO agent_work_sessions (id, agent_task_id, root_task_id, goal, collection_type)
        VALUES (?, ?, ?, ?, 'general')
        """,
        (session_id, root_task_id, root_task_id, task_title),
    )
    conn.execute(
        "INSERT OR IGNORE INTO agent_checklists (session_id) VALUES (?)",
        (session_id,),
    )
    conn.execute(
        """
        INSERT INTO agent_checklist_items (id, session_id, origin, title, detail, status, note, revision)
        VALUES (?, ?, 'agent', ?, 'detail text', ?, 'initial note', 1)
        """,
        (item_id, session_id, item_title, status),
    )


def test_package1_unified_canonical_anchors_and_todo_references(ks: SQLiteKnowledgeService, tmp_path: Path):
    # 1. Checklist ref and todo source for the same Gmail thread converge onto the exact same canonical key & node.
    key_from_checklist = normalize_external_canonical_key(
        source_system="gmail", ref_kind="thread", external_id="thread-abc-123"
    )
    key_from_todo_source = normalize_external_canonical_key(
        source_system="gmail", ref_kind="source", external_id="thread-abc-123"
    )
    assert key_from_checklist == key_from_todo_source == "gmail:thread:thread-abc-123"

    # 2. Local file paths canonicalize identically across checklist refs and todo_references.
    sample_file = tmp_path / "Acme_SLA.pdf"
    sample_file.write_text("redline", encoding="utf-8")
    assert canonicalize_local_file_path(str(sample_file)) == canonicalize_local_file_path(f"file://{sample_file}")

    with get_sync_connection(ks.db_path) as conn:
        _seed_task_and_checklist(
            conn,
            root_task_id="task-a",
            task_title="Acme SLA Review",
            session_id="sess-a",
            item_id="item-a",
            item_title="Review Acme SLA PDF",
        )
        c_ent = sync_checklist_item_in_tx(
            conn,
            item={
                "id": "item-a",
                "title": "Review Acme SLA PDF",
                "status": "in_progress",
                "refs": [
                    {
                        "source_system": "gmail",
                        "ref_kind": "thread",
                        "external_id": "thread-abc-123",
                        "label": "Sarah SLA email",
                    },
                    {
                        "source_system": "local_file",
                        "ref_kind": "file",
                        "external_id": str(sample_file),
                        "label": "Acme_SLA.pdf",
                    },
                ],
            },
            session_id="sess-a",
        )
        assert c_ent is not None

        t_ent = sync_todo_item_in_tx(
            conn,
            todo_row={"id": "todo-1", "title": "Follow up on Acme SLA", "status": "open", "priority": "high"},
        )
        assert t_ent is not None
        src_ent = sync_todo_source_in_tx(
            conn,
            todo_entity_id=t_ent["id"],
            source_kind="gmail",
            source_id="thread-abc-123",
            label="Sarah SLA email",
        )
        ref_ent = sync_todo_reference_in_tx(conn, todo_entity_id=t_ent["id"], path=str(sample_file))
        assert src_ent is not None and ref_ent is not None

        # Verify shared external_record entities have edges from BOTH checklist item and todo!
        gmail_edges = conn.execute(
            "SELECT COUNT(*) AS cnt FROM graph_edges WHERE to_entity_id = ? AND state = 'active'",
            (src_ent["id"],),
        ).fetchone()
        file_edges = conn.execute(
            "SELECT COUNT(*) AS cnt FROM graph_edges WHERE to_entity_id = ? AND state = 'active'",
            (ref_ent["id"],),
        ).fetchone()
        assert gmail_edges["cnt"] == 2
        assert file_edges["cnt"] == 2

        # Verify agent_task_tool source links directly to the agent_task entity.
        tool_target = sync_todo_source_in_tx(
            conn,
            todo_entity_id=t_ent["id"],
            source_kind="agent_task_tool",
            source_id="task-a:call-99",
            label="Created by tool",
        )
        assert tool_target is not None
        assert tool_target["entity_type"] == "agent_task"
        assert tool_target["source_record_id"] == "task-a"

        # Unlinking todo reference removes the system touches edge.
        conn.execute(
            "INSERT INTO todo_items (id, title, status, priority, created_by_kind, revision, created_at, updated_at) VALUES ('todo-1', 'Follow up', 'open', 'high', 'user', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
        )
        assert unlink_todo_reference_in_tx(conn, todo_id="todo-1", path=str(sample_file)) is True
        conn.commit()


@pytest.mark.asyncio
async def test_package1_todo_repository_live_reference_sync(ks: SQLiteKnowledgeService, tmp_path: Path):
    repo = TodoRepository(db_path=ks.db_path)
    detail, created = await repo.create_todo_item_with_source(
        title="Check contract",
        description="",
        notes="",
        due_at=None,
        priority="normal",
        status="open",
        responsibility="user",
        created_by_kind="user",
        created_by_id=None,
        idempotency_key=None,
        idempotency_payload_hash=None,
        source_kind=None,
        source_id=None,
        source_locator=None,
        source_excerpt=None,
    )
    assert created is True
    doc_path = str(tmp_path / "Contract.docx")
    updated = await repo.add_todo_reference_with_expected_revision(
        todo_id=detail.id,
        path=doc_path,
        expected_revision=detail.revision,
        actor_kind="user",
        actor_id=None,
    )
    assert len(updated.references) == 1

    with get_sync_connection(ks.db_path) as conn:
        canonical = normalize_external_canonical_key(source_system="file", ref_kind="path", external_id=doc_path)
        ext = conn.execute(
            "SELECT id FROM graph_entities WHERE entity_type = 'external_record' AND canonical_key = ?",
            (canonical,),
        ).fetchone()
        assert ext is not None

    after_remove = await repo.remove_todo_reference_with_expected_revision(
        todo_id=detail.id,
        reference_id=updated.references[0].id,
        expected_revision=updated.revision,
        actor_kind="user",
        actor_id=None,
    )
    assert len(after_remove.references) == 0


@pytest.mark.asyncio
async def test_package2_contacts_conversations_live_sync_and_domain_aliases(ks: SQLiteKnowledgeService):
    assert extract_non_personal_domain("sarah@acmecorp.com") == "acmecorp.com"
    assert extract_non_personal_domain("personal@gmail.com") is None

    # Live conversation sync on create & title update
    conv_repo = ConversationRepository(sqlite_service=ks)
    conv_id = await conv_repo.create_conversation(title="Acme Kickoff")
    with get_sync_connection(ks.db_path) as conn:
        row = conn.execute(
            "SELECT display_name FROM graph_entities WHERE source_table = 'conversations' AND source_record_id = ?",
            (conv_id,),
        ).fetchone()
        assert row is not None and row["display_name"] == "Acme Kickoff"

    await conv_repo.update_conversation_title(conv_id, "Acme Renewal Kickoff")
    with get_sync_connection(ks.db_path) as conn:
        row = conn.execute(
            "SELECT display_name FROM graph_entities WHERE source_table = 'conversations' AND source_record_id = ?",
            (conv_id,),
        ).fetchone()
        assert row is not None and row["display_name"] == "Acme Renewal Kickoff"

    # Live contact sync + corporate domain alias on unified graph_entities contact
    cm = ContactsManager(ks.db_path)
    contact = await cm.get_or_create_contact(
        contact_email="sarah@acmecorp.com",
        contact_name="Sarah Chen",
        contact_company="Acme Corp",
    )
    with get_sync_connection(ks.db_path) as conn:
        c_ent = conn.execute(
            "SELECT id, display_name FROM graph_entities WHERE entity_type = 'contact' AND id = ?",
            (contact.id,),
        ).fetchone()
        assert c_ent is not None and c_ent["display_name"] == "Sarah Chen"

        domain_alias = conn.execute(
            "SELECT 1 FROM entity_aliases WHERE entity_id = ? AND alias_normalized = 'acmecorp.com'",
            (c_ent["id"],),
        ).fetchone()
        assert domain_alias is not None

        counts = backfill_active_work_ledger(conn, limit=50)
        assert counts["conversations"] >= 1


@pytest.mark.asyncio
async def test_package3_atomic_merge_entities(ks: SQLiteKnowledgeService):
    svc = EntityGraphService(ks)
    await svc.define_entity_type(type_key="client", label="Client", plural_label="Clients", is_hub=True)
    e1 = await svc.resolve_record_entity(entity_type="client", display_name="Acme", origin="user", actor="user")
    e2 = await svc.resolve_record_entity(entity_type="client", display_name="Acme Corp", origin="user", actor="user")
    t1 = await svc.resolve_record_entity(entity_type="agent_task", source_record_id="root-m1", display_name="Task M1")

    # Link both to t1 (one agent_auto, one user-authored) and also link e1 -> e2 (should drop self-loop!)
    await svc.link_entities(from_entity_id=t1["id"], to_entity_id=e1["id"], edge_type="relates_to", origin="user", actor="user", broadcast=False, reindex=False)
    await svc.link_entities(from_entity_id=t1["id"], to_entity_id=e2["id"], edge_type="relates_to", origin="agent_auto", actor="agent", confidence=0.7, broadcast=False, reindex=False)
    await svc.link_entities(from_entity_id=e1["id"], to_entity_id=e2["id"], edge_type="relates_to", origin="agent_auto", actor="agent", broadcast=False, reindex=False)
    await svc.set_entity_attribute(entity_id=e1["id"], attr_key="priority", value="high", origin="user", actor="user", broadcast=False, reindex=False)

    merge_res = await svc.merge_entities(source_entity_id=e1["id"], target_entity_id=e2["id"], actor="user")
    assert merge_res["target_entity"]["id"] == e2["id"]
    assert merge_res["self_loops_dropped"] == 1
    assert merge_res["edges_deduplicated"] == 1
    assert merge_res["attrs_transferred"] == 1

    with get_sync_connection(ks.db_path) as conn:
        src_row = conn.execute("SELECT status, merged_into_entity_id FROM graph_entities WHERE id = ?", (e1["id"],)).fetchone()
        assert src_row["status"] == "merged"
        assert src_row["merged_into_entity_id"] == e2["id"]
        # User-authored edge won collision
        kept_edge = conn.execute(
            "SELECT last_actor FROM graph_edges WHERE from_entity_id = ? AND to_entity_id = ? AND edge_type = 'relates_to'",
            (t1["id"], e2["id"]),
        ).fetchone()
        assert kept_edge is not None and kept_edge["last_actor"] == "user"
        # Alias "acme" transferred to e2
        alias = conn.execute(
            "SELECT 1 FROM entity_aliases WHERE entity_id = ? AND alias_normalized = 'acme'",
            (e2["id"],),
        ).fetchone()
        assert alias is not None

    # Primary work records cannot be merged
    with pytest.raises(EntityGraphError):
        await svc.merge_entities(source_entity_id=t1["id"], target_entity_id=e2["id"], actor="user")


@pytest.mark.asyncio
async def test_package4_duplicates_accept_shared_checklist_annotations_and_alias_overlaps(ks: SQLiteKnowledgeService):
    with get_sync_connection(ks.db_path) as conn:
        _seed_task_and_checklist(
            conn,
            root_task_id="root-A",
            task_title="Q4 Acme Renewal",
            session_id="sess-A",
            item_id="item-A",
            item_title="Send revised SLA redline to Sarah",
        )
        _seed_task_and_checklist(
            conn,
            root_task_id="root-B",
            task_title="Morning Inbox Triage",
            session_id="sess-B",
            item_id="item-B",
            item_title="Email Sarah the revised SLA",
        )
        ent_item_a = sync_checklist_item_in_tx(
            conn,
            item={"id": "item-A", "title": "Send revised SLA redline to Sarah", "status": "in_progress"},
            session_id="sess-A",
        )
        ent_item_b = sync_checklist_item_in_tx(
            conn,
            item={"id": "item-B", "title": "Email Sarah the revised SLA", "status": "pending"},
            session_id="sess-B",
        )
        sync_contact_in_tx(
            conn,
            contact_id="c-sarah",
            name="Sarah Chen",
            email="sarah@acmecorp.com",
            company="Acme Corp",
        )
        conn.commit()

    svc = EntityGraphService(ks)
    await svc.define_entity_type(type_key="client", label="Client", plural_label="Clients", is_hub=True)
    # Link root-A to Sarah Chen / Acme Corp so alias overlap ("acmecorp.com") triggers in turn_context!
    acme = await svc.resolve_record_entity(entity_type="client", display_name="Acme Corp", canonical_key="client:acme corp")
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            "INSERT OR IGNORE INTO entity_aliases (id, entity_id, alias, alias_normalized, origin) VALUES ('al-acme-dom', ?, 'acmecorp.com', 'acmecorp.com', 'system')",
            (acme["id"],),
        )
        conn.commit()
    ent_a_task = await svc.resolve_record_entity(entity_type="agent_task", source_record_id="root-A")
    await svc.link_entities(from_entity_id=ent_a_task["id"], to_entity_id=acme["id"], edge_type="belongs_to", origin="user", actor="user", broadcast=False, reindex=False)

    # Propose duplicate from item-B -> item-A and accept it
    dup_edge = await svc.link_entities(
        from_entity_id=ent_item_b["id"],
        to_entity_id=ent_item_a["id"],
        edge_type="duplicates",
        suggested=True,
        origin="agent_suggested",
        actor="agent",
        reason="Same Sarah SLA email",
        broadcast=False,
        reindex=False,
    )
    accepted = await svc.undo_or_review_edge(edge_id=dup_edge["id"], action="accept", actor="user")
    assert accepted is not None and accepted["state"] == "active"

    # Verify item-B was auto-dropped and root-B now has live shared_checklist_items pointing to item-A!
    with get_sync_connection(ks.db_path) as conn:
        b_row = conn.execute("SELECT status, done_basis FROM agent_checklist_items WHERE id = 'item-B'").fetchone()
        assert b_row["status"] == "dropped"
        assert "Q4 Acme Renewal" in b_row["done_basis"]

    # Add an incoming foreign annotation from root-B onto item-A
    await svc.annotate_foreign_work(
        from_root_task_id="root-B",
        target_entity_id=ent_item_a["id"],
        note="Sarah also asked for SOC2 attachment.",
        broadcast=False,
        reindex=False,
    )

    ctx_a = await svc.get_record_graph_context("agent_task", "root-A")
    assert any(ann["target_checklist_item_id"] == "item-A" and "SOC2" in ann["reason"] for ann in ctx_a["incoming_annotations"])
    assert "item-A" in ctx_a["shared_with_tasks"]
    assert ctx_a["shared_with_tasks"]["item-A"][0]["root_task_id"] == "root-B"

    ctx_b = await svc.get_record_graph_context("agent_task", "root-B")
    assert len(ctx_b["shared_checklist_items"]) == 1
    assert ctx_b["shared_checklist_items"][0]["item_id"] == "item-A"

    # Verify turn_context injects BOTH shared checklist item AND alias-matched overlap via acmecorp.com!
    prompt_block = await build_work_ledger_prompt_section(
        ks,
        root_task_id="root-B",
        user_prompt="Check anything from acmecorp.com before replying",
    )
    assert "Shared checklist items linked with other Basil sessions" in prompt_block
    assert "Send revised SLA redline to Sarah" in prompt_block
    assert "Q4 Acme Renewal" in prompt_block


@pytest.mark.asyncio
async def test_package5_graph_expansion_and_historical_relink(ks: SQLiteKnowledgeService):
    svc = EntityGraphService(ks)
    await svc.define_entity_type(type_key="client", label="Client", plural_label="Clients", is_hub=True)
    client = await svc.resolve_record_entity(entity_type="client", display_name="Helios Labs", origin="user", actor="user")
    task = await svc.resolve_record_entity(entity_type="agent_task", source_record_id="task-helios", display_name="Prepare Q1 deck")
    await svc.link_entities(from_entity_id=task["id"], to_entity_id=client["id"], edge_type="belongs_to", origin="user", actor="user", broadcast=False, reindex=False)

    with get_sync_connection(ks.db_path) as conn:
        expansion = expand_query_via_entity_graph(
            conn,
            query="Helios Labs status",
            source_kinds=["agent_task", "meeting"],
            limit=10,
        )
        assert "agent_task:task-helios" in expansion.ranked_document_ids
        assert "client: Helios Labs" in expansion.provenance_by_doc["agent_task:task-helios"]

        # Seed one finalized unlinked zettel entry and verify HistoricalGraphRelinker stamps graph_linked_at.
        zettel_store.ensure_graph_linked_column(conn)
        conn.execute(
            """
            INSERT INTO agent_tasks (id, root_task_id, timestamp, title, original_prompt, transcribed_prompt, status)
            VALUES ('task-hist-1', 'task-hist-1', '2026-12-01T10:00:00Z', 'Helios Billing Audit', 'Audit Helios', 'Audit Helios', 'completed')
            """
        )
        conn.execute(
            """
            INSERT INTO zettel_entries (
                id, source_kind, source_id, event_type, occurred_at, title,
                narrative, narrative_state, content_digest, materialized_at
            ) VALUES (
                'z-hist-1', 'agent_task', 'task-hist-1', 'task', '2026-12-01T10:00:00Z', 'Helios Billing Audit',
                'Completed Helios billing audit.', 'final', 'dig1', '2026-12-01T10:05:00Z'
            )
            """
        )
        conn.commit()
        assert zettel_store.count_unlinked_finalized(conn, source_kinds=["agent_task"]) == 1

    fake_outcome = SynthesisResult(
        narrative="Completed Helios billing audit.",
        model_name="test-model",
        graph_links=GraphLinkBundle(
            conceptual_links=[
                GraphEntityLinkProposal(
                    entity_type="client",
                    display_name="Helios Labs",
                    edge_type="belongs_to",
                    confidence=0.92,
                    reason="Billing audit for Helios Labs",
                )
            ]
        ),
    )
    relinker = HistoricalGraphRelinker()
    with (
        patch("api.dependencies.get_sqlite_knowledge_service", return_value=ks),
        patch("api.services.entity_graph.historical_relink.synthesize", new=AsyncMock(return_value=fake_outcome)),
    ):
        progress = await relinker.run_pass(max_records=10, batch_size=5)
        assert progress["processed"] == 1
        assert progress["linked"] == 1

    with get_sync_connection(ks.db_path) as conn:
        assert zettel_store.count_unlinked_finalized(conn, source_kinds=["agent_task"]) == 0


@pytest.mark.asyncio
async def test_smoothness_connector_canonicalization_contact_sanitization_and_conversation_relink(
    ks: SQLiteKnowledgeService,
):
    # 1. Connector-prefixed Gmail and blank-system gmail_thread converge onto one canonical key.
    k1 = normalize_external_canonical_key(source_system="Gmail - Baobab", ref_kind="gmail_thread", external_id="1a233132814e4e42")
    k2 = normalize_external_canonical_key(source_system="", ref_kind="gmail_thread", external_id="1a233132814e4e42")
    k3 = normalize_external_canonical_key(source_system="gmail_baobab", ref_kind="gmail_thread", external_id="1a233132814e4e42")
    k4 = normalize_external_canonical_key(source_system="gmail", ref_kind="thread", external_id="1a233132814e4e42")
    assert k1 == k2 == k3 == k4 == "gmail:thread:1a233132814e4e42"

    s1 = normalize_external_canonical_key(source_system="", ref_kind="speakeasy_request", external_id="REQ-2026-1057")
    s2 = normalize_external_canonical_key(source_system="Speakeasy", ref_kind="speakeasy_request", external_id="REQ-2026-1057")
    assert s1 == s2 == "speakeasy:request:REQ-2026-1057"

    # 2. Dirty multi-line pasted email headers & whitespace-around-@ sanitize cleanly.
    name, email = sanitize_contact_identity(
        "",
        "Steven Berkovitch <steven@bblawpllc.com> Date: Friday, Oct 24, 2025 Subject: Fwd: Violation",
    )
    assert name == "Steven Berkovitch"
    assert email == "steven@bblawpllc.com"
    assert extract_non_personal_domain("stratten @baobabpartners.com") == "baobabpartners.com"

    # 3. Legacy fractured external_record rows consolidate cleanly during backfill_active_work_ledger.
    with get_sync_connection(ks.db_path) as conn:
        conn.execute(
            """
            INSERT INTO graph_entities (id, entity_type, canonical_key, display_name, origin, last_actor, metadata_json)
            VALUES
              ('ext-legacy-1', 'external_record', 'gmail - baobab:gmail_thread:1a233132814e4e42', 'gmail - baobab:gmail_thread:1a233132814e4e42', 'system', 'system', '{}'),
              ('ext-legacy-2', 'external_record', 'external:gmail_thread:1a233132814e4e42', 'external:gmail_thread:1a233132814e4e42', 'system', 'system', '{}')
            """
        )
        counts = backfill_active_work_ledger(conn, limit=50)
        conn.commit()
        assert counts["external_records_reconciled"] == 2
        active = conn.execute(
            "SELECT id, canonical_key FROM graph_entities WHERE entity_type = 'external_record' AND status = 'active'"
        ).fetchall()
        assert len(active) == 1
        assert active[0]["canonical_key"] == "gmail:thread:1a233132814e4e42"

    # 4. propose_handoff_or_merge honors explicit from_entity_type='checklist_item' + from_record_id.
    with get_sync_connection(ks.db_path) as conn:
        _seed_task_and_checklist(
            conn,
            root_task_id="root-p1",
            task_title="Task P1",
            session_id="sess-p1",
            item_id="item-p1",
            item_title="Canonical item",
        )
        _seed_task_and_checklist(
            conn,
            root_task_id="root-p2",
            task_title="Task P2",
            session_id="sess-p2",
            item_id="item-p2",
            item_title="Duplicate item",
        )
        e1 = sync_checklist_item_in_tx(conn, item={"id": "item-p1", "title": "Canonical item", "status": "in_progress"}, session_id="sess-p1")
        e2 = sync_checklist_item_in_tx(conn, item={"id": "item-p2", "title": "Duplicate item", "status": "pending"}, session_id="sess-p2")
        conn.commit()

    svc = EntityGraphService(ks)
    prop = await svc.propose_handoff_or_merge(
        from_root_task_id="root-p2",
        from_entity_type="checklist_item",
        from_record_id="item-p2",
        target_entity_id=e1["id"],
        proposal_kind="merge",
        reason="Duplicate of Task P1 item",
    )
    assert prop["from_entity_id"] == e2["id"]
    assert prop["edge_type"] == "duplicates"


def test_backfill_fills_open_records_missing_from_graph_beyond_recent_limit(ks: SQLiteKnowledgeService):
    with get_sync_connection(ks.db_path) as conn:
        for idx in range(3):
            _seed_task_and_checklist(
                conn,
                root_task_id="task-gap",
                task_title="Gap Task",
                session_id="sess-gap",
                item_id=f"item-gap-{idx}",
                item_title=f"Waiting item {idx}",
                status="waiting_user",
            )
            conn.execute(
                "UPDATE agent_checklist_items SET updated_at = ? WHERE id = ?",
                (f"2026-12-0{idx + 1} 00:00:00", f"item-gap-{idx}"),
            )
        conn.execute(
            """
            INSERT INTO agent_tasks (id, root_task_id, timestamp, title, original_prompt, transcribed_prompt, status, latest_status)
            VALUES
                ('task-open-old', 'task-open-old', '2026-01-01T00:00:00Z', 'Old open task', 'Old open task', 'Old open task', 'needs_clarification', 'needs_clarification'),
                ('task-done-old', 'task-done-old', '2026-01-01T00:00:00Z', 'Old done task', 'Old done task', 'Old done task', 'completed', 'completed')
            """
        )
        conn.execute(
            "UPDATE agent_tasks SET updated_at = '2026-01-01 00:00:00', last_turn_timestamp = NULL WHERE id IN ('task-open-old', 'task-done-old')"
        )
        for record_id in ("item-gap-0", "item-gap-1", "item-gap-2"):
            conn.execute(
                "DELETE FROM graph_entities WHERE source_table = 'agent_checklist_items' AND source_record_id = ?",
                (record_id,),
            )
        conn.execute(
            "DELETE FROM graph_entities WHERE source_table = 'agent_tasks' AND source_record_id IN ('task-open-old', 'task-done-old')"
        )
        conn.commit()

        counts = backfill_active_work_ledger(conn, limit=1)
        conn.commit()

        assert counts["checklist_items"] == 3
        synced_items = conn.execute(
            """
            SELECT ge.source_record_id, ws.work_state, ws.waiting_on_user
            FROM graph_entities ge JOIN entity_work_state ws ON ws.entity_id = ge.id
            WHERE ge.source_table = 'agent_checklist_items'
            ORDER BY ge.source_record_id
            """
        ).fetchall()
        assert [r["source_record_id"] for r in synced_items] == ["item-gap-0", "item-gap-1", "item-gap-2"]
        assert all(r["work_state"] == "waiting_user" and r["waiting_on_user"] == 1 for r in synced_items)

        task_ids = {
            r["source_record_id"]
            for r in conn.execute("SELECT source_record_id FROM graph_entities WHERE source_table = 'agent_tasks'").fetchall()
        }
        assert "task-open-old" in task_ids
        assert "task-done-old" not in task_ids
        open_old_waiting = conn.execute(
            """
            SELECT ws.waiting_on_user FROM graph_entities ge JOIN entity_work_state ws ON ws.entity_id = ge.id
            WHERE ge.source_table = 'agent_tasks' AND ge.source_record_id = 'task-open-old'
            """
        ).fetchone()
        assert open_old_waiting["waiting_on_user"] == 1

        # An open task copied earlier with a stale waiting state is re-synced even outside the recent window.
        conn.execute(
            """
            UPDATE entity_work_state SET waiting_on_user = 0, work_state = 'in_progress'
            WHERE entity_id = (SELECT id FROM graph_entities WHERE source_table = 'agent_tasks' AND source_record_id = 'task-open-old')
            """
        )
        conn.commit()
        backfill_active_work_ledger(conn, limit=1)
        assert conn.execute(
            """
            SELECT ws.waiting_on_user FROM graph_entities ge JOIN entity_work_state ws ON ws.entity_id = ge.id
            WHERE ge.source_table = 'agent_tasks' AND ge.source_record_id = 'task-open-old'
            """
        ).fetchone()["waiting_on_user"] == 1

        # A second pass only refreshes the recent window because nothing is missing anymore.
        assert backfill_active_work_ledger(conn, limit=1)["checklist_items"] == 1


@pytest.mark.asyncio
async def test_view_query_hides_archived_task_records_and_reports_true_waiting_total(ks: SQLiteKnowledgeService):
    from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

    with get_sync_connection(ks.db_path) as conn:
        for task_key in ("live", "old"):
            for idx in range(3):
                item_id = f"item-{task_key}-{idx}"
                _seed_task_and_checklist(
                    conn,
                    root_task_id=f"task-{task_key}",
                    task_title=f"Task {task_key}",
                    session_id=f"sess-{task_key}",
                    item_id=item_id,
                    item_title=f"Waiting {task_key} {idx}",
                    status="waiting_user",
                )
                sync_checklist_item_in_tx(
                    conn,
                    item={"id": item_id, "title": f"Waiting {task_key} {idx}", "status": "waiting_user"},
                    session_id=f"sess-{task_key}",
                )
        conn.execute("UPDATE agent_tasks SET archived_at = '2026-12-01 00:00:00' WHERE id = 'task-old'")
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, timestamp, title, original_prompt, transcribed_prompt, status) VALUES ('task-clarify', 'task-clarify', '2026-12-15T00:00:00Z', 'Needs your answer', 'Needs your answer', 'Needs your answer', 'needs_clarification')"
        )
        sync_agent_task_in_tx(conn, root_task_id="task-clarify", title="Needs your answer", status="needs_clarification")
        conn.commit()

    engine = GraphViewQueryEngine(ks.db_path)
    paged = await engine.execute(
        GraphViewSpec(entity_types=["checklist_item"], waiting_on_user_only=True, limit=1, include_edges=True)
    )
    assert paged["stats"]["node_count"] == 1
    assert paged["stats"]["waiting_on_user_count"] == 1
    assert paged["stats"]["waiting_on_user_total"] == 3
    assert paged["stats"]["total_matching_count"] == 3
    assert paged["stats"]["hidden_archived_count"] == 3
    assert all(lk["display_name"] != "Task old" for lk in paged["nodes"][0]["links"])

    with_archived = await engine.execute(
        GraphViewSpec(entity_types=["checklist_item"], waiting_on_user_only=True, include_archived_tasks=True, limit=10)
    )
    assert with_archived["stats"]["waiting_on_user_total"] == 6
    assert with_archived["stats"]["hidden_archived_count"] == 0
    assert {n["source_record_id"] for n in with_archived["nodes"]} >= {"item-old-0", "item-live-0"}

    tasks = await engine.execute(GraphViewSpec(entity_types=["agent_task"], work_states=["waiting_user"], limit=10))
    clarify = [n for n in tasks["nodes"] if n["source_record_id"] == "task-clarify"]
    assert len(clarify) == 1 and clarify[0]["waiting_on_user"] is True



@pytest.mark.asyncio
async def test_view_query_hide_finished_keeps_open_work_and_untracked_context(ks: SQLiteKnowledgeService):
    from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

    with get_sync_connection(ks.db_path) as conn:
        for item_id, status in (("item-open", "pending"), ("item-done", "done"), ("item-dropped", "dropped"), ("item-wait", "waiting_user")):
            _seed_task_and_checklist(
                conn,
                root_task_id="task-trip",
                task_title="Trip",
                session_id="sess-trip",
                item_id=item_id,
                item_title=f"Item {item_id}",
                status=status,
            )
            sync_checklist_item_in_tx(
                conn,
                item={"id": item_id, "title": f"Item {item_id}", "status": status},
                session_id="sess-trip",
            )
        sync_agent_task_in_tx(conn, root_task_id="task-trip", title="Trip", status="in_progress")
        sync_contact_in_tx(conn, contact_id="contact-ana", name="Ana Lopez", email="ana@example.com")
        conn.commit()

    engine = GraphViewQueryEngine(ks.db_path)
    types = ["agent_task", "checklist_item", "contact"]

    def names(result):
        return {node["display_name"] for node in result["nodes"]}

    everything = await engine.execute(GraphViewSpec(entity_types=types, limit=50))
    assert {"Item item-open", "Item item-done", "Item item-dropped", "Item item-wait", "Trip", "Ana Lopez"} <= names(everything)

    hidden = await engine.execute(GraphViewSpec(entity_types=types, hide_finished=True, limit=50))
    assert names(hidden) >= {"Item item-open", "Item item-wait", "Trip", "Ana Lopez"}
    assert "Item item-done" not in names(hidden)
    assert "Item item-dropped" not in names(hidden)
    assert hidden["stats"]["total_matching_count"] == everything["stats"]["total_matching_count"] - 2

    # The strict states filter drops everything with no state, including the person.
    strict = await engine.execute(GraphViewSpec(entity_types=types, work_states=["open", "in_progress", "waiting_user"], limit=50))
    assert "Ana Lopez" not in names(strict)


@pytest.mark.asyncio
async def test_view_query_keeps_a_finished_or_stateless_focus_when_narrowing_by_state(ks: SQLiteKnowledgeService):
    from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

    with get_sync_connection(ks.db_path) as conn:
        _seed_task_and_checklist(
            conn, root_task_id="task-trip", task_title="Trip", session_id="sess-trip", item_id="item-done", item_title="Book hotel", status="done"
        )
        sync_checklist_item_in_tx(conn, item={"id": "item-done", "title": "Book hotel", "status": "done"}, session_id="sess-trip")
        sync_agent_task_in_tx(conn, root_task_id="task-trip", title="Trip", status="completed")
        conn.commit()
        trip_id = conn.execute(
            "SELECT id FROM graph_entities WHERE source_table = 'agent_tasks' AND source_record_id = 'task-trip'"
        ).fetchone()["id"]

    engine = GraphViewQueryEngine(ks.db_path)
    base = dict(entity_types=["agent_task", "checklist_item"], focus_entity_id=trip_id, max_hops=2, limit=50)

    for narrowing in ({"hide_finished": True}, {"work_states": ["open", "in_progress", "waiting_user"]}):
        scoped = await engine.execute(GraphViewSpec(**base, **narrowing))
        found = {node["display_name"] for node in scoped["nodes"]}
        # The finished focus itself stays, so the solar system is never empty; its finished item goes.
        assert "Trip" in found
        assert "Book hotel" not in found


@pytest.mark.asyncio
async def test_view_query_active_within_days_keeps_tasks_with_a_recent_turn_and_their_records(ks: SQLiteKnowledgeService):
    from datetime import datetime, timedelta, timezone

    from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

    def stamp(days_ago: float, *, iso: bool = False) -> str:
        moment = datetime.now(timezone.utc) - timedelta(days=days_ago)
        return moment.strftime("%Y-%m-%dT%H:%M:%SZ" if iso else "%Y-%m-%d %H:%M:%S")

    with get_sync_connection(ks.db_path) as conn:
        for key in ("recent", "stale"):
            _seed_task_and_checklist(
                conn, root_task_id=f"task-{key}", task_title=f"Task {key}", session_id=f"sess-{key}", item_id=f"item-{key}", item_title=f"Item {key}"
            )
            sync_checklist_item_in_tx(conn, item={"id": f"item-{key}", "title": f"Item {key}", "status": "pending"}, session_id=f"sess-{key}")
            sync_agent_task_in_tx(conn, root_task_id=f"task-{key}", title=f"Task {key}", status="in_progress")
        sync_contact_in_tx(conn, contact_id="contact-old", name="Old Contact")
        # Everything was just created, so age it all, then give one task a recent turn. The two tasks use different stored formats on purpose.
        conn.execute("UPDATE graph_entities SET updated_at = '2020-01-01 00:00:00'")
        conn.execute("UPDATE agent_tasks SET last_turn_timestamp = ? WHERE id = 'task-recent'", (stamp(1, iso=True),))
        conn.execute("UPDATE agent_tasks SET last_turn_timestamp = ? WHERE id = 'task-stale'", (stamp(9),))
        conn.commit()

    engine = GraphViewQueryEngine(ks.db_path)
    types = ["agent_task", "checklist_item", "contact"]

    def names(result):
        return {node["display_name"] for node in result["nodes"]}

    everything = await engine.execute(GraphViewSpec(entity_types=types, limit=50))
    assert {"Task recent", "Task stale", "Item recent", "Item stale", "Old Contact"} <= names(everything)

    four_days = await engine.execute(GraphViewSpec(entity_types=types, active_within_days=4, limit=50))
    assert names(four_days) == {"Task recent", "Item recent"}
    assert four_days["stats"]["total_matching_count"] == 2

    two_weeks = await engine.execute(GraphViewSpec(entity_types=types, active_within_days=14, limit=50))
    assert {"Task recent", "Task stale", "Item recent", "Item stale"} <= names(two_weeks)
    assert "Old Contact" not in names(two_weeks)

    # An item changed directly counts as active even though no turn ran.
    with get_sync_connection(ks.db_path) as conn:
        conn.execute("UPDATE graph_entities SET updated_at = ? WHERE display_name = 'Old Contact'", (stamp(0.5),))
        conn.commit()
    touched = await engine.execute(GraphViewSpec(entity_types=types, active_within_days=4, limit=50))
    assert "Old Contact" in names(touched)


def test_view_spec_rejects_a_non_positive_recency_window():
    from pydantic import ValidationError

    from api.services.entity_graph.view_query import GraphViewSpec

    for bad in (0, -3, 4000):
        with pytest.raises(ValidationError):
            GraphViewSpec(entity_types=["agent_task"], active_within_days=bad)
    assert GraphViewSpec(entity_types=["agent_task"], active_within_days=0.5).active_within_days == 0.5


def test_deleted_task_never_comes_back_as_a_live_map_node(ks: SQLiteKnowledgeService):
    from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.repository import (
        upsert_entity_locked,
        upsert_work_state_locked,
    )

    missing_task_id = "63EBB94F-DCD6-4437-8AA0-D3A7BE3E6313"
    with get_sync_connection(ks.db_path) as conn:
        todo = sync_todo_item_in_tx(conn, todo_row={"id": "todo-follow-up", "title": "Basil follow-up display test", "status": "pending"})
        assert todo is not None
        # A To-Do whose source task was deleted must not recreate that task as an in-progress node.
        target = sync_todo_source_in_tx(
            conn,
            todo_entity_id=todo["id"],
            source_kind="agent_task_tool",
            source_id=f"{missing_task_id}:call_1",
            label="State the current time right now.",
        )
        assert target is None
        assert conn.execute(
            "SELECT COUNT(*) FROM graph_entities WHERE source_table = 'agent_tasks' AND source_record_id = ?", (missing_task_id,)
        ).fetchone()[0] == 0

        # A node already left behind by the earlier behavior is removed on the next reconcile, with its edges and work state.
        phantom = upsert_entity_locked(
            conn,
            entity_type="agent_task",
            display_name="State the current time right now.",
            source_table="agent_tasks",
            source_record_id=missing_task_id,
        )
        upsert_work_state_locked(conn, entity_id=phantom["id"], work_state="in_progress", waiting_on_user=False, owner_session_id=missing_task_id)
        conn.execute(
            "INSERT INTO graph_edges (id, from_entity_id, to_entity_id, edge_type, role, origin, last_actor) VALUES ('edge-phantom', ?, ?, 'derived_from', 'agent_task_tool', 'system', 'system')",
            (todo["id"], phantom["id"]),
        )
        _seed_task_and_checklist(
            conn, root_task_id="task-live", task_title="Live task", session_id="sess-live", item_id="item-live", item_title="Live item"
        )
        sync_agent_task_in_tx(conn, root_task_id="task-live", title="Live task", status="in_progress")
        # A chain whose root row is missing but whose later turn survives is still real work.
        headless = upsert_entity_locked(
            conn, entity_type="agent_task", display_name="Headless chain", source_table="agent_tasks", source_record_id="root-headless"
        )
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, timestamp, title, original_prompt, transcribed_prompt, status) VALUES ('turn-2', 'root-headless', '2026-12-15T00:00:00Z', 'Turn 2', 'Turn 2', 'Turn 2', 'completed')"
        )

        counts = backfill_active_work_ledger(conn, limit=50)
        conn.commit()

        assert counts["orphaned_agent_tasks_removed"] == 1
        assert conn.execute("SELECT COUNT(*) FROM graph_entities WHERE id = ?", (phantom["id"],)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM entity_work_state WHERE entity_id = ?", (phantom["id"],)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM graph_edges WHERE id = 'edge-phantom'").fetchone()[0] == 0
        assert conn.execute(
            "SELECT COUNT(*) FROM graph_entities WHERE source_table = 'agent_tasks' AND source_record_id = 'task-live'"
        ).fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM graph_entities WHERE id = ?", (todo["id"],)).fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM graph_entities WHERE id = ?", (headless["id"],)).fetchone()[0] == 1
