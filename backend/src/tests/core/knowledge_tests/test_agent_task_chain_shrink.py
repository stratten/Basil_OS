"""Shrinking old follow-up rows drops only copies the run-time rebuild reproduces exactly, and never touches what it cannot reproduce."""

from __future__ import annotations

import json
import os
import sqlite3
from contextlib import closing

import pytest

from api.core import agent_task_chain_shrink as shrink_module
from api.core.agent_task_chain_history import CHAIN_HISTORY_KEY, chain_agent_task_artifacts
from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.agent_processing.lifecycle.submission.chain_history import with_chain_history

BIG = "z" * 20_000


async def _legacy_chain(tmp_path, length: int = 5, final_status: str = "completed") -> SQLiteKnowledgeService:
    """A chain as it was stored before the change: every follow-up row holds a copy of all the turns before it."""
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    for index in range(length):
        await service.store_agent_task(
            agent_task_id=f"t{index}",
            original_prompt=f"prompt {index}",
            transcribed_prompt=f"prompt {index}",
            status="completed",
            root_task_id="t0" if index else None,
            previous_task_id=f"t{index - 1}" if index else None,
            chain_sequence_number=index,
            accumulated_artifacts={"model_id": "m", "reference_paths": ["/a"]},
        )
        await service.update_agent_task_status(f"t{index}", "completed", result_data={"message": f"answer {index}", "data": BIG})
    chain = await service.get_agent_task_chain("t0")
    for index in range(1, length):
        copy = chain_agent_task_artifacts(chain[:index])
        _set_artifacts(service, f"t{index}", {"model_id": "m", "reference_paths": ["/a"], CHAIN_HISTORY_KEY: copy})
    if final_status != "completed":
        _execute(service, "UPDATE agent_tasks SET status = ? WHERE id = ?", (final_status, f"t{length - 1}"))
    return service


def _execute(service: SQLiteKnowledgeService, sql: str, params: tuple = ()) -> None:
    with closing(sqlite3.connect(service.db_path)) as conn:
        conn.execute(sql, params)
        conn.commit()


def _set_artifacts(service: SQLiteKnowledgeService, task_id: str, artifacts: dict) -> None:
    _execute(service, "UPDATE agent_tasks SET accumulated_artifacts = ? WHERE id = ?", (json.dumps(artifacts), task_id))


def _artifacts(service: SQLiteKnowledgeService, task_id: str) -> dict:
    with closing(sqlite3.connect(service.db_path)) as conn:
        return json.loads(conn.execute("SELECT accumulated_artifacts FROM agent_tasks WHERE id = ?", (task_id,)).fetchone()[0])


def _column_bytes(service: SQLiteKnowledgeService) -> int:
    with closing(sqlite3.connect(service.db_path)) as conn:
        return conn.execute("SELECT SUM(LENGTH(CAST(accumulated_artifacts AS BLOB))) FROM agent_tasks").fetchone()[0]


def _updated_at(service: SQLiteKnowledgeService) -> list:
    with closing(sqlite3.connect(service.db_path)) as conn:
        return conn.execute("SELECT id, updated_at FROM agent_tasks ORDER BY id").fetchall()


@pytest.mark.asyncio
async def test_a_dry_run_reports_the_saving_and_changes_nothing(tmp_path) -> None:
    service = await _legacy_chain(tmp_path)
    before = _column_bytes(service)
    snapshot = [_artifacts(service, f"t{i}") for i in range(5)]

    report = shrink_module.shrink(str(service.db_path), apply=False, pause_seconds=0)

    assert report.rows_with_copy == 4
    assert report.items_dropped == 1 + 2 + 3 + 4
    assert report.items_preserved == 0
    assert report.bytes_before == before - len(json.dumps(snapshot[0]))  # the root row holds no copy
    assert report.bytes_after < report.bytes_before / 3
    assert report.rows_shrunk == 0
    assert _column_bytes(service) == before
    assert [_artifacts(service, f"t{i}") for i in range(5)] == snapshot


@pytest.mark.asyncio
async def test_applying_removes_every_copy_and_keeps_the_other_artifacts(tmp_path) -> None:
    service = await _legacy_chain(tmp_path)
    before = _column_bytes(service)

    report = shrink_module.shrink(str(service.db_path), apply=True, pause_seconds=0)

    assert report.rows_shrunk == 4
    for index in range(5):
        assert _artifacts(service, f"t{index}") == {"model_id": "m", "reference_paths": ["/a"]}
    assert _column_bytes(service) < before / 3


