"""Archiving and deleting a task from its own window or from the Pensieve map: the graph node leaves with the task, and every open surface is told."""

from __future__ import annotations

import sqlite3
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.routes.agent_tasks import core_routes
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "removal.db"))


async def _store(ks, task_id, *, status="completed", root_task_id=None, previous_task_id=None, sequence=0):
    await ks.store_agent_task(
        agent_task_id=task_id,
        original_prompt=f"Request {task_id}",
        transcribed_prompt=f"Request {task_id}",
        status=status,
        root_task_id=root_task_id,
        previous_task_id=previous_task_id,
        chain_sequence_number=sequence,
    )


async def _add_checklist_item(ks, root_id):
    await AgentChecklistService(ks).model_add(
        {"agent_task_id": root_id, "root_task_id": root_id},
        title="Approve vendor invoice",
        status="waiting_user",
        waiting_on="Approve invoice",
        proposal={"kind": "choice", "prompt": "Approve invoice?", "options": ["Yes", "No"]},
    )


def _entity_ids(ks):
    with sqlite3.connect(ks.db_path) as conn:
        return {row[0] for row in conn.execute("SELECT id FROM graph_entities")}


def _count(ks, table, where="1 = 1"):
    with sqlite3.connect(ks.db_path) as conn:
        return conn.execute(f"SELECT COUNT(*) FROM {table} WHERE {where}").fetchone()[0]


@pytest.mark.asyncio
async def test_deleting_a_chain_removes_its_task_and_checklist_nodes_and_leaves_other_nodes(ks):
    await _store(ks, "doomed")
    await _store(ks, "doomed-turn-2", root_task_id="doomed", previous_task_id="doomed", sequence=1)
    await _store(ks, "kept")
    await _add_checklist_item(ks, "doomed")
    doomed_task = await ks.entity_graph_repository.find_by_source("agent_tasks", "doomed")
    kept_task = await ks.entity_graph_repository.find_by_source("agent_tasks", "kept")
    contact = await ks.entity_graph_repository.upsert_entity(entity_type="contact", display_name="Miriam Alvarez")
    await ks.entity_graph_repository.upsert_edge(
        from_entity_id=doomed_task["id"], to_entity_id=contact["id"], edge_type="touches", reason="test",
    )
    assert doomed_task is not None and _count(ks, "graph_entities", "source_table = 'agent_checklist_items'") == 1

    assert await ks.agent_task_service.delete_agent_task("doomed") is True

    remaining = _entity_ids(ks)
    assert doomed_task["id"] not in remaining
    assert _count(ks, "graph_entities", "source_table = 'agent_checklist_items'") == 0
    assert {kept_task["id"], contact["id"]} <= remaining
    assert _count(ks, "graph_edges") == 0
    assert _count(ks, "entity_work_state", f"entity_id = '{doomed_task['id']}'") == 0
    assert await ks.agent_task_service.get_agent_task("kept") is not None


@pytest.mark.asyncio
async def test_deleting_one_follow_up_turn_leaves_the_chain_node(ks):
    await _store(ks, "root")
    await _store(ks, "leaf", root_task_id="root", previous_task_id="root", sequence=1)
    root_node = await ks.entity_graph_repository.find_by_source("agent_tasks", "root")

    assert await ks.agent_task_service.delete_agent_task("leaf", cascade=False) is True

    assert root_node["id"] in _entity_ids(ks)


@pytest.mark.asyncio
async def test_deleting_a_task_that_is_missing_removes_nothing(ks):
    await _store(ks, "kept")
    before = _entity_ids(ks)

    assert await ks.agent_task_service.delete_agent_task("no-such-task") is False

    assert _entity_ids(ks) == before


@pytest.mark.asyncio
async def test_archive_and_delete_routes_announce_the_chain_root(ks, monkeypatch):
    announce = AsyncMock()
    monkeypatch.setattr(core_routes, "notify_agent_tasks_changed", announce)
    await _store(ks, "root")
    await _store(ks, "leaf", root_task_id="root", previous_task_id="root", sequence=1)
    await _store(ks, "running", status="processing")
    submission = SimpleNamespace(cancel_current_agent_task=AsyncMock())

    await core_routes.archive_agent_task("leaf", knowledge_service=ks)
    announce.assert_awaited_once_with("archive", ["root"], ["leaf"])

    announce.reset_mock()
    await core_routes.unarchive_agent_task("leaf", knowledge_service=ks)
    announce.assert_awaited_once_with("unarchive", ["root"], ["leaf"])

    announce.reset_mock()
    with pytest.raises(HTTPException) as refused:
        await core_routes.archive_agent_task("running", knowledge_service=ks)
    assert refused.value.status_code == 409
    announce.assert_not_awaited()

    await core_routes.delete_agent_task("leaf", cascade=True, knowledge_service=ks, service=submission)
    announce.assert_awaited_once_with("delete", ["root"], ["leaf"])
    submission.cancel_current_agent_task.assert_awaited_once_with(agent_task_id="leaf")
    assert await ks.agent_task_service.get_agent_task("root") is None


@pytest.mark.asyncio
async def test_a_delete_of_a_missing_task_is_a_404_and_announces_nothing(ks, monkeypatch):
    announce = AsyncMock()
    monkeypatch.setattr(core_routes, "notify_agent_tasks_changed", announce)
    submission = SimpleNamespace(cancel_current_agent_task=AsyncMock())

    with pytest.raises(HTTPException) as missing:
        await core_routes.delete_agent_task("nope", cascade=True, knowledge_service=ks, service=submission)

    assert missing.value.status_code == 404
    announce.assert_not_awaited()
