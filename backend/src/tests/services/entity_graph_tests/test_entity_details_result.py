"""The inspector's latest result: the full text of the newest turn that has any, not the 160-character preview."""

from __future__ import annotations

import json
import sqlite3
from typing import Any, Optional

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.entity_graph.entity_details import get_entity_details
from api.services.entity_graph.entity_details_result import LATEST_RESULT_MAX_CHARS
from api.services.entity_graph.service import EntityGraphService

ROOT = "root-result"


@pytest.fixture
def ks(tmp_path):
    return SQLiteKnowledgeService(db_path=str(tmp_path / "entity_details_result.db"))


def _set_result(ks: SQLiteKnowledgeService, task_id: str, result_data: Any) -> None:
    conn = sqlite3.connect(ks.db_path)
    try:
        conn.execute("UPDATE agent_tasks SET result_data = ? WHERE id = ?", (json.dumps(result_data), task_id))
        conn.commit()
    finally:
        conn.close()


async def _task_entity_id(ks: SQLiteKnowledgeService) -> str:
    entity = await ks.entity_graph_repository.find_by_source("agent_tasks", ROOT)
    assert entity is not None
    return entity["id"]


async def _chain(ks: SQLiteKnowledgeService, turns: int) -> None:
    previous: Optional[str] = None
    for sequence in range(turns):
        task_id = ROOT if sequence == 0 else f"{ROOT}-t{sequence}"
        await ks.store_agent_task(
            agent_task_id=task_id,
            original_prompt="Summarize the quarter",
            transcribed_prompt="Summarize the quarter",
            status="completed",
            root_task_id=None if sequence == 0 else ROOT,
            previous_task_id=previous,
            chain_sequence_number=sequence,
        )
        previous = task_id
    conn = sqlite3.connect(ks.db_path)
    conn.row_factory = sqlite3.Row
    try:
        from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations.root_summary import (
            recompute_root_summary,
        )

        recompute_root_summary(conn, ROOT)
        conn.commit()
    finally:
        conn.close()


@pytest.mark.asyncio
async def test_the_latest_result_keeps_markdown_and_line_breaks(ks):
    await _chain(ks, 1)
    markdown = "## Findings\n\n- Revenue grew\n- Costs fell\n\n**Next step:** send it."
    _set_result(ks, ROOT, {"message": markdown})
    details = await get_entity_details(ks.db_path, await _task_entity_id(ks))
    result = details["latest_result"]
    assert result["text"] == markdown
    assert result["truncated"] is False
    assert result["turn_number"] == 1
    assert result["turn_count"] == 1
    assert result["is_latest_turn"] is True
    assert result["turn_id"] == ROOT


@pytest.mark.asyncio
async def test_the_newest_turn_with_text_wins_and_says_when_it_is_not_the_newest_turn(ks):
    await _chain(ks, 3)
    _set_result(ks, ROOT, {"message": "First answer"})
    _set_result(ks, f"{ROOT}-t1", {"message": "Second answer"})
    details = await get_entity_details(ks.db_path, await _task_entity_id(ks))
    result = details["latest_result"]
    assert result["text"] == "Second answer"
    assert result["turn_number"] == 2
    assert result["turn_count"] == 3
    assert result["is_latest_turn"] is False
    assert result["turn_id"] == f"{ROOT}-t1"


@pytest.mark.asyncio
async def test_a_task_with_no_result_text_has_no_latest_result(ks):
    await _chain(ks, 2)
    _set_result(ks, ROOT, {"files": [{"name": "report.pdf"}]})
    details = await get_entity_details(ks.db_path, await _task_entity_id(ks))
    assert details["latest_result"] is None


@pytest.mark.asyncio
async def test_a_very_long_result_is_cut_and_says_so(ks):
    await _chain(ks, 1)
    _set_result(ks, ROOT, {"message": "x" * (LATEST_RESULT_MAX_CHARS + 500)})
    details = await get_entity_details(ks.db_path, await _task_entity_id(ks))
    result = details["latest_result"]
    assert result["truncated"] is True
    assert len(result["text"]) == LATEST_RESULT_MAX_CHARS


@pytest.mark.asyncio
async def test_a_malformed_result_column_is_skipped_not_raised(ks):
    await _chain(ks, 2)
    _set_result(ks, ROOT, {"message": "Good older answer"})
    conn = sqlite3.connect(ks.db_path)
    try:
        conn.execute("UPDATE agent_tasks SET result_data = '{not json' WHERE id = ?", (f"{ROOT}-t1",))
        conn.commit()
    finally:
        conn.close()
    details = await get_entity_details(ks.db_path, await _task_entity_id(ks))
    assert details["latest_result"]["text"] == "Good older answer"
    assert details["latest_result"]["turn_number"] == 1


@pytest.mark.asyncio
async def test_only_agent_tasks_carry_a_latest_result(ks):
    await _chain(ks, 1)
    _set_result(ks, ROOT, {"message": "An answer"})
    service = EntityGraphService(ks)
    await service.define_entity_type(type_key="client", label="Client", plural_label="Clients", is_hub=True)
    client = await service.resolve_record_entity(entity_type="client", display_name="Acme Corp")
    details = await get_entity_details(ks.db_path, client["id"])
    assert details["latest_result"] is None