@pytest.mark.asyncio
async def test_a_shrunk_follow_up_runs_with_exactly_the_history_its_copy_held(tmp_path) -> None:
    service = await _legacy_chain(tmp_path)
    old_copies = {f"t{i}": _artifacts(service, f"t{i}")[CHAIN_HISTORY_KEY] for i in range(1, 5)}

    shrink_module.shrink(str(service.db_path), apply=True, pause_seconds=0)

    for task_id, old in old_copies.items():
        task = await service.get_agent_task(task_id)
        rebuilt = (await with_chain_history(service, task, task.accumulated_artifacts))[CHAIN_HISTORY_KEY]
        assert rebuilt == old, task_id


@pytest.mark.asyncio
async def test_applying_does_not_change_updated_at_or_any_other_column(tmp_path) -> None:
    service = await _legacy_chain(tmp_path)
    stamps = _updated_at(service)
    with closing(sqlite3.connect(service.db_path)) as conn:
        others = conn.execute("SELECT id, status, result_data, transcribed_prompt, chain_sequence_number FROM agent_tasks ORDER BY id").fetchall()

    shrink_module.shrink(str(service.db_path), apply=True, pause_seconds=0)

    assert _updated_at(service) == stamps
    with closing(sqlite3.connect(service.db_path)) as conn:
        assert conn.execute("SELECT id, status, result_data, transcribed_prompt, chain_sequence_number FROM agent_tasks ORDER BY id").fetchall() == others


@pytest.mark.asyncio
async def test_a_copied_result_that_was_replaced_later_is_kept_and_the_rest_is_dropped(tmp_path) -> None:
    service = await _legacy_chain(tmp_path)
    _execute(service, "UPDATE agent_tasks SET result_data = ? WHERE id = 't1'", (json.dumps({"message": "replaced afterward"}),))

    report = shrink_module.shrink(str(service.db_path), apply=True, pause_seconds=0)

    kept = _artifacts(service, "t4")[shrink_module.PRESERVED_KEY]
    assert [item["id"] for item in kept] == ["t1"]
    assert kept[0]["result"]["message"] == "answer 1", "The original result survives only in the copy, so the copy of it is kept"
    assert CHAIN_HISTORY_KEY not in _artifacts(service, "t4")
    assert report.items_preserved == 3, "Rows t2, t3 and t4 each held a copy of t1, and t2 is the first that did"
    assert _artifacts(service, "t1") == {"model_id": "m", "reference_paths": ["/a"]}


@pytest.mark.asyncio
async def test_a_copy_of_a_turn_whose_row_was_deleted_is_kept(tmp_path) -> None:
    service = await _legacy_chain(tmp_path)
    _execute(service, "DELETE FROM agent_tasks WHERE id = 't2'")

    shrink_module.shrink(str(service.db_path), apply=True, pause_seconds=0)

    kept = _artifacts(service, "t4")[shrink_module.PRESERVED_KEY]
    assert [item["id"] for item in kept] == ["t2"]
    assert kept[0]["result"]["message"] == "answer 2"


@pytest.mark.asyncio
async def test_a_task_that_is_not_finished_is_left_alone(tmp_path) -> None:
    service = await _legacy_chain(tmp_path, final_status="processing")
    before = _artifacts(service, "t4")

    report = shrink_module.shrink(str(service.db_path), apply=True, pause_seconds=0)

    assert _artifacts(service, "t4") == before
    assert report.skipped == {"task is not finished": 1}
    assert report.rows_shrunk == 3


@pytest.mark.asyncio
async def test_a_row_that_changed_while_the_tool_was_running_is_not_overwritten(tmp_path) -> None:
    service = await _legacy_chain(tmp_path)
    original_apply = shrink_module._apply_batch

    def change_a_row_first(conn, batch, report):
        _set_artifacts(service, "t3", {"model_id": "newer", "added_by": "the backend"})
        original_apply(conn, batch, report)

    shrink_module._apply_batch = change_a_row_first
    try:
        report = shrink_module.shrink(str(service.db_path), apply=True, batch_size=100, pause_seconds=0)
    finally:
        shrink_module._apply_batch = original_apply

    assert _artifacts(service, "t3") == {"model_id": "newer", "added_by": "the backend"}
    assert report.rows_changed_while_running == 1
    assert report.rows_shrunk == 3


