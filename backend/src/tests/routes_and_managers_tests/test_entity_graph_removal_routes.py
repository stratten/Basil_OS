"""The HTTP surface of Remove from Pensieve, Restore, the removed list, the impact summary, and the entity edit."""

import pytest
from fastapi.testclient import TestClient

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph.repository import (
    upsert_entity_locked,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.main import app

BASE = "/api/v1/graph"


@pytest.fixture
def ks(tmp_path, monkeypatch: pytest.MonkeyPatch):
    knowledge_service = SQLiteKnowledgeService(db_path=str(tmp_path / "removal-routes.db"))
    monkeypatch.setattr("api.routes.entity_graph.get_sqlite_knowledge_service", lambda: knowledge_service)
    return knowledge_service


@pytest.fixture
def client(ks) -> TestClient:
    return TestClient(app)


def _topic(ks) -> str:
    with get_sync_connection(ks.db_path) as conn:
        entity_id = upsert_entity_locked(conn, entity_type="topic", display_name="Pricing", canonical_key="topic:pricing")["id"]
        conn.commit()
    return entity_id


def test_remove_list_and_restore_round_trip(client, ks):
    entity_id = _topic(ks)

    removed = client.post(f"{BASE}/entities/{entity_id}/remove")
    listed = client.get(f"{BASE}/entities/removed").json()["entities"]
    restored = client.post(f"{BASE}/entities/{entity_id}/restore")

    assert removed.status_code == 200 and removed.json()["removed"] is True
    assert [row["entity_id"] for row in listed] == [entity_id]
    assert restored.status_code == 200 and client.get(f"{BASE}/entities/removed").json()["entities"] == []


def test_errors_map_to_404_and_400(client, ks):
    entity_id = _topic(ks)
    assert client.post(f"{BASE}/entities/missing/remove").status_code == 404
    assert client.post(f"{BASE}/entities/missing/restore").status_code == 404
    assert client.post(f"{BASE}/entities/{entity_id}/restore").status_code == 400
    assert client.get(f"{BASE}/entities/missing/removal-impact").status_code == 404
    assert client.get(f"{BASE}/records/topic/x/removal-impact").status_code == 400
    assert client.patch(f"{BASE}/entities/missing", json={"summary": "x"}).status_code == 404
    assert client.patch(f"{BASE}/entities/{entity_id}", json={"display_name": " "}).status_code == 400


def test_impact_and_patch_over_http(client, ks):
    entity_id = _topic(ks)
    impact = client.get(f"{BASE}/entities/{entity_id}/removal-impact").json()
    patched = client.patch(f"{BASE}/entities/{entity_id}", json={"display_name": "Pricing strategy", "add_aliases": ["rates"]}).json()

    assert impact["operation"] == "remove_from_pensieve"
    assert patched["display_name"] == "Pricing strategy" and "rates" in patched["aliases"]
