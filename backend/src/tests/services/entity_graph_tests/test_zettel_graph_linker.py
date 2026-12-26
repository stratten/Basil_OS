"""Tests for unified Zettel + Entity Graph semantic linking, tiered confidence, user-lock safety, live kicks, and local-model preemption."""

from __future__ import annotations

import asyncio
import json
from typing import Any, Dict, List

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.services.entity_graph.service import EntityGraphService
from api.services.entity_graph.zettel_graph_linker import (
    _LOCAL_LIVE_TASKS,
    _PENDING_LIVE_TASKS,
    apply_zettel_graph_links,
    cancel_pending_live_enrichments,
    load_graph_linking_catalog_sync,
    parse_graph_link_bundle,
    run_live_zettel_enrichment,
)
from api.services.zettel.narrative.prompt import build_prompt
from api.services.zettel.narrative.synthesizer import _parse


class _FakeCloudModel:
    model_name = "claude-sonnet-5-5"
    name = model_name

    def __init__(self, reply: str) -> None:
        self.reply = reply
        self.prompts: List[str] = []

    async def generate_response(self, prompt: str, **kwargs: Any) -> str:
        self.prompts.append(prompt)
        return self.reply


def test_zettel_prompt_and_parser_support_optional_graph_links_without_breaking_narrative():
    entry = {"source_kind": "agent_task", "title": "Draft Acme brief", "occurred_at": "2026-12-14T12:00:00Z"}
    plain_prompt = build_prompt(entry, {"result_data": "done"})
    assert "EXISTING WORK GRAPH CATALOG" not in plain_prompt

    catalog_prompt = build_prompt(
        entry,
        {"result_data": "done"},
        graph_catalog={
            "conceptual_entities": [{"id": "c1", "entity_type": "client", "display_name": "Acme Corp", "aliases": ["Acme"]}],
            "active_work": [{"id": "w1", "entity_type": "todo", "display_name": "Send Acme contract", "work_state": "open"}],
            "existing_links": [],
        },
    )
    assert "EXISTING WORK GRAPH CATALOG" in catalog_prompt
    assert "Acme Corp" in catalog_prompt
    assert '"conceptual_links"' in catalog_prompt
    # A hub must be durable and shared, so one-off steps such as a single redo stay on the work item.
    assert "durable and shared" in catalog_prompt
    assert "shot 9 redo" in catalog_prompt

    # Malformed link items must be ignored without breaking narrative parsing.
    raw = json.dumps(
        {
            "narrative": "You drafted the Acme brief and flagged high priority.",
            "conceptual_links": [
                {"entity_type": "client", "display_name": "Acme Corp", "existing_entity_id": "c1", "edge_type": "belongs_to", "confidence": 0.92, "reason": "Explicit client"},
                {"entity_type": "invalid_type", "display_name": "Bad", "confidence": 0.99},
                "not-a-dict",
            ],
            "attributes": [
                {"attr_key": "priority", "value": "high", "confidence": 0.88, "reason": "Urgent deadline"},
                {"attr_key": "effort", "value": 999, "confidence": 0.95},
                {"attr_key": "severity", "value": "bogus", "confidence": 0.95},
                {"attr_key": "due_at", "value": "tomorrow", "confidence": 0.95},
            ],
        }
    )
    parsed = _parse(raw, "claude-sonnet-5-5", allowed_entity_types={"client", "topic", "concept"})
    assert parsed.narrative == "You drafted the Acme brief and flagged high priority."
    assert parsed.graph_links is not None
    assert len(parsed.graph_links.conceptual_links) == 1
    assert parsed.graph_links.conceptual_links[0].display_name == "Acme Corp"
    assert len(parsed.graph_links.attributes) == 1
    assert parsed.graph_links.attributes[0].attr_key == "priority"
    assert parsed.graph_links.attributes[0].value == "high"


