import sqlite3

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.schema_management.agent_tasks.migrations import (
    migrate_agent_tasks_table,
)
from api.dependencies import get_sqlite_knowledge_service
from api.routes.agent_tasks import composer_draft_routes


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


def _stored_column(database, task_id):
    with sqlite3.connect(database.db_path) as conn:
        return conn.execute("SELECT composer_drafts FROM agent_tasks WHERE id = ?", (task_id,)).fetchone()[0]


@pytest.fixture
def database(tmp_path):
    return SQLiteKnowledgeService(tmp_path / "drafts.db")


@pytest.fixture
def client(database):
    app = FastAPI()
    app.include_router(composer_draft_routes.router, prefix="/api/v1/agent-tasks")
    app.dependency_overrides[get_sqlite_knowledge_service] = lambda: database
    return TestClient(app)


def test_the_migration_adds_the_column_idempotently(tmp_path):
    database = SQLiteKnowledgeService(tmp_path / "legacy.db")
    with sqlite3.connect(database.db_path) as conn:
        conn.execute("ALTER TABLE agent_tasks DROP COLUMN composer_drafts")
        conn.row_factory = sqlite3.Row
        migrate_agent_tasks_table(conn)
        migrate_agent_tasks_table(conn)
        columns = {row[1] for row in conn.execute("PRAGMA table_info(agent_tasks)")}
    assert "composer_drafts" in columns


@pytest.mark.asyncio
async def test_a_draft_is_saved_on_the_root_and_read_back_from_any_turn_of_the_chain(database):
    await _store(database, "root")
    await _store(database, "turn2", root_task_id="root", previous_task_id="root", sequence=1)
    service = database.agent_task_service

    assert await service.get_composer_drafts("turn2") == {}
    assert await service.set_composer_draft("turn2", "follow-up", "<b>Next</b>", ["/tmp/a.txt"]) == "ok"

    expected = {"follow-up": {"html": "<b>Next</b>", "reference_paths": ["/tmp/a.txt"]}}
    assert await service.get_composer_drafts("root") == expected
    assert await service.get_composer_drafts("turn2") == expected
    assert _stored_column(database, "turn2") is None
    assert _stored_column(database, "root") is not None


@pytest.mark.asyncio
async def test_the_two_boxes_keep_separate_drafts(database):
    await _store(database, "root")
    service = database.agent_task_service
    await service.set_composer_draft("root", "follow-up", "Follow up text", [])
    await service.set_composer_draft("root", "note", "Note text", [])

    drafts = await service.get_composer_drafts("root")
    assert drafts["follow-up"]["html"] == "Follow up text"
    assert drafts["note"]["html"] == "Note text"

    await service.set_composer_draft("root", "note", "", [])
    assert list((await service.get_composer_drafts("root")).keys()) == ["follow-up"]


@pytest.mark.asyncio
async def test_emptying_the_last_draft_returns_the_column_to_null(database):
    await _store(database, "root")
    service = database.agent_task_service
    await service.set_composer_draft("root", "follow-up", "Something", [])
    assert _stored_column(database, "root") is not None

    await service.set_composer_draft("root", "follow-up", "", [])
    assert _stored_column(database, "root") is None
    assert await service.get_composer_drafts("root") == {}


@pytest.mark.asyncio
async def test_a_draft_that_holds_only_attachments_is_kept(database):
    await _store(database, "root")
    service = database.agent_task_service
    await service.set_composer_draft("root", "follow-up", "", ["/tmp/report.pdf"])
    assert await service.get_composer_drafts("root") == {
        "follow-up": {"html": "", "reference_paths": ["/tmp/report.pdf"]}
    }


@pytest.mark.asyncio
async def test_reference_paths_are_cleaned_deduplicated_and_capped(database):
    await _store(database, "root")
    service = database.agent_task_service
    paths = ["  /tmp/a  ", "/tmp/a", "", "/tmp/with\nnewline", "x" * 2000] + [f"/tmp/file{i}" for i in range(40)]
    await service.set_composer_draft("root", "follow-up", "Text", paths)

    saved = (await service.get_composer_drafts("root"))["follow-up"]["reference_paths"]
    assert saved[0] == "/tmp/a"
    assert saved.count("/tmp/a") == 1
    assert all("\n" not in path and len(path) <= 1024 for path in saved)
    assert len(saved) == 20


