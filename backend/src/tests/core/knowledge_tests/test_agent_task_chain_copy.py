"""A follow-up no longer stores a copy of every earlier turn, and still runs with the history it needs."""

from __future__ import annotations

import json
import sqlite3
from contextlib import closing

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations.chain_copy import without_chain_copy
from api.services.agent_processing.lifecycle.submission.chain_history import (
    CHAIN_HISTORY_KEY,
    chain_agent_task_artifacts,
    turns_before,
    with_chain_history,
)

COPY = {CHAIN_HISTORY_KEY: [{"id": "t0", "result": {"data": "x" * 100}}], "model_id": "m", "reference_paths": ["/a"]}


def _stored_artifacts(service: SQLiteKnowledgeService, task_id: str) -> dict:
    with closing(sqlite3.connect(service.db_path)) as conn:
        return json.loads(conn.execute("SELECT accumulated_artifacts FROM agent_tasks WHERE id = ?", (task_id,)).fetchone()[0])


async def _build_chain(service: SQLiteKnowledgeService, length: int) -> list[str]:
    ids = []
    for index in range(length):
        task_id = f"t{index}"
        await service.store_agent_task(
            agent_task_id=task_id,
            original_prompt=f"prompt {index}",
            transcribed_prompt=f"prompt {index}",
            status="completed",
            root_task_id="t0" if index else None,
            previous_task_id=f"t{index - 1}" if index else None,
            chain_sequence_number=index,
            accumulated_artifacts={"model_id": "m"},
        )
        await service.update_agent_task_status(task_id, "completed", result_data={"message": f"answer {index}", "data": "y" * 50})
        ids.append(task_id)
    return ids


def test_the_copy_is_removed_and_the_other_keys_are_kept_without_changing_the_input() -> None:
    original = {key: (list(value) if isinstance(value, list) else value) for key, value in COPY.items()}

    cleaned = without_chain_copy(COPY)

    assert cleaned == {"model_id": "m", "reference_paths": ["/a"]}
    assert COPY == original, "The run in progress still uses the dictionary that was passed in"


@pytest.mark.parametrize("value", [None, {}, {"model_id": "m"}, "not a dict", ["a"]])
def test_values_without_a_copy_pass_through_untouched(value) -> None:
    assert without_chain_copy(value) is value


@pytest.mark.asyncio
async def test_storing_a_follow_up_drops_the_copy_and_keeps_its_other_artifacts(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")

    await service.store_agent_task(
        agent_task_id="t1",
        original_prompt="p",
        transcribed_prompt="p",
        root_task_id="t0",
        previous_task_id="t0",
        chain_sequence_number=1,
        accumulated_artifacts=COPY,
    )

    assert _stored_artifacts(service, "t1") == {"model_id": "m", "reference_paths": ["/a"]}


@pytest.mark.asyncio
async def test_updating_artifacts_drops_the_copy_too(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    await service.store_agent_task(agent_task_id="t1", original_prompt="p", transcribed_prompt="p")

    # The retry route updates artifacts through the component service, which is the one that accepts them.
    await service.agent_task_service.update_agent_task_status(agent_task_id="t1", status="completed", accumulated_artifacts=COPY)

    assert CHAIN_HISTORY_KEY not in _stored_artifacts(service, "t1")


@pytest.mark.asyncio
async def test_a_long_chain_stores_only_its_own_artifacts_in_every_row(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    ids = await _build_chain(service, 6)

    for task_id in ids:
        assert _stored_artifacts(service, task_id) == {"model_id": "m"}


@pytest.mark.asyncio
async def test_a_follow_up_gets_the_turns_before_it_built_from_the_chain(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    await _build_chain(service, 5)
    task = await service.get_agent_task("t3")

    artifacts = await with_chain_history(service, task, task.accumulated_artifacts)

    history = artifacts[CHAIN_HISTORY_KEY]
    assert [turn["id"] for turn in history] == ["t0", "t1", "t2"], "Turns before this one, not itself and not the turn after it"
    assert [turn["sequence"] for turn in history] == [0, 1, 2]
    assert history[1]["text"] == "prompt 1"
    assert history[1]["result"]["message"] == "answer 1"
    assert set(history[0]) == {"id", "root_task_id", "previous_task_id", "sequence", "text", "timestamp", "status", "result"}
    assert artifacts["model_id"] == "m"
    assert CHAIN_HISTORY_KEY not in task.accumulated_artifacts, "The stored dictionary is not changed"


@pytest.mark.asyncio
async def test_the_rebuilt_history_matches_what_the_stored_copy_used_to_hold(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    await _build_chain(service, 4)
    chain = await service.get_agent_task_chain("t0")
    old_stored_copy = chain_agent_task_artifacts(chain[:3])
    task = await service.get_agent_task("t3")

    rebuilt = (await with_chain_history(service, task, task.accumulated_artifacts))[CHAIN_HISTORY_KEY]

    assert rebuilt == old_stored_copy


@pytest.mark.asyncio
async def test_a_root_task_has_no_history_to_build(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    await _build_chain(service, 3)
    root = await service.get_agent_task("t0")

    artifacts = await with_chain_history(service, root, root.accumulated_artifacts)

    assert CHAIN_HISTORY_KEY not in artifacts


@pytest.mark.asyncio
async def test_a_row_stored_before_the_change_keeps_its_own_copy(tmp_path) -> None:
    service = SQLiteKnowledgeService(tmp_path / "db.sqlite3")
    await _build_chain(service, 3)
    legacy = await service.get_agent_task("t2")
    legacy_artifacts = {"model_id": "m", CHAIN_HISTORY_KEY: [{"id": "t0", "result": {"old": "snapshot"}}]}

    artifacts = await with_chain_history(service, legacy, legacy_artifacts)

    assert artifacts is legacy_artifacts


@pytest.mark.asyncio
async def test_a_follow_up_whose_chain_cannot_be_read_gets_no_history_and_no_error() -> None:
    class EmptyChain:
        async def get_agent_task_chain(self, root_task_id):
            return []

    class Task:
        id = "t1"
        previous_task_id = "t0"
        root_task_id = "t0"
        chain_sequence_number = 1

    artifacts = {"model_id": "m"}

    assert await with_chain_history(EmptyChain(), Task(), artifacts) == artifacts


def test_a_task_without_a_sequence_number_counts_every_other_turn_as_earlier() -> None:
    class Turn:
        def __init__(self, turn_id, sequence):
            self.id = turn_id
            self.chain_sequence_number = sequence

    class Current:
        id = "c"
        chain_sequence_number = None

    earlier = turns_before([Turn("a", 0), Turn("c", 5), Turn("b", 1)], Current())

    assert [turn.id for turn in earlier] == ["a", "b"]
