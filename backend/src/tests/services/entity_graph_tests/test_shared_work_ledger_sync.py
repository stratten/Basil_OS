"""Tests for synchronous checklist/To-Do/meeting sync hooks, cross-session external anchor overlap detection, passive annotations, and FTS enrichment."""

from __future__ import annotations

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.services.entity_graph.service import EntityGraphService


@pytest.mark.asyncio
async def test_cross_session_overlap_detection_and_passive_annotation(tmp_path):
    db_path = str(tmp_path / "basil_sync.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    service = EntityGraphService(ks)

    with get_sync_connection(db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, timestamp) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("session-a", "session-a", "Handle Acme thread", "Handle Acme thread", "Handle Acme thread", "in_progress"),
        )
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, timestamp) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("session-b", "session-b", "Follow up on Acme", "Follow up on Acme", "Follow up on Acme", "in_progress"),
        )
        conn.commit()

    session_a = await ks.agent_work_session_repository.get_or_create_root_session(
        root_task_id="session-a", goal="Handle Acme thread", collection_type="agent_work", agent_task_id="session-a"
    )

    # Session A creates a checklist item touching Gmail thread 999.
    res = await ks.agent_checklist_repository.add_item(
        session_id=session_a["id"],
        title="Reply to Acme invoice thread",
        status="waiting_user",
        refs=[
            {
                "role": "subject",
                "ref_kind": "thread",
                "source_system": "gmail",
                "external_id": "thread-999",
                "label": "Re: Acme Invoice #42",
            }
        ],
    )
    assert res["created"] is True
    item_a = res["item"]
    original_revision = item_a["revision"]

    # Session B discovers Session A's open work via the shared Gmail external anchor.
    related = await service.find_related_work(
        external_refs=[{"source_system": "gmail", "ref_kind": "thread", "external_id": "thread-999"}],
        exclude_session_id="session-b",
    )
    assert len(related["matched_anchors"]) == 1
    assert any(w["source_record_id"] == item_a["id"] and w["waiting_on_user"] is True for w in related["related_work"])

    # Session B attaches a passive annotation without mutating Session A's checklist item status or revision.
    target_work = next(w for w in related["related_work"] if w["source_record_id"] == item_a["id"])
    ann = await service.annotate_foreign_work(
        from_root_task_id="session-b",
        target_entity_id=target_work["id"],
        note="Checked billing ledger; amount matches contract.",
    )
    assert ann["edge_type"] == "annotates"
    items_after = await ks.agent_checklist_repository.list_items(session_a["id"])
    assert items_after[0]["revision"] == original_revision
    assert items_after[0]["status"] == "waiting_user"


@pytest.mark.asyncio
async def test_fts_search_indexes_linked_conceptual_entity_and_attributes(tmp_path):
    db_path = str(tmp_path / "basil_fts.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    service = EntityGraphService(ks)

    with get_sync_connection(db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, timestamp) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("root-fts-1", "root-fts-1", "Prepare quarterly review", "Prepare quarterly review", "Quarterly review", "completed"),
        )
        conn.commit()

    await service.define_entity_type(type_key="account", label="Account", plural_label="Accounts", is_hub=True)
    task_ent = await service.resolve_record_entity(entity_type="agent_task", source_record_id="root-fts-1")
    client_ent = await service.resolve_record_entity(entity_type="account", display_name="Helios BioLabs")
    await service.link_entities(
        from_entity_id=task_ent["id"],
        to_entity_id=client_ent["id"],
        edge_type="belongs_to",
        role="account",
    )
    await service.set_entity_attribute(entity_id=task_ent["id"], attr_key="severity", value="critical")

    with get_sync_connection(db_path) as conn:
        row = conn.execute(
            "SELECT content FROM agent_task_search_fts WHERE root_task_id = ?",
            ("root-fts-1",),
        ).fetchone()
        assert row is not None
        assert "Helios BioLabs" in row["content"]
        assert "severity critical" in row["content"]


@pytest.mark.asyncio
async def test_task_graph_context_excludes_self_owned_checklist_edges(tmp_path):
    db_path = str(tmp_path / "basil_self_filter.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    service = EntityGraphService(ks)

    with get_sync_connection(db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, timestamp) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("root-solo", "root-solo", "Local image generation setup", "Local image generation setup", "Local Image Generation Setup", "in_progress"),
        )
        conn.commit()

    session = await ks.agent_work_session_repository.get_or_create_root_session(
        root_task_id="root-solo", goal="Local image generation setup", collection_type="agent_work", agent_task_id="root-solo"
    )
    for idx in range(5):
        await ks.agent_checklist_repository.add_item(
            session_id=session["id"],
            title=f"Checklist step {idx + 1}",
            status="pending",
        )

    ctx = await service.get_task_graph_context("root-solo")
    assert ctx["neighborhood"]["edges"] == []
    assert ctx["neighborhood"]["neighbors"] == {}
    assert ctx["related_work"] == []


