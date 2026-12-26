import sqlite3
from datetime import datetime, timedelta, timezone

import pytest
import pytest_asyncio

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.routes.agent_tasks import detail_builder
from api.routes.agent_tasks.detail_cache import AgentTurnShapeCache

TURN_IDS = ["t0", "t1", "t2", "t3", "t4", "t5"]


class _Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


class _RecordingService:
    """Wraps the real agent task service and records which turns each read asked for."""

    def __init__(self, real):
        self._real = real
        self.chain_reads = []
        self.root_reads = 0

    def __getattr__(self, name):
        return getattr(self._real, name)

    async def get_agent_task(self, agent_task_id):
        self.root_reads += 1
        return await self._real.get_agent_task(agent_task_id)

    async def get_agent_task_chain_for_detail(self, root_task_id, only_ids=None):
        self.chain_reads.append(None if only_ids is None else sorted(only_ids))
        return await self._real.get_agent_task_chain_for_detail(root_task_id, only_ids)


def _recording(database):
    service = _RecordingService(database.agent_task_service)
    knowledge = type("Knowledge", (), {"agent_task_service": service})()
    return knowledge, service


async def _no_cards(task_id):
    return []


def _backdate(db_path, seconds: int = 3600) -> None:
    stamp = (datetime.now(timezone.utc) - timedelta(seconds=seconds)).strftime("%Y-%m-%d %H:%M:%S")
    with sqlite3.connect(db_path) as conn:
        conn.execute("UPDATE agent_tasks SET updated_at = ?", (stamp,))