@pytest.mark.asyncio
async def test_tiered_confidence_canonical_reuse_user_locks_and_batched_broadcast(tmp_path, monkeypatch):
    db_path = str(tmp_path / "basil_linker.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    service = EntityGraphService(ks)

    with get_sync_connection(db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, timestamp) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("root-1", "root-1", "Review Acme renewal", "Review Acme renewal", "Review Acme renewal", "completed"),
        )
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, timestamp) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("root-other", "root-other", "Billing check for Acme", "Billing check for Acme", "Billing check for Acme", "in_progress"),
        )
        conn.commit()

    await service.define_entity_type(type_key="client", label="Client", plural_label="Clients", is_hub=True)
    await service.define_entity_type(type_key="project", label="Project", plural_label="Projects", is_hub=True)
    await service.define_entity_type(type_key="matter", label="Matter", plural_label="Matters", is_hub=True)

    existing_client = await service.resolve_record_entity(entity_type="client", display_name="Acme Corp")
    await ks.entity_graph_repository.add_alias(existing_client["id"], "Acme")
    existing_project = await service.resolve_record_entity(entity_type="project", display_name="Q4 Renewal")
    other_task = await service.resolve_record_entity(entity_type="agent_task", source_record_id="root-other")

    broadcasts: List[Dict[str, Any]] = []

    async def _capture_broadcast(self, **kwargs):
        broadcasts.append(kwargs)

    monkeypatch.setattr(EntityGraphService, "broadcast_update", _capture_broadcast)

    bundle = parse_graph_link_bundle(
        {
            "conceptual_links": [
                # 1. Alias match to existing client, high confidence -> active agent_auto
                {"entity_type": "client", "display_name": "acme", "edge_type": "belongs_to", "confidence": 0.91, "reason": "Named client"},
                # 2. Existing project, medium confidence -> suggested agent_suggested
                {"entity_type": "project", "display_name": "Q4 Renewal", "existing_entity_id": existing_project["id"], "edge_type": "belongs_to", "confidence": 0.68, "reason": "Likely Q4 renewal"},
                # 3. Brand-new matter at high confidence -> created + active
                {"entity_type": "matter", "display_name": "MSA Amendment 2026", "edge_type": "belongs_to", "confidence": 0.85, "reason": "Explicitly discussed"},
                # 4. Brand-new conceptual entity at medium confidence -> must NOT create speculative node
                {"entity_type": "topic", "display_name": "Speculative Topic", "edge_type": "about", "confidence": 0.65, "reason": "Guess"},
                # 5. Generic placeholder at high confidence -> blocked
                {"entity_type": "client", "display_name": "Client", "edge_type": "belongs_to", "confidence": 0.95, "reason": "Generic"},
                # 6. Below threshold -> dropped
                {"entity_type": "topic", "display_name": "Weak Link", "edge_type": "about", "confidence": 0.40, "reason": "Weak"},
            ],
            "work_links": [
                # Valid catalog work link (high-confidence passive annotation)
                {"target_entity_id": other_task["id"], "edge_type": "annotates", "confidence": 0.86, "reason": "Shares Acme renewal context"},
                # Hallucinated target ID not in catalog -> rejected
                {"target_entity_id": "nonexistent-id-999", "edge_type": "relates_to", "confidence": 0.95, "reason": "Hallucinated"},
            ],
            "attributes": [
                {"attr_key": "severity", "value": "high", "confidence": 0.88, "reason": "Urgent renewal"},
                {"attr_key": "effort", "value": 4, "confidence": 0.64, "reason": "Moderate effort"},
                {"attr_key": "due_at", "value": "2026-12-31", "confidence": 0.90, "reason": "Year-end deadline"},
            ],
        },
        allowed_entity_types={"client", "project", "matter", "topic", "concept"},
    )

    stats = await apply_zettel_graph_links(
        ks,
        source_kind="agent_task",
        source_id="root-1",
        payload={"root_task_id": "root-1"},
        bundle=bundle,
        allowed_work_ids=[other_task["id"]],
        source_agent_task_id="root-1",
    )
    assert stats["applied_edges"] == 3  # Acme Corp + MSA Amendment 2026 + annotates root-other
    assert stats["suggested_edges"] == 1  # Q4 Renewal
    assert stats["applied_attrs"] == 2  # severity + due_at
    assert stats["suggested_attrs"] == 1  # effort
    assert len(broadcasts) == 1
    assert broadcasts[0]["kind"] == "semantic_links_applied"

    # Speculative and generic entities must not exist.
    speculative = await ks.entity_graph_repository.search_entities(query="Speculative Topic")
    assert speculative == []
    generic = await ks.entity_graph_repository.search_entities(query="Client", entity_types=["client"])
    assert all(e["display_name"].lower() != "client" for e in generic)

    # FTS index must reflect the linked client and severity attribute.
    with get_sync_connection(db_path) as conn:
        fts = conn.execute("SELECT content FROM agent_task_search_fts WHERE root_task_id = 'root-1'").fetchone()
    assert fts is not None
    assert "Acme Corp" in fts["content"]
    assert "MSA Amendment 2026" in fts["content"]

    # User Undo lock: undo the Acme edge and verify re-running never resurrects it, and existing active edge is never downgraded.
    task_ent = await service.resolve_record_entity(entity_type="agent_task", source_record_id="root-1")
    neighborhood = await ks.entity_graph_repository.get_entity_neighborhood(task_ent["id"], include_suggested=True)
    acme_edge = next(e for e in neighborhood["edges"] if e["to_entity_id"] == existing_client["id"])
    await service.undo_or_review_edge(edge_id=acme_edge["id"], action="undo", actor="user")

    downgrade_bundle = parse_graph_link_bundle(
        {
            "conceptual_links": [
                {"entity_type": "client", "display_name": "Acme Corp", "existing_entity_id": existing_client["id"], "edge_type": "belongs_to", "confidence": 0.95, "reason": "Retry"},
                {"entity_type": "matter", "display_name": "MSA Amendment 2026", "edge_type": "belongs_to", "confidence": 0.62, "reason": "Lower conf retry"},
            ]
        },
        allowed_entity_types={"client", "project", "matter", "topic", "concept"},
    )
    retry_stats = await apply_zettel_graph_links(
        ks,
        source_kind="agent_task",
        source_id="root-1",
        payload={"root_task_id": "root-1"},
        bundle=downgrade_bundle,
    )
    assert retry_stats["applied_edges"] == 0
    assert retry_stats["suggested_edges"] == 0
    with get_sync_connection(db_path) as conn:
        acme_row = conn.execute("SELECT state, last_actor FROM graph_edges WHERE id = ?", (acme_edge["id"],)).fetchone()
        matter_row = conn.execute(
            "SELECT e.state FROM graph_edges e JOIN graph_entities g ON g.id = e.to_entity_id WHERE g.display_name = 'MSA Amendment 2026'"
        ).fetchone()
    assert acme_row["state"] == "undone" and acme_row["last_actor"] == "user"
    assert matter_row["state"] == "active"