@pytest.mark.asyncio
async def test_passive_work_ledger_prompt_section_and_auto_task_sync(tmp_path):
    from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations.root_summary import (
        recompute_root_summary,
    )
    from api.services.entity_graph.turn_context import build_work_ledger_prompt_section

    db_path = str(tmp_path / "basil_passive.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    service = EntityGraphService(ks)

    with get_sync_connection(db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, timestamp) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("root-a", "root-a", "Migrate Mercury billing webhooks", "Migrate Mercury billing webhooks", "Migrate Mercury billing webhooks", "processing"),
        )
        recompute_root_summary(conn, "root-a")
        conn.commit()

    # Automatic in-tx sync via recompute_root_summary creates the graph entity without manual backfill.
    ent_a = await ks.entity_graph_repository.find_by_source("agent_tasks", "root-a")
    assert ent_a is not None
    assert ent_a["display_name"] == "Migrate Mercury billing webhooks"

    # Unrelated prompt produces zero tokens (empty string).
    unrelated = await build_work_ledger_prompt_section(
        ks,
        root_task_id="root-b",
        user_prompt="Book dentist appointment for Tuesday",
    )
    assert unrelated == ""

    # Overlapping prompt referencing Mercury billing webhooks surfaces root-a automatically.
    overlapping = await build_work_ledger_prompt_section(
        ks,
        root_task_id="root-b",
        user_prompt="Check status of the Mercury billing webhooks rollout",
    )
    assert "Migrate Mercury billing webhooks" in overlapping
    assert "work_ledger" in overlapping
    assert "find_related_work" in overlapping

    # A task never sees itself as a foreign overlap.
    self_only = await build_work_ledger_prompt_section(
        ks,
        root_task_id="root-a",
        user_prompt="Continue Mercury billing webhooks migration",
    )
    assert self_only == ""

    # Conceptual entity match also surfaces active work in other sessions.
    await service.define_entity_type(type_key="project", label="Project", plural_label="Projects", is_hub=True)
    proj = await service.resolve_record_entity(entity_type="project", display_name="Apollo Gateway")
    await service.link_entities(from_entity_id=ent_a["id"], to_entity_id=proj["id"], edge_type="belongs_to", role="project")
    concept_hit = await build_work_ledger_prompt_section(
        ks,
        root_task_id="root-c",
        user_prompt="Draft rollout notes for Apollo Gateway",
    )
    assert "Migrate Mercury billing webhooks" in concept_hit
    assert "Apollo Gateway" in concept_hit


@pytest.mark.asyncio
async def test_task_graph_context_finds_two_hop_shared_anchors_without_self_items(tmp_path):
    """Tasks whose checklist items touch a shared external_record surface each other in related_work while excluding self-owned checklist items."""
    from api.services.entity_graph.sync import sync_checklist_item_in_tx
    from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

    ks = SQLiteKnowledgeService(db_path=str(tmp_path / "shared_two_hop.db"))
    service = EntityGraphService(ks)
    with get_sync_connection(ks.db_path) as conn:
        for task_id, title in (("root-alpha", "Inbox Triage Run A"), ("root-beta", "Inbox Triage Run B")):
            conn.execute(
                "INSERT INTO agent_tasks (id, root_task_id, timestamp, title, original_prompt, transcribed_prompt, status) VALUES (?, ?, '2026-12-15T00:00:00Z', ?, ?, ?, 'in_progress')",
                (task_id, task_id, title, title, title),
            )
        conn.commit()

    await service.resolve_record_entity(entity_type="agent_task", source_record_id="root-alpha", display_name="Inbox Triage Run A")
    await service.resolve_record_entity(entity_type="agent_task", source_record_id="root-beta", display_name="Inbox Triage Run B")
    shared_anchor = await service.resolve_record_entity(
        entity_type="external_record",
        canonical_key="gmail:gmail_thread:thread-shared-99",
        display_name="gmail_thread:thread-shared-99",
    )

    ci_ids: Dict[str, str] = {}
    with get_sync_connection(ks.db_path) as conn:
        ci_a = sync_checklist_item_in_tx(
            conn,
            item={"id": "ci-alpha", "title": "Reply to Scott Rumberg billing thread", "status": "waiting_user"},
            session_id="root-alpha",
        )
        ci_b = sync_checklist_item_in_tx(
            conn,
            item={"id": "ci-beta", "title": "Follow up on Scott Rumberg billing issue", "status": "pending"},
            session_id="root-beta",
        )
        assert ci_a is not None and ci_b is not None
        ci_ids["a"] = ci_a["id"]
        ci_ids["b"] = ci_b["id"]
        conn.commit()

    await service.link_entities(
        from_entity_id=ci_ids["a"],
        to_entity_id=shared_anchor["id"],
        edge_type="touches",
        origin="system",
        actor="system",
    )
    await service.link_entities(
        from_entity_id=ci_ids["b"],
        to_entity_id=shared_anchor["id"],
        edge_type="touches",
        origin="system",
        actor="system",
    )

    ctx = await service.get_task_graph_context("root-alpha")
    assert ctx["neighborhood"]["edges"] == []
    related_source_ids = {item["source_record_id"] for item in ctx["related_work"]}
    assert "ci-beta" in related_source_ids
    assert "ci-alpha" not in related_source_ids
    assert "root-alpha" not in related_source_ids

    # GraphViewQueryEngine also attaches clickable neighbor link summaries and total_matching_count.
    engine = GraphViewQueryEngine(ks.db_path)
    view = await engine.execute(
        GraphViewSpec(
            title="Open Work",
            entity_types=["checklist_item"],
            work_states=["open", "waiting_user"],
            include_edges=True,
            limit=1,
        )
    )
    assert view["stats"]["node_count"] == 1
    assert view["stats"]["total_matching_count"] == 2
    node_links = view["nodes"][0]["links"]
    link_types = {lk["entity_type"] for lk in node_links}
    assert "agent_task" in link_types
    assert "external_record" in link_types


