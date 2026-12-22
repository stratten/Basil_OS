"""Deleting an entity or an entity type must succeed with live broadcasting on, the way the HTTP routes call it."""

from __future__ import annotations

from typing import Any, Dict, List

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.entity_graph.service import EntityGraphService

BROADCASTER = (
    "api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster.AgentTaskEventBroadcaster.broadcast"
)


@pytest.mark.asyncio
async def test_deleting_an_entity_and_an_entity_type_broadcasts_instead_of_failing(tmp_path, monkeypatch):
    events: List[Dict[str, Any]] = []

    async def _capture(self, payload):  # noqa: ANN001
        events.append(dict(payload))

    monkeypatch.setattr(BROADCASTER, _capture)

    ks = SQLiteKnowledgeService(db_path=str(tmp_path / "delete_broadcast.db"))
    repo = ks.entity_graph_repository
    svc = EntityGraphService(ks)
    await svc.define_entity_type(type_key="matter", label="Matter", plural_label="Matters", is_hub=True, broadcast=False)
    single = await repo.upsert_entity(entity_type="matter", display_name="REQ-1")
    await repo.upsert_entity(entity_type="matter", display_name="REQ-2")

    deleted_entity = await svc.delete_entity(single["id"])
    assert deleted_entity is not None and deleted_entity["deleted"] is True

    deleted_type = await svc.delete_entity_type("matter", delete_entities=True)
    assert deleted_type is not None and deleted_type["entities_deleted"] == 1

    by_kind = {event["kind"]: event for event in events}
    assert by_kind["entity_deleted"]["entity_id"] == single["id"]
    assert by_kind["entity_deleted"]["entity_type"] == "matter"
    assert by_kind["entity_type_deleted"]["entity_type"] == "matter"