@pytest.mark.asyncio
async def test_special_characters_and_unicode_survive_the_round_trip(database):
    await _store(database, "root")
    html = '<p>Quote " and \' and \\ and <code>&lt;tag&gt;</code> and 日本語 and 🙂 and \u2028</p>'
    service = database.agent_task_service
    await service.set_composer_draft("root", "follow-up", html, [])
    assert (await service.get_composer_drafts("root"))["follow-up"]["html"] == html


@pytest.mark.asyncio
async def test_a_missing_task_and_an_unknown_kind_are_refused(database):
    service = database.agent_task_service
    assert await service.get_composer_drafts("nope") is None
    assert await service.set_composer_draft("nope", "follow-up", "Text", []) == "not_found"
    await _store(database, "root")
    assert await service.set_composer_draft("root", "other", "Text", []) == "invalid_kind"


@pytest.mark.asyncio
async def test_an_unreadable_stored_value_reads_as_no_draft_and_is_replaced_by_the_next_write(database):
    await _store(database, "root")
    with sqlite3.connect(database.db_path) as conn:
        conn.execute("UPDATE agent_tasks SET composer_drafts = ? WHERE id = ?", ("{not json", "root"))
    service = database.agent_task_service
    assert await service.get_composer_drafts("root") == {}
    await service.set_composer_draft("root", "note", "Fresh", [])
    assert (await service.get_composer_drafts("root"))["note"]["html"] == "Fresh"


@pytest.mark.asyncio
async def test_writing_a_draft_does_not_change_the_row_timestamps(database):
    await _store(database, "root")
    with sqlite3.connect(database.db_path) as conn:
        before = conn.execute("SELECT updated_at, last_turn_timestamp FROM agent_tasks WHERE id = 'root'").fetchone()
    await database.agent_task_service.set_composer_draft("root", "follow-up", "Typing", [])
    with sqlite3.connect(database.db_path) as conn:
        after = conn.execute("SELECT updated_at, last_turn_timestamp FROM agent_tasks WHERE id = 'root'").fetchone()
    assert after == before


@pytest.mark.asyncio
async def test_the_routes_save_read_clear_and_refuse(database, client):
    await _store(database, "root")

    assert client.get("/api/v1/agent-tasks/composer-drafts/root").json() == {"drafts": {}}
    saved = client.put(
        "/api/v1/agent-tasks/composer-drafts/root/follow-up",
        json={"html": "<p>Hello</p>", "reference_paths": ["/tmp/a"]},
    )
    assert saved.status_code == 200 and saved.json() == {"success": True}
    assert client.get("/api/v1/agent-tasks/composer-drafts/root").json() == {
        "drafts": {"follow-up": {"html": "<p>Hello</p>", "reference_paths": ["/tmp/a"]}}
    }

    cleared = client.put("/api/v1/agent-tasks/composer-drafts/root/follow-up", json={"html": "", "reference_paths": []})
    assert cleared.status_code == 200
    assert client.get("/api/v1/agent-tasks/composer-drafts/root").json() == {"drafts": {}}

    assert client.put("/api/v1/agent-tasks/composer-drafts/root/bogus", json={"html": "x"}).status_code == 422
    assert client.put("/api/v1/agent-tasks/composer-drafts/missing/note", json={"html": "x"}).status_code == 404
    assert client.get("/api/v1/agent-tasks/composer-drafts/missing").status_code == 404
    too_long = client.put("/api/v1/agent-tasks/composer-drafts/root/note", json={"html": "x" * 200_001})
    assert too_long.status_code == 422
    too_many = client.put(
        "/api/v1/agent-tasks/composer-drafts/root/note",
        json={"html": "x", "reference_paths": [f"/tmp/{i}" for i in range(21)]},
    )
    assert too_many.status_code == 422