def _write(db_path, task_id: str, status: str) -> None:
    with sqlite3.connect(db_path) as conn:
        conn.execute("UPDATE agent_tasks SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (status, task_id))


async def _store_turn(database, sequence: int, status: str = "completed") -> None:
    task_id = f"t{sequence}"
    await database.store_agent_task(
        agent_task_id=task_id,
        original_prompt=f"Request {task_id}",
        transcribed_prompt=f"Request {task_id}",
        status=status,
        root_task_id=None if sequence == 0 else "t0",
        previous_task_id=None if sequence == 0 else f"t{sequence - 1}",
        chain_sequence_number=sequence,
    )
    await database.agent_task_service.update_execution_timeline(
        task_id,
        [
            {"id": f"{task_id}-note", "type": "step", "timestamp": "2026-01-01T00:00:01Z", "content": "Reading", "detail_kind": "step_note"},
            {"id": f"{task_id}-final", "type": "step", "timestamp": "2026-01-01T00:00:04Z", "content": "Done", "detail_kind": "final_summary"},
        ],
    )


@pytest_asyncio.fixture
async def working_chain(tmp_path):
    """Five finished turns that were last written long ago, and a sixth turn that is still working."""
    db_path = tmp_path / "turn_cache.db"
    database = SQLiteKnowledgeService(db_path)
    for sequence in range(5):
        await _store_turn(database, sequence)
    await _store_turn(database, 5, status="in_progress")
    _backdate(db_path)
    _write(db_path, "t5", "in_progress")
    return database, db_path


@pytest.fixture(autouse=True)
def _fresh_caches():
    detail_builder.DETAIL_CACHE.clear()
    detail_builder.TURN_CACHE.clear()
    yield
    detail_builder.DETAIL_CACHE.clear()
    detail_builder.TURN_CACHE.clear()


async def _load(knowledge, lean=True):
    return (await detail_builder.load_agent_task_detail(knowledge, "t0", lean=lean, load_report_cards=_no_cards)).detail


async def _cold(knowledge, lean=True) -> str:
    """The detail built with nothing kept, which is what every reused build has to equal."""
    detail_builder.TURN_CACHE.clear()
    return (await _load(knowledge, lean)).model_dump_json()


# --- the turn cache itself -------------------------------------------------------------------


def test_turn_cache_returns_a_value_only_for_the_version_it_was_kept_under():
    cache = AgentTurnShapeCache()
    cache.put(("a", False), "v1", "shaped")
    assert cache.get(("a", False), "v1") == "shaped"
    assert cache.get(("a", False), "v2") is None
    assert len(cache) == 0
    assert cache.get(("missing", False), "v1") is None


def test_turn_cache_keeps_the_trimmed_and_whole_forms_of_a_turn_apart():
    cache = AgentTurnShapeCache()
    cache.put(("a", True), "v1", "trimmed")
    cache.put(("a", False), "v1", "whole")
    assert cache.get(("a", True), "v1") == "trimmed"
    assert cache.get(("a", False), "v1") == "whole"


def test_turn_cache_evicts_the_least_recently_used_and_honors_the_time_limit():
    clock = _Clock()
    cache = AgentTurnShapeCache(max_entries=2, ttl_seconds=10.0, clock=clock)
    cache.put("a", "v", 1)
    cache.put("b", "v", 2)
    assert cache.get("a", "v") == 1
    cache.put("c", "v", 3)
    assert cache.get("b", "v") is None
    assert cache.get("a", "v") == 1
    clock.now = 11.0
    assert cache.get("a", "v") is None
    assert cache.get("c", "v") is None
    assert len(cache) == 0


# --- reuse while a chain is still working -----------------------------------------------------


@pytest.mark.asyncio
async def test_a_working_chain_rereads_only_the_working_turn(working_chain):
    database, db_path = working_chain
    knowledge, service = _recording(database)
    first = await _load(knowledge)
    assert service.chain_reads == [["t1", "t2", "t3", "t4", "t5"]]
    assert service.root_reads == 1
    assert len(detail_builder.TURN_CACHE) == 5

    _write(db_path, "t5", "in_progress")
    second = await _load(knowledge)
    assert service.chain_reads[-1] == ["t5"]
    assert service.root_reads == 1
    assert second.model_dump_json() == first.model_dump_json()
    assert second.chain_version is None


@pytest.mark.asyncio
async def test_a_reused_detail_equals_one_built_from_nothing(working_chain):
    database, db_path = working_chain
    knowledge, _ = _recording(database)
    await _load(knowledge)
    _write(db_path, "t5", "in_progress")
    reused = (await _load(knowledge)).model_dump_json()
    assert reused == await _cold(knowledge)

    await _store_turn(database, 6, status="in_progress")
    _backdate_all_but(db_path, "t6")
    grown = (await _load(knowledge)).model_dump_json()
    assert grown == await _cold(knowledge)


def _backdate_all_but(db_path, task_id: str) -> None:
    stamp = (datetime.now(timezone.utc) - timedelta(seconds=3600)).strftime("%Y-%m-%d %H:%M:%S")
    with sqlite3.connect(db_path) as conn:
        conn.execute("UPDATE agent_tasks SET updated_at = ? WHERE id != ?", (stamp, task_id))
        conn.execute("UPDATE agent_tasks SET status = 'in_progress' WHERE id = 't5'")


@pytest.mark.asyncio
async def test_a_turn_that_leaves_the_whole_timeline_window_is_read_again_trimmed(working_chain):
    database, db_path = working_chain
    knowledge, service = _recording(database)
    before = await _load(knowledge)
    assert len(before.follow_ups[2].execution_timeline) == 2

    await _store_turn(database, 6, status="in_progress")
    _backdate_all_but(db_path, "t6")
    after = await _load(knowledge)
    # t3 was one of the newest three turns before and is not now, so its kept whole form must not be served.
    assert "t3" in service.chain_reads[-1]
    assert len(after.follow_ups[2].execution_timeline) == 1


@pytest.mark.asyncio
async def test_a_finished_turn_that_is_written_again_is_read_again(working_chain):
    database, db_path = working_chain
    knowledge, service = _recording(database)
    await _load(knowledge)
    _write(db_path, "t2", "failed")
    after = await _load(knowledge)
    assert service.chain_reads[-1] == ["t2", "t5"]
    assert after.follow_ups[1].status == "failed"
    assert after.model_dump_json() == await _cold(knowledge)


@pytest.mark.asyncio
async def test_a_turn_written_a_moment_ago_is_never_kept(working_chain):
    database, db_path = working_chain
    _write(db_path, "t4", "completed")
    knowledge, service = _recording(database)
    await _load(knowledge)
    assert len(detail_builder.TURN_CACHE) == 4
    await _load(knowledge)
    assert service.chain_reads[-1] == ["t4", "t5"]


@pytest.mark.asyncio
async def test_the_root_is_kept_with_the_finished_turns(working_chain):
    database, db_path = working_chain
    knowledge, service = _recording(database)
    await _load(knowledge)
    await _load(knowledge)
    await _load(knowledge)
    assert service.root_reads == 1


@pytest.mark.asyncio
async def test_a_failed_build_keeps_nothing(working_chain):
    database, _ = working_chain
    knowledge, _ = _recording(database)

    async def failing_cards(task_id):
        raise RuntimeError("provider unavailable")

    with pytest.raises(RuntimeError):
        await detail_builder.load_agent_task_detail(knowledge, "t0", lean=True, load_report_cards=failing_cards)
    assert len(detail_builder.TURN_CACHE) == 0


@pytest.mark.asyncio
async def test_a_missing_task_is_a_404_on_the_turn_path(working_chain):
    database, _ = working_chain
    knowledge, _ = _recording(database)
    with pytest.raises(Exception) as raised:
        await detail_builder.load_agent_task_detail(knowledge, "nope", lean=True, load_report_cards=_no_cards)
    assert getattr(raised.value, "status_code", None) == 404


@pytest.mark.asyncio
async def test_a_full_detail_reads_again_only_the_turns_the_lean_one_trimmed(working_chain):
    database, _ = working_chain
    knowledge, service = _recording(database)
    lean = await _load(knowledge, lean=True)
    full = await _load(knowledge, lean=False)
    # The newest three turns are whole in both forms, so only the older finished turns differ, plus the working turn.
    assert service.chain_reads[-1] == ["t1", "t2", "t5"]
    assert len(full.follow_ups[0].execution_timeline) == 2
    assert len(lean.follow_ups[0].execution_timeline) == 1
    assert full.model_dump_json() == await _cold(knowledge, lean=False)


async def _load_task(knowledge, task_id, lean=True):
    return (await detail_builder.load_agent_task_detail(knowledge, task_id, lean=lean, load_report_cards=_no_cards)).detail


@pytest.mark.asyncio
async def test_a_turn_opened_by_itself_is_not_handed_back_as_a_follow_up_of_its_chain(working_chain):
    """The window opens a follow-up by its own id as well as the chain it belongs to. The row is the root of the first and a follow-up in the second, and as one of the newest turns of the chain it keeps its whole timeline in both, so what is kept for one must never be returned for the other, in either order."""
    database, db_path = working_chain
    knowledge, _ = _recording(database)
    for opened_first in ("t4", "t0"):
        detail_builder.TURN_CACHE.clear()
        order = ["t4", "t0", "t4", "t0"] if opened_first == "t4" else ["t0", "t4", "t0", "t4"]
        results = {}
        for task_id in order:
            detail = await _load_task(knowledge, task_id)
            results.setdefault(task_id, []).append(detail.model_dump_json())
        assert len(set(results["t0"])) == 1
        assert len(set(results["t4"])) == 1
        assert [item.id for item in (await _load_task(knowledge, "t0")).follow_ups] == ["t1", "t2", "t3", "t4", "t5"]