@pytest.mark.asyncio
async def test_live_zettel_enrichment_cards_synthesizes_and_links_in_one_call(tmp_path, monkeypatch):
    db_path = str(tmp_path / "basil_live_zettel.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    await ks.entity_graph_repository.define_entity_type(type_key="client", label="Client", plural_label="Clients", is_hub=True)
    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: ks)
    monkeypatch.setattr("api.core.preferences.preferences_io.load_preferences", lambda: type("P", (), {"zettel": type("Z", (), {"narrative_model": ""})()})())

    with get_sync_connection(db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, timestamp) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("turn-1", "root-live", "Prep Helios BioLabs deck", "Prep Helios BioLabs deck", "Prep Helios BioLabs deck", "completed"),
        )
        conn.commit()

    fake_model = _FakeCloudModel(
        json.dumps(
            {
                "narrative": "You prepared the executive slide deck for Helios BioLabs.",
                "conceptual_links": [
                    {"entity_type": "client", "display_name": "Helios BioLabs", "edge_type": "belongs_to", "confidence": 0.93, "reason": "Primary client for deck"}
                ],
                "attributes": [
                    {"attr_key": "priority", "value": "urgent", "confidence": 0.89, "reason": "Executive review"}
                ],
            }
        )
    )

    outcome = await run_live_zettel_enrichment(
        source_kind="agent_task",
        source_id="turn-1",
        fallback_llm_model=fake_model,
        inline_context={"final_answer": "Created the Helios BioLabs deck."},
        inline_payload={"task_id": "turn-1", "root_task_id": "root-live"},
    )
    assert outcome["status"] == "enriched"
    assert len(fake_model.prompts) == 1  # Single LLM call produced both Zettel narrative and Entity Graph links!
    assert outcome["links"]["applied_edges"] == 1
    assert outcome["links"]["applied_attrs"] == 1

    with get_sync_connection(db_path) as conn:
        zrow = conn.execute(
            "SELECT narrative, narrative_state FROM zettel_entries WHERE source_kind = 'agent_task' AND source_id = 'turn-1'"
        ).fetchone()
        client_row = conn.execute(
            "SELECT display_name FROM graph_entities WHERE entity_type = 'client' AND display_name = 'Helios BioLabs'"
        ).fetchone()
    assert zrow is not None and zrow["narrative_state"] == "final"
    assert "Helios BioLabs" in zrow["narrative"]
    assert client_row is not None


