"""The view spec can keep only items above a priority or severity threshold, or only items with an open decision."""

from __future__ import annotations

import sqlite3
from typing import Any, Optional

import pytest
import pytest_asyncio
from pydantic import ValidationError

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.entity_graph import entity_reply
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

CONTEXT = {"agent_task_id": "root-threshold", "root_task_id": "root-threshold"}
PROPOSAL = {"kind": "choice", "prompt": "Approve it?", "options": ["Yes", "No"]}


class FakeSubmissionService:
    async def process_agent_task_direct(self, **kwargs):
        return {"success": True, "agent_task_id": kwargs.get("agent_task_id")}


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "threshold_filters.db"))


async def _add(ks: SQLiteKnowledgeService, title: str, *, status: str, proposal: Optional[dict] = None) -> str:
    conn = sqlite3.connect(ks.db_path)
    try:
        exists = conn.execute("SELECT 1 FROM agent_tasks WHERE id = 'root-threshold'").fetchone() is not None
    finally:
        conn.close()
    if not exists:
        await ks.store_agent_task(agent_task_id="root-threshold", original_prompt="Task", transcribed_prompt="Task", status="processing")
    kwargs: dict[str, Any] = {"title": title, "status": status, "waiting_on": "Decide" if status == "waiting_user" else ""}
    if proposal:
        kwargs["proposal"] = proposal
    await AgentChecklistService(ks).model_add(CONTEXT, **kwargs)
    conn = sqlite3.connect(ks.db_path)
    try:
        item_id = conn.execute("SELECT id FROM agent_checklist_items WHERE title = ?", (title,)).fetchone()[0]
    finally:
        conn.close()
    entity = await ks.entity_graph_repository.find_by_source("agent_checklist_items", item_id)
    assert entity is not None
    return entity["id"]


def _set_numbers(ks: SQLiteKnowledgeService, entity_id: str, *, priority: Optional[int], severity: Optional[int]) -> None:
    conn = sqlite3.connect(ks.db_path)
    try:
        cursor = conn.execute(
            "UPDATE entity_work_state SET priority_num = ?, severity_num = ? WHERE entity_id = ?",
            (priority, severity, entity_id),
        )
        assert cursor.rowcount == 1
        conn.commit()
    finally:
        conn.close()


async def _ids(ks: SQLiteKnowledgeService, **spec_fields: Any) -> set[str]:
    result = await GraphViewQueryEngine(ks.db_path).execute(
        GraphViewSpec(title="Threshold", entity_types=["checklist_item"], include_edges=False, **spec_fields)
    )
    return {node["id"] for node in result["nodes"]}


@pytest_asyncio.fixture
async def items(ks):
    asking = await _add(ks, "Approve invoice", status="waiting_user", proposal=PROPOSAL)
    plain = await _add(ks, "Wait for the vendor", status="waiting_user")
    working = await _add(ks, "Draft the reply", status="in_progress")
    _set_numbers(ks, asking, priority=4, severity=2)
    _set_numbers(ks, plain, priority=2, severity=5)
    _set_numbers(ks, working, priority=None, severity=None)
    return {"asking": asking, "plain": plain, "working": working}


@pytest.mark.asyncio
async def test_no_threshold_returns_every_item(ks, items):
    assert await _ids(ks) == set(items.values())


@pytest.mark.asyncio
async def test_min_priority_keeps_items_at_or_above_it_and_drops_items_with_no_priority(ks, items):
    assert await _ids(ks, min_priority=4) == {items["asking"]}
    assert await _ids(ks, min_priority=2) == {items["asking"], items["plain"]}
    assert await _ids(ks, min_priority=0) == {items["asking"], items["plain"]}


@pytest.mark.asyncio
async def test_min_severity_keeps_items_at_or_above_it(ks, items):
    assert await _ids(ks, min_severity=5) == {items["plain"]}
    assert await _ids(ks, min_severity=2) == {items["asking"], items["plain"]}


@pytest.mark.asyncio
async def test_thresholds_combine_with_each_other_and_with_the_waiting_filter(ks, items):
    assert await _ids(ks, min_priority=2, min_severity=5) == {items["plain"]}
    assert await _ids(ks, min_priority=4, min_severity=5) == set()
    assert await _ids(ks, min_priority=2, waiting_on_user_only=True) == {items["asking"], items["plain"]}


@pytest.mark.asyncio
async def test_decision_pending_only_keeps_the_item_with_an_open_decision(ks, items):
    assert await _ids(ks, decision_pending_only=True) == {items["asking"]}


@pytest.mark.asyncio
async def test_a_sent_decision_is_no_longer_an_open_decision(ks, items):
    await entity_reply.stage_reply(ks, items["asking"], answer={"selected": ["Yes"], "text": ""}, text=None, proposal_revision=1)
    assert await _ids(ks, decision_pending_only=True) == {items["asking"]}
    await entity_reply.send_staged(ks, FakeSubmissionService(), [items["asking"]])
    assert await _ids(ks, decision_pending_only=True) == set()


@pytest.mark.asyncio
async def test_the_focused_item_survives_every_new_filter(ks, items):
    result = await GraphViewQueryEngine(ks.db_path).execute(
        GraphViewSpec(
            title="Focused",
            entity_types=["checklist_item"],
            include_edges=False,
            focus_entity_id=items["working"],
            max_hops=1,
            min_priority=9,
            min_severity=9,
            decision_pending_only=True,
        )
    )
    assert items["working"] in {node["id"] for node in result["nodes"]}


def test_out_of_range_thresholds_are_rejected():
    with pytest.raises(ValidationError):
        GraphViewSpec(title="Bad", entity_types=["checklist_item"], min_priority=-1)
    with pytest.raises(ValidationError):
        GraphViewSpec(title="Bad", entity_types=["checklist_item"], min_severity=11)


def test_the_spec_round_trips_the_new_fields_for_the_client():
    spec = GraphViewSpec(title="Round trip", entity_types=["checklist_item"], min_priority=3, min_severity=2, decision_pending_only=True)
    dumped = spec.model_dump()
    assert dumped["min_priority"] == 3
    assert dumped["min_severity"] == 2
    assert dumped["decision_pending_only"] is True
