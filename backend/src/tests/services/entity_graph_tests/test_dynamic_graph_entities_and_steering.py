"""Comprehensive unit tests for dynamic entity types, contact unification, relational subgraphs, three-tier freshness, work_ledger extensions, and generic agent execution options."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
    EntityGraphError,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.schema_management.entity_graph_schema import (
    migrate_entity_graph_tables,
)
from api.services.agent_processing.lifecycle.execution_graph.execution_options import (
    build_surface_context_prompt_section,
    decide_surface_steering_escalation,
    promote_ephemeral_task_sync,
    prune_expired_ephemeral_tasks_sync,
)
from api.services.agent_processing.tools.internal_basil_tools.work_ledger_tool import (
    _work_ledger_impl,
)


async def execute_work_ledger_action(**kwargs):
    return json.loads(await _work_ledger_impl(**kwargs))
from api.services.entity_graph.service import EntityGraphService
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec


@pytest.mark.asyncio
async def test_legacy_contact_relationships_migration_drops_table_and_preserves_custom_attributes(tmp_path):
    """Pre-existing contact_relationships rows migrate idempotently into graph_entities(contact) and support custom attributes like birthplace."""
    db_path = str(tmp_path / "legacy_contacts.db")
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    conn.executescript(
        """
        CREATE TABLE contact_relationships (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            contact_email TEXT,
            contact_name TEXT,
            relationship_type TEXT,
            company TEXT,
            job_title TEXT,
            interaction_count INTEGER DEFAULT 1,
            typical_formality REAL,
            typical_tone TEXT,
            notes TEXT,
            last_interaction TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        INSERT INTO contact_relationships
            (id, user_id, contact_email, contact_name, relationship_type, company, job_title, interaction_count, typical_formality, typical_tone, notes)
        VALUES
            ('legacy-c-1', 'default_user', 'miriam@cloudfirst.example', 'Miriam Alvarez', 'colleague', 'Cloud First', 'VP Operations', 7, 0.4, 'warm', 'Met at summit');
        """
    )
    conn.commit()
    migrate_entity_graph_tables(conn)
    # Re-run to verify idempotency after drop.
    migrate_entity_graph_tables(conn)

    # contact_relationships table must be gone.
    tbl = conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='contact_relationships'").fetchone()
    assert tbl is None

    # Contact entity and its attributes exist in graph_entities/entity_attributes.
    ent = conn.execute("SELECT * FROM graph_entities WHERE entity_type = 'contact' AND display_name = 'Miriam Alvarez'").fetchone()
    assert ent is not None
    attrs = {
        r["attr_key"]: r["text_value"] if r["text_value"] is not None else r["num_value"]
        for r in conn.execute("SELECT attr_key, text_value, num_value FROM entity_attributes WHERE entity_id = ?", (ent["id"],)).fetchall()
    }
    assert attrs["email"] == "miriam@cloudfirst.example"
    assert attrs["company"] == "Cloud First"
    conn.close()

    # ContactsManager facade reads the migrated contact seamlessly AND custom attributes can be added to contacts!
    from api.core.knowledge.personalization.contacts_manager import ContactsManager

    ks = SQLiteKnowledgeService(db_path=db_path)
    contacts_mgr = ContactsManager(db_path)
    contact = await contacts_mgr.get_contact_by_email("miriam@cloudfirst.example", user_id="default_user")
    assert contact is not None
    assert contact.contact_name == "Miriam Alvarez"
    assert contact.contact_company == "Cloud First"
    assert contact.contact_email == "miriam@cloudfirst.example"

    await ks.entity_graph_repository.define_attribute(
        key="birthplace",
        label="Birthplace",
        value_type="text",
        entity_type="contact",
    )
    await ks.entity_graph_repository.set_attribute(
        entity_id=contact.id,
        attr_key="birthplace",
        value="Lisbon, Portugal",
        origin="user",
        actor="user",
    )
    neighborhood = await ks.entity_graph_repository.get_entity_neighborhood(contact.id)
    loaded_attrs = neighborhood["attributes"]
    assert any(a["attr_key"] == "birthplace" and a["value"] == "Lisbon, Portugal" for a in loaded_attrs)


@pytest.mark.asyncio
async def test_type_scoped_attributes_do_not_collide_and_legacy_client_preserved(tmp_path):
    """account.status and deal.status coexist with separate enums; agents must declare attributes before writing; pre-existing client rows auto-register."""
    db_path = str(tmp_path / "scoped_attrs.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    repo = ks.entity_graph_repository

    await repo.define_entity_type(type_key="account", label="Account", plural_label="Accounts", is_hub=True)
    await repo.define_entity_type(type_key="deal", label="Deal", plural_label="Deals", is_hub=True)

    await repo.define_attribute(
        key="status",
        label="Account Status",
        value_type="enum",
        enum_values=["prospect", "active", "churned"],
        entity_type="account",
    )
    await repo.define_attribute(
        key="status",
        label="Deal Stage",
        value_type="enum",
        enum_values=["discovery", "proposal", "closed_won"],
        entity_type="deal",
    )

    acc = await repo.upsert_entity(entity_type="account", display_name="Cloud First")
    deal = await repo.upsert_entity(entity_type="deal", display_name="Cloud First Expansion")

    await repo.set_attribute(entity_id=acc["id"], attr_key="status", value="active", origin="agent_auto", actor="agent")
    await repo.set_attribute(entity_id=deal["id"], attr_key="status", value="proposal", origin="agent_auto", actor="agent")

    # Wrong enum for account.status must fail validation.
    with pytest.raises(EntityGraphError):
        await repo.set_attribute(entity_id=acc["id"], attr_key="status", value="closed_won", origin="agent_auto", actor="agent")

    # Undeclared custom attribute written by agent must fail until defined.
    with pytest.raises(EntityGraphError):
        await repo.set_attribute(entity_id=acc["id"], attr_key="undeclared_score", value=99, origin="agent_auto", actor="agent")

    # Legacy pre-existing 'client' rows auto-register on migration without breaking old DBs.
    with get_sync_connection(db_path) as conn:
        conn.execute(
            "INSERT INTO graph_entities (id, entity_type, display_name, canonical_key, status) VALUES ('leg-cl-1', 'client', 'Legacy Co', 'client:legacy co', 'active')"
        )
        conn.commit()
        migrate_entity_graph_tables(conn)
        row = conn.execute("SELECT type_key, is_hub FROM entity_type_definitions WHERE type_key = 'client'").fetchone()
        assert row is not None and row["is_hub"] == 1


@pytest.mark.asyncio
async def test_focal_subgraph_intersection_three_tier_freshness_and_work_ledger_actions(tmp_path, monkeypatch):
    """Verify multi-entity relational links, focus_entity_id + filter_linked_entity_ids intersection, external non-Zettel projection, steer_view WS, and three-tier freshness."""
    db_path = str(tmp_path / "constellation_freshness.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: ks)

    broadcasted = []

    async def _fake_broadcast(self, message_data):
        broadcasted.append((message_data.get("type") or message_data.get("event_type"), message_data))

    monkeypatch.setattr(
        "api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster.AgentTaskEventBroadcaster.broadcast",
        _fake_broadcast,
    )

    # 1. Agent defines custom types & attributes via work_ledger tool.
    r1 = await execute_work_ledger_action(action="define_entity_type", type_key="account", label="Account", plural_label="Accounts", is_hub=True)
    assert r1["success"] is True
    r2 = await execute_work_ledger_action(action="define_entity_type", type_key="project", label="Project", plural_label="Projects", is_hub=True)
    assert r2["success"] is True
    await execute_work_ledger_action(action="define_attribute", entity_type="account", attr_key="arr", label="ARR", value_type="number")

    service = EntityGraphService(ks)
    cf = await service.resolve_record_entity(entity_type="account", display_name="Cloud First")
    await service.set_entity_attribute(entity_id=cf["id"], attr_key="arr", value=250000, origin="agent_auto", actor="agent")
    p1 = await service.resolve_record_entity(entity_type="project", display_name="Cloud First Data Migration")
    p2 = await service.resolve_record_entity(entity_type="project", display_name="Unrelated Internal Tool")
    miriam = await service.resolve_record_entity(entity_type="contact", display_name="Miriam Alvarez")
    await service.link_entities(from_entity_id=p1["id"], to_entity_id=cf["id"], edge_type="belongs_to")
    await service.link_entities(from_entity_id=p1["id"], to_entity_id=miriam["id"], edge_type="relates_to")

    # 2. Focal subgraph + linked-entity intersection ("Cloud First projects involving Miriam").
    engine = GraphViewQueryEngine(db_path)
    inter = await engine.execute(
        GraphViewSpec(
            title="Cloud First x Miriam",
            layout="table",
            entity_types=["project"],
            focus_entity_id=cf["id"],
            max_hops=2,
            filter_linked_entity_ids=[miriam["id"]],
            filter_linked_max_hops=1,
            columns=["links:account", "links:contact"],
        )
    )
    assert [n["display_name"] for n in inter["nodes"]] == ["Cloud First Data Migration"]
    assert inter["freshness"]["tier"] == "live_local"
    assert inter["freshness"]["is_stale"] is False
    assert inter["freshness"]["needs_sweep_offer"] is False

    # 3. External record upsert (graph-only, NEVER Zettel) + staleness detection.
    old_sync = (datetime.now(timezone.utc) - timedelta(hours=72)).isoformat()
    ext_res = await execute_work_ledger_action(
        action="upsert_external_record",
        external_records=[
            {
                "source_system": "salesforce",
                "ref_kind": "opportunity",
                "external_id": "opp-101",
                "display_name": "Cloud First Q1 Renewal",
                "open_url": "https://example.salesforce.com/opp-101",
                "synced_at": old_sync,
            }
        ],
    )
    assert ext_res["success"] is True
    ext_id = ext_res["records"][0]["entity"]["id"]
    await service.link_entities(from_entity_id=ext_id, to_entity_id=cf["id"], edge_type="belongs_to")

    # Verify external_record NEVER created a Zettel entry.
    with get_sync_connection(db_path) as conn:
        z_count = conn.execute("SELECT COUNT(*) FROM zettel_entries").fetchone()[0]
    assert z_count == 0

    # Save an external-backed view and verify tier='external' + is_stale=True.
    saved_ext = await execute_work_ledger_action(
        action="save_view",
        view_name="Cloud First External Tracker",
        view_spec={
            "title": "Cloud First External Tracker",
            "layout": "table",
            "entity_types": ["external_record", "account"],
            "focus_entity_id": cf["id"],
            "max_hops": 2,
        },
        refresh_kind="external_sync",
        refresh_recipe={"prompt": "Refresh Salesforce opportunities for Cloud First"},
        stale_after_hours=24,
    )
    assert saved_ext["success"] is True
    assert saved_ext["deep_link"].startswith("basil://pensieve/view/")
    ext_view_id = saved_ext["view"]["id"]

    ext_query = await engine.execute(
        GraphViewSpec(
            title="Cloud First External Tracker",
            entity_types=["external_record", "account"],
            focus_entity_id=cf["id"],
            max_hops=2,
            saved_view_id=ext_view_id,
        )
    )
    assert ext_query["freshness"]["tier"] == "external"
    assert ext_query["freshness"]["is_stale"] is True
    assert ext_query["freshness"]["stale_count"] == 1

    # 4. Local-derived view: quiet when nothing newer arrived, offers sweep when newer local record exists.
    saved_local = await service.save_view(
        name="Cloud First Local",
        spec={"title": "Cloud First Local", "entity_types": ["project"], "focus_entity_id": cf["id"], "max_hops": 2},
        refresh_kind="local_derived",
        refresh_recipe={"prompt": "Sweep local meetings and tasks for Cloud First"},
    )
    local_quiet = await engine.execute(
        GraphViewSpec(
            title="Cloud First Local",
            entity_types=["project"],
            focus_entity_id=cf["id"],
            max_hops=2,
            saved_view_id=saved_local["id"],
        )
    )
    assert local_quiet["freshness"]["tier"] == "local_derived"
    assert local_quiet["freshness"]["needs_sweep_offer"] is False

    # Backdate last_refreshed_at so a newly updated local meeting looks newer.
    older_ts = (datetime.now(timezone.utc) - timedelta(hours=5)).strftime("%Y-%m-%d %H:%M:%S")
    with get_sync_connection(db_path) as conn:
        conn.execute("UPDATE graph_saved_views SET last_refreshed_at = ? WHERE id = ?", (older_ts, saved_local["id"]))
        conn.commit()
    await service.resolve_record_entity(entity_type="meeting", source_record_id="mtg-new-1", display_name="Cloud First Sync")
    local_sweep = await engine.execute(
        GraphViewSpec(
            title="Cloud First Local",
            entity_types=["project"],
            focus_entity_id=cf["id"],
            max_hops=2,
            saved_view_id=saved_local["id"],
        )
    )
    assert local_sweep["freshness"]["tier"] == "local_derived"
    assert local_sweep["freshness"]["needs_sweep_offer"] is True
    assert local_sweep["freshness"]["newer_local_changes_count"] >= 1

    # 5. steer_view emits graph_view_steered WS event with matching surface_instance_id.
    steered = await execute_work_ledger_action(
        action="steer_view",
        surface_instance_id="gl_test123",
        note="Focused on Cloud First projects involving Miriam.",
        view_spec={
            "title": "Cloud First x Miriam",
            "layout": "table",
            "entity_types": ["project"],
            "focus_entity_id": cf["id"],
            "filter_linked_entity_ids": [miriam["id"]],
        },
    )
    assert steered["success"] is True
    assert any(ev == "graph_view_steered" and payload["surface_instance_id"] == "gl_test123" for ev, payload in broadcasted)


@pytest.mark.asyncio
async def test_execution_options_fast_path_reengagement_promotion_and_pruning(tmp_path):
    """Verify model-driven escalation judgment, routing, surface context prompt section, ephemeral promotion, Tasks exclusion, and 24h pruning."""
    from unittest.mock import AsyncMock, patch
    from api.services.agent_processing.lifecycle.execution_graph.agent_graph_runtime import (
        route_after_create_tools,
    )
    from api.services.agent_processing.lifecycle.execution_graph.agent_progress_system import (
        PlanningState,
    )

    gl_ctx = {
        "surface": "pensieve",
        "surface_instance_id": "gl_abc",
        "current_spec": {"title": "All Open Work", "layout": "constellation_3d"},
        "recent_turns": [{"prompt": "show Cloud First items", "reply": "Filtered view."}],
    }

    # Missing context or missing model must always fail safe to escalate=True.
    assert (await decide_surface_steering_escalation(object(), "only show open items", None)).escalate is True
    assert (await decide_surface_steering_escalation(None, "only show open items", gl_ctx)).escalate is True

    # Model decides False for pure read-only view steering, receiving full surface context + recent turns.
    captured_messages = []

    async def _fake_model_false(_model, messages, **_kwargs):
        captured_messages.append(messages)
        return '{"escalate": false, "reason": "Pure read-only filter on existing Pensieve view."}'

    with patch(
        "api.services.agent_processing.lifecycle.execution_graph.agent_model_caller.call_agent_model_with_messages",
        side_effect=_fake_model_false,
    ):
        decision = await decide_surface_steering_escalation(object(), "only show open items", gl_ctx)
    assert decision.escalate is False
    assert "Pure read-only" in decision.reason
    assert "All Open Work" in captured_messages[0][1]["content"]
    assert "show Cloud First items" in captured_messages[0][1]["content"]

    # Model decides True when intent requires discovery, creation, linking, or external systems.
    with patch(
        "api.services.agent_processing.lifecycle.execution_graph.agent_model_caller.call_agent_model_with_messages",
        new=AsyncMock(return_value='{"escalate": true, "reason": "Needs entity creation and historical linking."}'),
    ):
        esc_decision = await decide_surface_steering_escalation(
            object(),
            "show me a graph of everything related to Cloud First",
            gl_ctx,
        )
    assert esc_decision.escalate is True

    # Malformed JSON or non-boolean escalate fails safe to escalate=True.
    for bad_reply in ["not json at all", '{"escalate": "no", "reason": "invalid type"}', '{"reason": "missing flag"}']:
        with patch(
            "api.services.agent_processing.lifecycle.execution_graph.agent_model_caller.call_agent_model_with_messages",
            new=AsyncMock(return_value=bad_reply),
        ):
            assert (await decide_surface_steering_escalation(object(), "switch to table", gl_ctx)).escalate is True

    # Routing honors model judgment strictly and fails safe if escalation was not evaluated.
    base_opts = {
        "skip_skill_check": True,
        "skip_standing_rules": True,
        "ephemeral_if_read_only": True,
        "surface_context": gl_ctx,
    }
    unevaluated_state = PlanningState(user_agent_task="only open", context={"execution_options": base_opts})
    assert route_after_create_tools(unevaluated_state) == "consider_skills"

    steering_state = PlanningState(
        user_agent_task="only open",
        context={"execution_options": base_opts, "surface_escalation_evaluated": True},
    )
    assert route_after_create_tools(steering_state) == "execute_todos_with_tools"

    escalated_state = PlanningState(
        user_agent_task="link Cloud First work",
        context={
            "execution_options": base_opts,
            "surface_escalation_evaluated": True,
            "escalated_to_full_pipeline": True,
        },
        escalated_to_full_pipeline=True,
    )
    assert route_after_create_tools(escalated_state) == "consider_skills"

    prompt_sec = build_surface_context_prompt_section(
        {
            "surface": "pensieve",
            "surface_instance_id": "gl_abc",
            "saved_view_id": "view-1",
            "current_spec": {"title": "Cloud First", "layout": "table"},
            "recent_turns": [{"prompt": "only open", "reply": "Filtered to open."}],
        }
    )
    assert "gl_abc" in prompt_sec
    assert "steer_view" in prompt_sec
    assert "query_view" in prompt_sec
    assert "- visible_scope:" not in prompt_sec

    focused_sec = build_surface_context_prompt_section(
        {
            "surface": "pensieve",
            "surface_instance_id": "gl_abc",
            "current_spec": {
                "title": "Cloud First",
                "layout": "constellation_3d",
                "render_rules": [{"id": f"rule-{index}", "when": {"field": "work_state"}} for index in range(60)],
                "focus_entity_id": "task-focal",
                "max_hops": 2,
                "filter_linked_entity_ids": ["client-1"],
            },
        }
    )
    scope_line = next(line for line in focused_sec.splitlines() if line.startswith("- visible_scope:"))
    assert '"focus_entity_id": "task-focal"' in scope_line
    assert '"max_hops": 2' in scope_line
    assert '"client-1"' in scope_line

    db_path = str(tmp_path / "ephemeral_tasks.db")
    ks = SQLiteKnowledgeService(db_path=db_path)

    old_ts = (datetime.now(timezone.utc) - timedelta(hours=30)).strftime("%Y-%m-%d %H:%M:%S")
    with get_sync_connection(db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, session_type, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            ("steer-old", "steer-old", "only open", "only open", "only open", "completed", "surface_steering", old_ts),
        )
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, session_type, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("steer-recent", "steer-recent", "focus miriam", "focus miriam", "focus miriam", "completed", "surface_steering"),
        )
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, session_type, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("normal-task", "normal-task", "Draft memo", "Draft memo", "Draft memo", "completed", "chain"),
        )
        conn.commit()

    # Tasks tab, entity graph sync, and live Zettel enrichment all exclude surface_steering rows.
    recent = await ks.agent_task_service.list_recent_agent_tasks(limit=20)
    ids = {t.id for t in recent}
    assert "normal-task" in ids
    assert "steer-recent" not in ids
    assert "steer-old" not in ids

    from unittest.mock import patch
    from api.services.entity_graph.sync import backfill_active_work_ledger, sync_agent_task_in_tx
    from api.services.entity_graph.zettel_graph_linker import run_live_zettel_enrichment

    with get_sync_connection(db_path) as conn:
        assert sync_agent_task_in_tx(conn, root_task_id="steer-recent", title="focus miriam", status="completed") is None
        backfill_active_work_ledger(conn, limit=50)
        conn.commit()
        graph_ids = {
            r["source_record_id"]
            for r in conn.execute("SELECT source_record_id FROM graph_entities WHERE source_table = 'agent_tasks'").fetchall()
        }
    assert "normal-task" in graph_ids
    assert "steer-recent" not in graph_ids
    assert "steer-old" not in graph_ids

    with patch("api.dependencies.get_sqlite_knowledge_service", return_value=ks):
        enrich_res = await run_live_zettel_enrichment(
            source_kind="agent_task",
            source_id="steer-recent",
            inline_title="focus miriam",
        )
    assert enrich_res.get("status") == "skipped"
    with get_sync_connection(db_path) as conn:
        z_rows = conn.execute("SELECT id FROM zettel_entries WHERE source_id = 'steer-recent'").fetchall()
    assert z_rows == []

    # Promoting an ephemeral task transitions session_type -> 'chain' so it appears in Tasks!
    promoted = promote_ephemeral_task_sync(db_path, agent_task_id="steer-recent")
    assert promoted is True
    recent_after = await ks.agent_task_service.list_recent_agent_tasks(limit=20)
    assert "steer-recent" in {t.id for t in recent_after}

    # 24h pruning deletes expired unpromoted surface_steering rows but preserves promoted/normal tasks.
    pruned = prune_expired_ephemeral_tasks_sync(db_path, max_age_hours=24)
    assert pruned == 1
    with get_sync_connection(db_path) as conn:
        remaining = {r["id"] for r in conn.execute("SELECT id FROM agent_tasks").fetchall()}
    assert "steer-old" not in remaining
    assert "steer-recent" in remaining
    assert "normal-task" in remaining


@pytest.mark.asyncio
async def test_surface_steering_excluded_from_active_queries_search_and_ws_broadcasts(tmp_path):
    """Unpromoted surface_steering tasks stay out of active queries, search summaries, and AgentTaskResult WS events."""
    from api.services.agent_processing.lifecycle.execution_graph.execution_options import (
        is_surface_steering_task,
        prepare_surface_steering_broadcast,
        register_surface_steering_task,
        unregister_surface_steering_task,
    )

    db_path = str(tmp_path / "surface_steering_visibility.db")
    ks = SQLiteKnowledgeService(db_path=db_path)

    with get_sync_connection(db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, session_type, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("steer-live", "steer-live", "only show contacts", "only show contacts", "Contacts Filter", "processing", "surface_steering"),
        )
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, session_type, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("visible-live", "visible-live", "Draft contract", "Draft contract", "Draft Contract", "processing", "chain"),
        )
        conn.execute(
            "INSERT INTO agent_task_search_fts (root_task_id, content) VALUES (?, ?)",
            ("steer-live", "only show contacts filter"),
        )
        conn.execute(
            "INSERT INTO agent_task_search_fts (root_task_id, content) VALUES (?, ?)",
            ("visible-live", "draft contract contacts"),
        )
        conn.commit()

    # Active-tasks endpoint query must never return surface_steering tasks, even while processing.
    active = await ks.agent_task_service.list_active_agent_tasks()
    active_ids = {t.id for t in active}
    assert "visible-live" in active_ids
    assert "steer-live" not in active_ids

    # FTS summary search must also exclude surface_steering tasks.
    searched = await ks.agent_task_service.search_agent_task_summaries(query="contacts", limit=20)
    searched_ids = {row["id"] for row in searched}
    assert "visible-live" in searched_ids
    assert "steer-live" not in searched_ids

    # Live WebSocket broadcast tagging: tag intermediate and terminal surface_steering events so Pensieve receives live granular progress while unrelated boards ignore non-board tasks.
    try:
        register_surface_steering_task("steer-live")
        assert is_surface_steering_task("steer-live") is True

        for steering_event_type in (
            "agent_task_progress",
            "dynamic_step_added",
            "dynamic_step_updated",
            "agent_progress_update",
            "agent_task_step_detail",
            "agent_task_streaming",
            "agent_task_streaming_complete",
            "agent_task_title",
            "execution_approval_request",
        ):
            tagged_out = prepare_surface_steering_broadcast({
                "event_type": steering_event_type,
                "agent_task_id": "steer-live",
            })
            assert tagged_out is not None
            assert tagged_out["session_type"] == "surface_steering"

        # Surface-owned view-steering event passes through untouched.
        steered_payload = {"event_type": "graph_view_steered", "agent_task_id": "steer-live", "reply": "Showing contacts."}
        assert prepare_surface_steering_broadcast(steered_payload) == steered_payload

        # Terminal agent_task_result is tagged with session_type='surface_steering' so Pensieve stops submitting while AgentTaskResult ignores it.
        result_out = prepare_surface_steering_broadcast({
            "event_type": "agent_task_result",
            "agent_task_id": "steer-live",
            "result": "Showing contacts in table view.",
        })
        assert result_out is not None
        assert result_out["session_type"] == "surface_steering"

        # Normal tasks are completely untouched.
        normal_payload = {"event_type": "agent_task_progress", "agent_task_id": "visible-live"}
        assert prepare_surface_steering_broadcast(normal_payload) == normal_payload

        # Once promoted to a normal chain, live events flow normally again.
        assert promote_ephemeral_task_sync(db_path, agent_task_id="steer-live") is True
        assert is_surface_steering_task("steer-live") is False
        promoted_payload = {"event_type": "agent_task_progress", "agent_task_id": "steer-live"}
        assert prepare_surface_steering_broadcast(promoted_payload) == promoted_payload
    finally:
        unregister_surface_steering_task("steer-live")


@pytest.mark.asyncio
async def test_hard_delete_entity_and_custom_entity_type(tmp_path):
    """Users can permanently delete individual entities and custom entity types (with all instances and edges), while built-in types remain protected."""
    from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
        EntityGraphPermissionError,
    )

    ks = SQLiteKnowledgeService(db_path=str(tmp_path / "hard_delete.db"))
    repo = ks.entity_graph_repository
    svc = EntityGraphService(ks)
    await svc.define_entity_type(type_key="matter", label="Matter", plural_label="Matters", is_hub=True, broadcast=False)
    e1 = await repo.upsert_entity(entity_type="matter", display_name="REQ-2026-1061")
    e2 = await repo.upsert_entity(entity_type="matter", display_name="REQ-2026-1055")
    topic = await repo.upsert_entity(entity_type="topic", display_name="Pricing")
    await svc.link_entities(from_entity_id=e1["id"], to_entity_id=topic["id"], edge_type="relates_to")

    # Hard-delete a single entity removes the entity and its edges.
    res_single = await svc.delete_entity(e1["id"], broadcast=False)
    assert res_single is not None
    assert res_single["deleted"] is True
    assert res_single["edges_deleted"] == 1
    assert await repo.get_entity(e1["id"]) is None

    # Hard-delete the custom entity type removes the type definition and remaining instances.
    res_type = await svc.delete_entity_type("matter", delete_entities=True, broadcast=False)
    assert res_type is not None
    assert res_type["deleted"] is True
    assert res_type["entities_deleted"] == 1
    assert await repo.get_entity(e2["id"]) is None
    active_keys = {d["type_key"] for d in await svc.list_entity_type_definitions(include_archived=True)}
    assert "matter" not in active_keys

    # Built-in types remain protected from permanent deletion.
    with pytest.raises(EntityGraphPermissionError):
        await svc.delete_entity_type("topic", delete_entities=True, broadcast=False)


@pytest.mark.asyncio
async def test_submit_and_revert_checklist_decisions_sync_entity_work_state(tmp_path):
    """Submitting a checklist decision keeps the item visible in waiting_user with pending_agent_action=True until the agent clears it; reverting clears pending_agent_action."""
    import sqlite3
    from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
    from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

    ks = SQLiteKnowledgeService(db_path=str(tmp_path / "checklist_decision_sync.db"))
    root_id = "root-decision-sync"
    await ks.store_agent_task(
        agent_task_id=root_id,
        original_prompt="Decision Sync Task",
        transcribed_prompt="Decision Sync Task",
        status="processing",
    )
    checklist_svc = AgentChecklistService(ks)
    ctx = {"agent_task_id": root_id, "root_task_id": root_id}
    await checklist_svc.model_add(
        ctx,
        title="Approve vendor invoice",
        status="waiting_user",
        waiting_on="Approve invoice",
        proposal={
            "kind": "choice",
            "prompt": "Approve invoice?",
            "options": ["Yes", "No"],
        },
    )
    conn = sqlite3.connect(ks.db_path)
    conn.row_factory = sqlite3.Row
    try:
        row = conn.execute("SELECT id, session_id FROM agent_checklist_items LIMIT 1").fetchone()
        item_id = row["id"]
        session_id = row["session_id"]
    finally:
        conn.close()

    engine = GraphViewQueryEngine(ks.db_path)

    async def _query_item():
        res = await engine.execute(
            GraphViewSpec(
                title="Waiting",
                entity_types=["checklist_item"],
                waiting_on_user_only=True,
                include_edges=False,
            )
        )
        return next((n for n in res["nodes"] if n["source_record_id"] == item_id), None)

    before = await _query_item()
    assert before is not None
    assert before["work_state"] == "waiting_user"
    assert before["waiting_on_user"] is True
    assert before["pending_agent_action"] is False

    await ks.agent_checklist_repository.stage_decision(
        session_id=session_id,
        item_id=item_id,
        proposal_revision=1,
        answer={"selected": ["Yes"]},
    )
    await ks.agent_checklist_repository.submit_decisions(
        session_id=session_id,
        item_ids=[item_id],
    )
    submitted = await _query_item()
    assert submitted is not None
    assert submitted["work_state"] == "waiting_user"
    assert submitted["waiting_on_user"] is True
    assert submitted["pending_agent_action"] is True

    await ks.agent_checklist_repository.revert_decisions(
        session_id=session_id,
        item_ids=[item_id],
    )
    reverted = await _query_item()
    assert reverted is not None
    assert reverted["work_state"] == "waiting_user"
    assert reverted["waiting_on_user"] is True
    assert reverted["pending_agent_action"] is False

    # Once the agent actually moves the item to done, it leaves Waiting on You and pending_agent_action clears.
    await ks.agent_checklist_repository.submit_decisions(
        session_id=session_id,
        item_ids=[item_id],
    )
    await checklist_svc.model_update(
        ctx,
        item=item_id,
        changes={
            "status": "done",
            "done_basis": "Invoice approved per user decision",
        },
    )
    assert await _query_item() is None


@pytest.mark.asyncio
async def test_workflow_result_service_propagates_execution_options_and_surface_context(monkeypatch):
    """AgentTaskWorkflowResultService forwards execution_options and surface_context from stored artifacts into workflow_context."""
    from types import SimpleNamespace
    from api.services.agent_processing.lifecycle.submission.agent_task_processing.agent_task_workflow_result_service import (
        AgentTaskWorkflowResultService,
    )
    from api.services.agent_processing.lifecycle.runtime.workflow_coordinator import WorkflowCoordinator

    captured_context = {}

    async def _fake_execute_with_tools(self, agent_task, workflow_context, agent_task_id, *_args, **_kwargs):
        captured_context.update(workflow_context)
        return {
            "success": True,
            "result": "ok",
            "steps": [],
        }

    monkeypatch.setattr(WorkflowCoordinator, "_execute_with_tools", _fake_execute_with_tools)

    exec_opts = {
        "skip_skill_check": True,
        "skip_standing_rules": True,
        "ephemeral_if_read_only": True,
        "surface_context": {
            "surface": "pensieve",
            "surface_instance_id": "gl_test_123",
            "current_spec": {"layout": "constellation_3d", "title": "Open Work"},
        },
    }

    class _FakeDbService:
        async def get_agent_task(self, _task_id):
            return SimpleNamespace(
                id="task-steer-1",
                root_task_id="task-steer-1",
                previous_task_id=None,
                origin_type=None,
                result_data=None,
                accumulated_artifacts={"execution_options": exec_opts},
            )

    svc = AgentTaskWorkflowResultService(
        db_service=_FakeDbService(),
        basil_services={},
    )
    req = SimpleNamespace(
        agent_task_id="task-steer-1",
        agent_task="filter to waiting on me",
        active_app="Basil",
        screen_text="",
        full_screen_text="",
        clarification_agent_task=None,
        root_task_id="task-steer-1",
        previous_task_id=None,
        reference_paths=None,
        model_id=None,
        conversation_id=None,
        todo_worker_context=None,
        execution_options=None,
        cancel_event=None,
        retry_context=None,
    )
    await svc.execute_multi_step_workflow({}, req)
    assert captured_context["execution_options"] == exec_opts
    assert captured_context["surface_context"]["surface_instance_id"] == "gl_test_123"
    assert captured_context["surface_context"]["current_spec"]["layout"] == "constellation_3d"