@pytest.mark.asyncio
async def test_cancel_pending_live_enrichments_only_cancels_local_tasks():
    gate = asyncio.Event()

    async def _waiter():
        await gate.wait()

    local_task = asyncio.create_task(_waiter())
    cloud_task = asyncio.create_task(_waiter())
    _PENDING_LIVE_TASKS.update({local_task, cloud_task})
    _LOCAL_LIVE_TASKS.add(local_task)
    try:
        canceled = cancel_pending_live_enrichments()
        assert canceled == 1
        with pytest.raises(asyncio.CancelledError):
            await local_task
        assert not cloud_task.done()
    finally:
        cloud_task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await cloud_task
        _PENDING_LIVE_TASKS.discard(local_task)
        _PENDING_LIVE_TASKS.discard(cloud_task)
        _LOCAL_LIVE_TASKS.discard(local_task)


def test_prompt_defines_effort_as_size_of_work_and_forbids_a_second_link_type():
    prompt = build_prompt(
        {"source_kind": "agent_task", "title": "Plan fixes"},
        {"result_data": "eight proposed fixes"},
        graph_catalog={"conceptual_entities": [], "active_work": [], "existing_links": ["relates_to topic: prompt assistant"]},
    )
    assert "effort is the estimated size of the work" in prompt
    assert "never a count of items" in prompt
    assert "Never propose a link to an entity that already appears in already_linked, under any edge_type" in prompt


@pytest.mark.asyncio
async def test_a_second_edge_type_to_an_already_linked_entity_is_skipped_even_after_undo(tmp_path):
    db_path = str(tmp_path / "basil_linker_dupes.db")
    ks = SQLiteKnowledgeService(db_path=db_path)
    service = EntityGraphService(ks)
    with get_sync_connection(db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, root_task_id, original_prompt, transcribed_prompt, title, status, timestamp) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)",
            ("root-1", "root-1", "Improve the shot planner", "Improve the shot planner", "Improve the shot planner", "completed"),
        )
        conn.commit()
    existing = await service.resolve_record_entity(entity_type="concept", display_name="prompt assistant")
    kwargs = dict(source_kind="agent_task", source_id="root-1", payload={"root_task_id": "root-1"}, source_agent_task_id="root-1")

    def _bundle(edge_type: str, confidence: float):
        return parse_graph_link_bundle(
            {"conceptual_links": [{"entity_type": "concept", "display_name": "prompt assistant", "existing_entity_id": existing["id"], "edge_type": edge_type, "confidence": confidence, "reason": "Named in the request"}]},
            allowed_entity_types={"topic", "concept"},
        )

    first = await apply_zettel_graph_links(ks, bundle=_bundle("relates_to", 0.9), **kwargs)
    assert first["applied_edges"] == 1

    # The same entity under another edge type, suggested or confident, adds nothing.
    second = await apply_zettel_graph_links(ks, bundle=_bundle("about", 0.7), **kwargs)
    third = await apply_zettel_graph_links(ks, bundle=_bundle("about", 0.95), **kwargs)
    assert second["suggested_edges"] == 0 and second["applied_edges"] == 0
    assert third["suggested_edges"] == 0 and third["applied_edges"] == 0
    with get_sync_connection(db_path) as conn:
        rows = conn.execute("SELECT edge_type, state FROM graph_edges WHERE to_entity_id = ?", (existing["id"],)).fetchall()
    assert [(r["edge_type"], r["state"]) for r in rows] == [("relates_to", "active")]

    # A link the reader removed does not come back under a different type either.
    await service.undo_or_review_edge(edge_id=conn_edge_id(db_path, existing["id"]), action="undo", actor="user")
    fourth = await apply_zettel_graph_links(ks, bundle=_bundle("about", 0.95), **kwargs)
    assert fourth["applied_edges"] == 0 and fourth["suggested_edges"] == 0
    with get_sync_connection(db_path) as conn:
        count = conn.execute("SELECT COUNT(*) AS n FROM graph_edges WHERE to_entity_id = ?", (existing["id"],)).fetchone()["n"]
    assert count == 1


def conn_edge_id(db_path: str, to_entity_id: str) -> str:
    with get_sync_connection(db_path) as conn:
        return conn.execute("SELECT id FROM graph_edges WHERE to_entity_id = ?", (to_entity_id,)).fetchone()["id"]