@pytest.mark.asyncio
async def test_meeting_in_tx_sync_deduplicates_session_siblings_and_archives_on_remove(tmp_path, monkeypatch):
    import json
    from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.meetings.transcript_search_repository import (
        MeetingSearchDocument,
    )
    from api.routes.meetings.meeting_grouping import resolve_representative_meeting_id
    from api.services.meetings import meeting_search_indexer

    monkeypatch.setenv("HOME", str(tmp_path))
    db_path = str(tmp_path / "basil_meetings.db")
    ks = SQLiteKnowledgeService(db_path=db_path)

    # Create a dual-track session (Microphone + System Audio) sharing session_id.
    for mid, source, start in (
        ("m-mic", "Microphone", "2026-12-14T10:00:00Z"),
        ("m-sys", "System Audio", "2026-12-14T10:00:01Z"),
    ):
        mdir = tmp_path / ".basil" / "meetings" / mid
        mdir.mkdir(parents=True, exist_ok=True)
        (mdir / "metadata.json").write_text(
            json.dumps(
                {
                    "id": mid,
                    "session_id": "sess-call-1",
                    "name": f"Acme Quarterly Sync - {source}",
                    "purpose": "Review Q4 roadmap",
                    "participants": ["Alice", "Bob"],
                    "audio_source": source,
                    "start_time": start,
                    "end_time": "2026-12-14T10:30:00Z",
                    "duration_seconds": 1800.0,
                }
            )
        )
        (mdir / "transcript.json").write_text(
            json.dumps({"meeting_id": mid, "segments": [{"start": 0.0, "end": 2.0, "text": "Discussing Acme launch."}]})
        )

    assert resolve_representative_meeting_id("m-sys") == "m-mic"
    assert resolve_representative_meeting_id("m-mic") == "m-mic"

    monkeypatch.setattr(meeting_search_indexer, "_repository", lambda: ks.meeting_transcript_search_repository)
    # Seed a legacy stray sibling node first to verify reindexing collapses and archives it.
    ks.meeting_transcript_search_repository.reindex_meeting(
        "m-sys",
        MeetingSearchDocument(name="Acme Quarterly Sync", purpose="Review Q4 roadmap", transcript="Discussing Acme launch."),
    )
    meeting_search_indexer.reindex("m-sys")
    meeting_search_indexer.reindex("m-mic")

    with get_sync_connection(db_path) as conn:
        active_meetings = conn.execute(
            "SELECT source_record_id, display_name, status FROM graph_entities WHERE source_table = 'meetings'"
        ).fetchall()
    by_id = {row["source_record_id"]: dict(row) for row in active_meetings}
    assert by_id["m-mic"]["status"] == "active"
    assert by_id["m-mic"]["display_name"] == "Acme Quarterly Sync"
    assert by_id["m-sys"]["status"] == "archived"

    # Deleting the meeting archives its canonical node in the same SQLite transaction.
    meeting_search_indexer.remove("m-mic")
    with get_sync_connection(db_path) as conn:
        row = conn.execute(
            "SELECT status FROM graph_entities WHERE source_table = 'meetings' AND source_record_id = 'm-mic'"
        ).fetchone()
    assert row is not None and row["status"] == "archived"