@pytest.mark.asyncio
async def test_running_it_twice_changes_nothing_the_second_time(tmp_path) -> None:
    service = await _legacy_chain(tmp_path)
    shrink_module.shrink(str(service.db_path), apply=True, pause_seconds=0)
    after_first = _column_bytes(service)

    report = shrink_module.shrink(str(service.db_path), apply=True, pause_seconds=0)

    assert report.rows_with_copy == 0
    assert report.rows_shrunk == 0
    assert _column_bytes(service) == after_first


@pytest.mark.asyncio
async def test_a_malformed_row_is_skipped_and_the_rest_still_shrink(tmp_path) -> None:
    service = await _legacy_chain(tmp_path)
    _execute(service, "UPDATE agent_tasks SET accumulated_artifacts = ? WHERE id = 't2'", ('{"chain_agentTasks": [',))

    report = shrink_module.shrink(str(service.db_path), apply=True, pause_seconds=0)

    assert report.skipped == {"artifacts are not valid JSON": 1}
    assert _artifacts_text(service, "t2") == '{"chain_agentTasks": ['
    assert CHAIN_HISTORY_KEY not in _artifacts(service, "t3")


def _artifacts_text(service: SQLiteKnowledgeService, task_id: str) -> str:
    with closing(sqlite3.connect(service.db_path)) as conn:
        return conn.execute("SELECT accumulated_artifacts FROM agent_tasks WHERE id = ?", (task_id,)).fetchone()[0]


@pytest.mark.asyncio
async def test_a_staged_run_stops_after_the_requested_number_of_rows(tmp_path) -> None:
    service = await _legacy_chain(tmp_path)

    report = shrink_module.shrink(str(service.db_path), apply=True, pause_seconds=0, max_rows=2)

    assert report.rows_shrunk == 2
    remaining = [i for i in range(1, 5) if CHAIN_HISTORY_KEY in _artifacts(service, f"t{i}")]
    assert len(remaining) == 2


@pytest.mark.asyncio
async def test_a_backup_is_a_complete_copy_and_an_existing_file_is_never_overwritten(tmp_path) -> None:
    service = await _legacy_chain(tmp_path)
    target = str(tmp_path / "backup.sqlite3")

    size = shrink_module.backup(str(service.db_path), target)

    assert size > 0
    with closing(sqlite3.connect(target)) as conn:
        assert conn.execute("SELECT COUNT(*) FROM agent_tasks").fetchone()[0] == 5
        copy = json.loads(conn.execute("SELECT accumulated_artifacts FROM agent_tasks WHERE id = 't4'").fetchone()[0])
        assert len(copy[CHAIN_HISTORY_KEY]) == 4
    with pytest.raises(RuntimeError, match="already exists"):
        shrink_module.backup(str(service.db_path), target)


@pytest.mark.asyncio
async def test_vacuum_returns_the_space_and_leaves_the_data_intact(tmp_path) -> None:
    service = await _legacy_chain(tmp_path, length=12)
    shrink_module.shrink(str(service.db_path), apply=True, pause_seconds=0)
    size_before = os.path.getsize(service.db_path)

    outcome = shrink_module.vacuum(str(service.db_path), lister=lambda path: [])

    assert outcome["bytes_before"] == size_before
    assert outcome["bytes_after"] < size_before
    assert _artifacts(service, "t11") == {"model_id": "m", "reference_paths": ["/a"]}
    with closing(sqlite3.connect(service.db_path)) as conn:
        assert conn.execute("PRAGMA quick_check").fetchone()[0] == "ok"
        assert conn.execute("SELECT COUNT(*) FROM agent_tasks").fetchone()[0] == 12


@pytest.mark.asyncio
async def test_vacuum_refuses_while_another_process_has_the_database_open(tmp_path) -> None:
    service = await _legacy_chain(tmp_path)
    size_before = os.path.getsize(service.db_path)

    with pytest.raises(RuntimeError, match="Other processes have the database open"):
        shrink_module.vacuum(str(service.db_path), lister=lambda path: [os.getpid(), 4242])

    assert os.path.getsize(service.db_path) == size_before


def test_this_process_is_not_counted_as_another_holder() -> None:
    assert shrink_module.other_processes_with_file_open("/x", lister=lambda path: [os.getpid(), 7, 7]) == [7]
