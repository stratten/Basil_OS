import sqlite3
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations.rename_operations import (
    MAX_TASK_TITLE_LENGTH,
    normalize_task_title,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.schema_management.agent_tasks.migrations import (
    migrate_agent_tasks_table,
)
from api.routes.agent_tasks import rename_routes
from api.routes.agent_tasks.rename_routes import RenameAgentTaskRequest


async def _store(database, task_id, *, root_task_id=None, previous_task_id=None, sequence=0):
    await database.store_agent_task(
        agent_task_id=task_id,
        original_prompt=f"Request {task_id}",
        transcribed_prompt=f"Request {task_id}",
        status="completed",
        root_task_id=root_task_id,
        previous_task_id=previous_task_id,
        chain_sequence_number=sequence,
    )


async def _summary_title(database, task_id):
    summaries = await database.agent_task_service.list_recent_agent_task_summaries()
    return next(summary["title"] for summary in summaries if summary["id"] == task_id)


def _row(database, task_id):
    with sqlite3.connect(database.db_path) as conn:
        return conn.execute("SELECT title, title_is_custom FROM agent_tasks WHERE id = ?", (task_id,)).fetchone()


@pytest.fixture
def database(tmp_path):
    return SQLiteKnowledgeService(tmp_path / "rename.db")


def test_normalize_collapses_whitespace_caps_the_length_and_empties_a_blank_title():
    assert normalize_task_title("  Weekly \n  budget\treview  ") == "Weekly budget review"
    assert normalize_task_title("   \n\t ") == ""
    assert len(normalize_task_title("x" * 500)) == MAX_TASK_TITLE_LENGTH
    assert normalize_task_title("x" * (MAX_TASK_TITLE_LENGTH - 1) + " " + "y" * 20).endswith("x")


def test_migration_adds_title_is_custom_idempotently_with_every_existing_row_unflagged(tmp_path):
    database = SQLiteKnowledgeService(tmp_path / "legacy.db")
    with sqlite3.connect(database.db_path) as conn:
        conn.execute(
            "INSERT INTO agent_tasks (id, original_prompt, transcribed_prompt, status, timestamp) VALUES ('old', 'Old', 'Old', 'completed', '2026-01-01 00:00:00')"
        )
        conn.execute("ALTER TABLE agent_tasks DROP COLUMN title_is_custom")
        assert "title_is_custom" not in {row[1] for row in conn.execute("PRAGMA table_info(agent_tasks)")}
        conn.row_factory = sqlite3.Row
        migrate_agent_tasks_table(conn)
        migrate_agent_tasks_table(conn)
        assert "title_is_custom" in {row[1] for row in conn.execute("PRAGMA table_info(agent_tasks)")}
        assert conn.execute("SELECT title_is_custom FROM agent_tasks WHERE id = 'old'").fetchone()[0] == 0


@pytest.mark.asyncio
async def test_renaming_from_a_follow_up_turn_writes_the_root_title_and_shows_in_the_list(database):
    await _store(database, "root")
    await _store(database, "leaf", root_task_id="root", previous_task_id="root", sequence=1)

    outcome, renamed_root = await database.agent_task_service.rename_agent_task_chain("leaf", "Launch checklist")

    assert (outcome, renamed_root) == ("ok", "root")
    assert _row(database, "root") == ("Launch checklist", 1)
    assert _row(database, "leaf")[1] == 0
    assert await _summary_title(database, "root") == "Launch checklist"


@pytest.mark.asyncio
async def test_renaming_an_unknown_task_reports_not_found_and_changes_nothing(database):
    await _store(database, "root")

    outcome, renamed_root = await database.agent_task_service.rename_agent_task_chain("missing", "Anything")

    assert (outcome, renamed_root) == ("not_found", None)
    assert _row(database, "root")[1] == 0


@pytest.mark.asyncio
async def test_a_generated_title_never_replaces_a_title_the_person_typed_but_still_replaces_another_generated_one(database):
    await _store(database, "root")
    mutations = database.agent_task_service._mutations

    assert await mutations.update_agent_task_title("root", "Generated one") is True
    assert await mutations.update_agent_task_title("root", "Generated two") is True
    await database.agent_task_service.rename_agent_task_chain("root", "My title")
    assert await mutations.update_agent_task_title("root", "Generated three") is False

    assert _row(database, "root") == ("My title", 1)


@pytest.mark.asyncio
async def test_the_route_saves_the_cleaned_title_and_tells_other_windows_about_the_root(database):
    await _store(database, "root")
    await _store(database, "leaf", root_task_id="root", previous_task_id="root", sequence=1)
    broadcast = AsyncMock()

    response = await rename_routes.rename_agent_task(
        "leaf",
        RenameAgentTaskRequest(title="  Launch   checklist \n"),
        knowledge_service=database,
        submission_service=SimpleNamespace(broadcast=broadcast),
    )

    assert response.success is True and response.title == "Launch checklist"
    assert _row(database, "root")[0] == "Launch checklist"
    broadcast.assert_awaited_once_with(
        {"event_type": "agent_task_title", "agent_task_id": "root", "title": "Launch checklist", "custom": True}
    )


@pytest.mark.asyncio
async def test_the_route_refuses_a_blank_title_with_422_and_an_unknown_task_with_404(database):
    await _store(database, "root")
    broadcast = AsyncMock()
    submission = SimpleNamespace(broadcast=broadcast)

    with pytest.raises(HTTPException) as blank:
        await rename_routes.rename_agent_task(
            "root", RenameAgentTaskRequest(title=" \n "), knowledge_service=database, submission_service=submission
        )
    with pytest.raises(HTTPException) as missing:
        await rename_routes.rename_agent_task(
            "missing", RenameAgentTaskRequest(title="Fine"), knowledge_service=database, submission_service=submission
        )

    assert blank.value.status_code == 422
    assert missing.value.status_code == 404
    assert _row(database, "root")[1] == 0
    broadcast.assert_not_awaited()


@pytest.mark.asyncio
async def test_the_title_is_saved_even_when_telling_other_windows_fails(database):
    await _store(database, "root")
    broadcast = AsyncMock(side_effect=RuntimeError("socket closed"))

    response = await rename_routes.rename_agent_task(
        "root",
        RenameAgentTaskRequest(title="Still saved"),
        knowledge_service=database,
        submission_service=SimpleNamespace(broadcast=broadcast),
    )

    assert response.title == "Still saved"
    assert _row(database, "root") == ("Still saved", 1)
