import asyncio
import json
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest
import pytest_asyncio
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.chain_fingerprint import (
    SETTLE_SECONDS,
    read_chain_fingerprint,
)
from api.routes.agent_tasks import detail_builder, history_routes
from api.routes.agent_tasks.core_routes import router as agent_task_router
from api.routes.agent_tasks.detail_cache import AgentTaskDetailCache
from api.routes.agent_tasks.models import AgentTaskDetailResponse
from api.routes.agent_tasks.projections.lean_timeline import is_lean_timeline_entry, lean_execution_timeline

TURN_IDS = ["t0", "t1", "t2", "t3", "t4", "t5"]


def _timeline(task_id: str) -> list[dict]:
    return [
        {"id": f"{task_id}-phase", "type": "step", "timestamp": "2026-01-01T00:00:00Z", "content": "Planning", "detail_kind": "phase_transition"},
        {"id": f"{task_id}-note", "type": "step", "timestamp": "2026-01-01T00:00:01Z", "content": "Reading the inbox", "detail_kind": "step_note"},
        {"id": f"{task_id}-tool", "type": "tool_complete", "timestamp": "2026-01-01T00:00:02Z", "content": "Fetched 40 messages", "detail_kind": "tool_result"},
        {
            "id": f"{task_id}-ask",
            "type": "step",
            "timestamp": "2026-01-01T00:00:03Z",
            "content": "Approve the command",
            "detail_kind": "user_interaction",
            "metadata": {"user_interaction": {"kind": "approval", "status": "approved", "prompt": "Run it?"}},
        },
        {"id": f"{task_id}-final", "type": "step", "timestamp": "2026-01-01T00:00:04Z", "content": "Done", "detail_kind": "final_summary"},
    ]


@pytest_asyncio.fixture
async def chain(tmp_path):
    """Six finished turns, each with a five-entry timeline, last written long enough ago to count as settled."""
    db_path = tmp_path / "lean_detail.db"
    database = SQLiteKnowledgeService(db_path)
    previous = None
    for sequence, task_id in enumerate(TURN_IDS):
        await database.store_agent_task(
            agent_task_id=task_id,
            original_prompt=f"Request {task_id}",
            transcribed_prompt=f"Request {task_id}",
            status="completed",
            root_task_id=None if sequence == 0 else "t0",
            previous_task_id=previous,
            chain_sequence_number=sequence,
        )
        await database.agent_task_service.update_execution_timeline(task_id, _timeline(task_id))
        previous = task_id
    _backdate(db_path)
    return database, db_path


def _backdate(db_path, seconds: int = 3600) -> None:
    stamp = (datetime.now(timezone.utc) - timedelta(seconds=seconds)).strftime("%Y-%m-%d %H:%M:%S")
    with sqlite3.connect(db_path) as conn:
        conn.execute("UPDATE agent_tasks SET updated_at = ?", (stamp,))


def _touch(db_path, task_id: str, status: str) -> None:
    with sqlite3.connect(db_path) as conn:
        conn.execute("UPDATE agent_tasks SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (status, task_id))


@pytest.fixture(autouse=True)
def _fresh_cache():
    detail_builder.DETAIL_CACHE.clear()
    detail_builder.TURN_CACHE.clear()
    yield
    detail_builder.DETAIL_CACHE.clear()
    detail_builder.TURN_CACHE.clear()


async def _detail(database, task_id="t0", timeline="full") -> AgentTaskDetailResponse:
    return await history_routes.get_agent_task_details(task_id, knowledge_service=database, timeline=timeline)


def _ids_with_entries(detail: AgentTaskDetailResponse) -> dict[str, int]:
    counts = {detail.id: len(detail.execution_timeline or [])}
    counts.update({item.id: len(item.execution_timeline or []) for item in detail.follow_ups})
    return counts


# --- lean projection -------------------------------------------------------------------------


def test_lean_projection_keeps_what_the_window_reads_and_drops_the_rest():
    entries = [
        {"id": "a", "detail_kind": "step_note"},
        {"id": "b", "detail_kind": "user_interaction"},
        {"id": "c", "detail_kind": "tool_result"},
        {"id": "d", "detail_kind": "final_summary"},
        {"id": "e", "detail_kind": "artifact"},
        {"id": "f", "type": "artifact"},
        {"id": "g", "detail_kind": "step", "metadata": {"artifact": {"artifact_id": "x"}}},
        {"id": "h", "detail_kind": "tool_input", "metadata": {"tool_name": "request_user_input"}},
        {"id": "i", "detail_kind": "tool_input", "metadata": {"tool_name": "read_file"}},
        {"id": "j", "detail_kind": "phase_transition", "metadata": {"progress_phase": "planning"}},
        "not an entry",
    ]
    assert [entry["id"] for entry in lean_execution_timeline(entries)] == ["b", "d", "e", "f", "g", "h"]


def test_lean_projection_handles_missing_and_malformed_input():
    assert lean_execution_timeline(None) is None
    assert lean_execution_timeline([]) == []
    assert is_lean_timeline_entry({"detail_kind": "artifact", "metadata": "oops"}) is True
    assert is_lean_timeline_entry({"metadata": "oops"}) is False
    assert is_lean_timeline_entry(None) is False


# --- fingerprint -----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_fingerprint_is_none_for_a_missing_task(chain):
    database, _ = chain
    assert await database.agent_task_service.get_agent_task_chain_fingerprint("nope") is None


@pytest.mark.asyncio
async def test_fingerprint_is_settled_only_for_an_old_finished_chain(chain):
    database, db_path = chain
    service = database.agent_task_service
    settled = await service.get_agent_task_chain_fingerprint("t0")
    assert settled.is_settled is True
    assert settled.all_terminal is True

    _touch(db_path, "t3", "completed")
    just_written = await service.get_agent_task_chain_fingerprint("t0")
    assert just_written.is_settled is False
    assert just_written.version != settled.version

    _backdate(db_path)
    _touch(db_path, "t4", "processing")
    _backdate(db_path)
    working = await service.get_agent_task_chain_fingerprint("t0")
    assert working.all_terminal is False
    assert working.is_settled is False


@pytest.mark.asyncio
async def test_fingerprint_version_changes_with_status_and_new_turns(chain):
    database, db_path = chain
    service = database.agent_task_service
    first = (await service.get_agent_task_chain_fingerprint("t0")).version
    assert (await service.get_agent_task_chain_fingerprint("t0")).version == first

    _touch(db_path, "t2", "failed")
    assert (await service.get_agent_task_chain_fingerprint("t0")).version != first


def test_fingerprint_without_a_parseable_update_time_is_never_settled(tmp_path):
    with sqlite3.connect(tmp_path / "bad.db") as conn:
        conn.execute("CREATE TABLE agent_tasks (id TEXT, root_task_id TEXT, status TEXT, chain_sequence_number INT, updated_at TEXT, title TEXT)")
        conn.execute("INSERT INTO agent_tasks VALUES ('r', NULL, 'completed', 0, 'garbage', NULL)")
        fingerprint = read_chain_fingerprint(conn, "r")
    assert fingerprint.all_terminal is True
    assert fingerprint.newest_update_age_seconds is None
    assert fingerprint.is_settled is False


def test_settle_threshold_is_exclusive_of_a_fresh_write(tmp_path):
    with sqlite3.connect(tmp_path / "age.db") as conn:
        conn.execute("CREATE TABLE agent_tasks (id TEXT, root_task_id TEXT, status TEXT, chain_sequence_number INT, updated_at TEXT, title TEXT)")
        conn.execute("INSERT INTO agent_tasks VALUES ('r', NULL, 'completed', 0, '2026-01-01 00:00:00', NULL)")
        base = datetime(2026, 1, 1, tzinfo=timezone.utc)
        assert read_chain_fingerprint(conn, "r", now=base + timedelta(seconds=SETTLE_SECONDS - 1)).is_settled is False
        assert read_chain_fingerprint(conn, "r", now=base + timedelta(seconds=SETTLE_SECONDS)).is_settled is True


# --- lean detail -----------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_default_detail_is_complete_for_every_turn(chain):
    database, _ = chain
    detail = await _detail(database)
    assert _ids_with_entries(detail) == {turn: 5 for turn in TURN_IDS}
    assert detail.timeline_complete is True
    assert all(item.timeline_complete for item in detail.follow_ups)


@pytest.mark.asyncio
async def test_lean_detail_trims_older_finished_turns_and_keeps_the_newest_three_whole(chain):
    database, _ = chain
    detail = await _detail(database, timeline="lean")

    assert _ids_with_entries(detail) == {"t0": 2, "t1": 2, "t2": 2, "t3": 5, "t4": 5, "t5": 5}
    assert detail.timeline_complete is False
    assert {item.id: item.timeline_complete for item in detail.follow_ups} == {
        "t1": False, "t2": False, "t3": True, "t4": True, "t5": True,
    }
    kept = [entry["detail_kind"] for entry in detail.follow_ups[0].execution_timeline]
    assert kept == ["user_interaction", "final_summary"]
    assert detail.follow_ups[0].execution_timeline[0]["metadata"]["user_interaction"]["status"] == "approved"


@pytest.mark.asyncio
async def test_lean_detail_keeps_the_presentation_summary_of_a_trimmed_turn(chain):
    database, _ = chain
    full = await _detail(database)
    lean = await _detail(database, timeline="lean")
    assert lean.follow_ups[0].agent_task_presentation_summary == full.follow_ups[0].agent_task_presentation_summary
    assert lean.agent_task_presentation_summary == full.agent_task_presentation_summary
    assert lean.follow_ups[0].thinking_history == full.follow_ups[0].thinking_history
    assert lean.follow_ups[0].result_message == full.follow_ups[0].result_message


@pytest.mark.asyncio
async def test_a_turn_that_is_still_working_is_never_trimmed(chain):
    database, db_path = chain
    _touch(db_path, "t1", "processing")
    _backdate(db_path)
    detail = await _detail(database, timeline="lean")
    assert {item.id: item.timeline_complete for item in detail.follow_ups}["t1"] is True
    assert _ids_with_entries(detail)["t1"] == 5
    assert detail.chain_version is None


@pytest.mark.asyncio
async def test_a_short_chain_is_never_trimmed(tmp_path):
    database = SQLiteKnowledgeService(tmp_path / "short.db")
    for sequence, task_id in enumerate(["s0", "s1", "s2"]):
        await database.store_agent_task(
            agent_task_id=task_id, original_prompt="p", transcribed_prompt="p", status="completed",
            root_task_id=None if sequence == 0 else "s0", chain_sequence_number=sequence,
        )
        await database.agent_task_service.update_execution_timeline(task_id, _timeline(task_id))
    detail = await _detail(database, "s0", timeline="lean")
    assert _ids_with_entries(detail) == {"s0": 5, "s1": 5, "s2": 5}
    assert detail.timeline_complete is True


@pytest.mark.asyncio
async def test_a_follow_up_opened_on_its_own_is_never_trimmed(chain):
    database, _ = chain
    detail = await _detail(database, "t1", timeline="lean")
    assert detail.follow_ups == []
    assert len(detail.execution_timeline) == 5
    assert detail.timeline_complete is True


@pytest.mark.asyncio
async def test_a_missing_task_is_a_404(chain):
    database, _ = chain
    with pytest.raises(HTTPException) as caught:
        await _detail(database, "nope", timeline="lean")
    assert caught.value.status_code == 404


# --- endpoints -------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_execution_timeline_endpoint_returns_every_entry_of_one_turn(chain):
    database, _ = chain
    response = await history_routes.get_agent_task_execution_timeline("t1", knowledge_service=database)
    assert response.agent_task_id == "t1"
    assert [entry["id"] for entry in response.execution_timeline] == [f"t1-{part}" for part in ("phase", "note", "tool", "ask", "final")]


@pytest.mark.asyncio
async def test_execution_timeline_endpoint_404s_for_a_missing_turn(chain):
    database, _ = chain
    with pytest.raises(HTTPException) as caught:
        await history_routes.get_agent_task_execution_timeline("nope", knowledge_service=database)
    assert caught.value.status_code == 404


@pytest.mark.asyncio
async def test_chain_version_endpoint_agrees_with_the_detail_and_moves_with_the_chain(chain):
    database, db_path = chain
    detail = await _detail(database, timeline="lean")
    reported = await history_routes.get_agent_task_chain_version("t0", knowledge_service=database)
    assert reported.settled is True
    assert detail.chain_version == reported.chain_version

    _touch(db_path, "t5", "completed")
    moved = await history_routes.get_agent_task_chain_version("t0", knowledge_service=database)
    assert moved.chain_version != reported.chain_version
    assert moved.settled is False


@pytest.mark.asyncio
async def test_chain_version_endpoint_404s_for_a_missing_task(chain):
    database, _ = chain
    with pytest.raises(HTTPException) as caught:
        await history_routes.get_agent_task_chain_version("nope", knowledge_service=database)
    assert caught.value.status_code == 404


def test_http_route_serves_the_same_json_the_model_describes(chain):
    database, _ = chain
    app = FastAPI()
    app.include_router(agent_task_router)
    app.dependency_overrides[history_routes.get_sqlite_knowledge_service] = lambda: database
    client = TestClient(app)

    lean = client.get("/api/v1/agent-tasks/t0?timeline=lean")
    assert lean.status_code == 200
    assert lean.headers["content-type"] == "application/json"
    body = lean.json()
    assert body["timeline_complete"] is False
    assert body["follow_ups"][0]["timeline_complete"] is False
    assert body["follow_ups"][-1]["timeline_complete"] is True
    assert body["timestamp"].endswith("Z")
    assert body["follow_ups"][0]["timestamp"].endswith("Z")
    assert body["chain_version"]

    default = client.get("/api/v1/agent-tasks/t0").json()
    assert default["timeline_complete"] is True
    assert all(len(item["execution_timeline"]) == 5 for item in default["follow_ups"])

    assert client.get("/api/v1/agent-tasks/t0?timeline=bogus").status_code == 422
    assert client.get("/api/v1/agent-tasks/nope").status_code == 404
    assert client.get("/api/v1/agent-tasks/nope/chain-version").status_code == 404
    assert client.get("/api/v1/agent-tasks/t2/execution-timeline").json()["execution_timeline"][0]["id"] == "t2-phase"


# --- cache -----------------------------------------------------------------------------------


class _CountingService:
    """Wraps the real agent task service and counts chain reads, which is what a rebuild costs."""

    def __init__(self, real):
        self._real = real
        self.chain_reads = 0

    def __getattr__(self, name):
        return getattr(self._real, name)

    async def get_agent_task_chain_for_detail(self, root_task_id, only_ids=None):
        self.chain_reads += 1
        await asyncio.sleep(0.05)
        return await self._real.get_agent_task_chain_for_detail(root_task_id, only_ids)


def _counting(database):
    service = _CountingService(database.agent_task_service)
    knowledge = type("Knowledge", (), {"agent_task_service": service})()
    return knowledge, service


async def _no_cards(task_id):
    return []


@pytest.mark.asyncio
async def test_a_settled_chain_is_built_once_and_served_from_the_cache_after(chain):
    database, _ = chain
    knowledge, service = _counting(database)
    first = await detail_builder.load_agent_task_detail(knowledge, "t0", lean=True, load_report_cards=_no_cards)
    second = await detail_builder.load_agent_task_detail(knowledge, "t0", lean=True, load_report_cards=_no_cards)
    assert second is first
    assert service.chain_reads == 1
    assert await first.json_bytes() is await second.json_bytes()

    full = await detail_builder.load_agent_task_detail(knowledge, "t0", lean=False, load_report_cards=_no_cards)
    assert full is not first
    assert service.chain_reads == 2


@pytest.mark.asyncio
async def test_a_changed_chain_is_rebuilt(chain):
    database, db_path = chain
    knowledge, service = _counting(database)
    first = await detail_builder.load_agent_task_detail(knowledge, "t0", lean=True, load_report_cards=_no_cards)
    _touch(db_path, "t5", "failed")
    _backdate(db_path)
    second = await detail_builder.load_agent_task_detail(knowledge, "t0", lean=True, load_report_cards=_no_cards)
    assert second is not first
    assert second.detail.follow_ups[-1].status == "failed"
    assert service.chain_reads == 2


@pytest.mark.asyncio
async def test_a_chain_that_has_not_settled_is_never_cached(chain):
    database, db_path = chain
    _touch(db_path, "t5", "completed")
    knowledge, service = _counting(database)
    await detail_builder.load_agent_task_detail(knowledge, "t0", lean=True, load_report_cards=_no_cards)
    await detail_builder.load_agent_task_detail(knowledge, "t0", lean=True, load_report_cards=_no_cards)
    assert service.chain_reads == 2
    assert len(detail_builder.DETAIL_CACHE) == 0


@pytest.mark.asyncio
async def test_simultaneous_requests_share_one_build(chain):
    database, _ = chain
    knowledge, service = _counting(database)
    results = await asyncio.gather(*(
        detail_builder.load_agent_task_detail(knowledge, "t0", lean=True, load_report_cards=_no_cards)
        for _ in range(4)
    ))
    assert service.chain_reads == 1
    assert all(result is results[0] for result in results)


@pytest.mark.asyncio
async def test_a_failed_build_is_not_cached_and_is_retried(chain):
    database, _ = chain
    knowledge, _ = _counting(database)
    calls = {"count": 0}

    async def flaky_cards(task_id):
        calls["count"] += 1
        if calls["count"] == 1:
            raise RuntimeError("boom")
        return []

    with pytest.raises(RuntimeError):
        await detail_builder.load_agent_task_detail(knowledge, "t0", lean=True, load_report_cards=flaky_cards)
    result = await detail_builder.load_agent_task_detail(knowledge, "t0", lean=True, load_report_cards=_no_cards)
    assert len(result.detail.follow_ups) == 5


@pytest.mark.asyncio
async def test_a_service_without_a_fingerprint_is_never_cached(chain):
    database, _ = chain

    class Bare:
        agent_task_service = type("S", (), {
            "get_agent_task": staticmethod(database.agent_task_service.get_agent_task),
            "get_agent_task_chain": staticmethod(database.agent_task_service.get_agent_task_chain),
        })()

    first = await detail_builder.load_agent_task_detail(Bare(), "t0", lean=True, load_report_cards=_no_cards)
    second = await detail_builder.load_agent_task_detail(Bare(), "t0", lean=True, load_report_cards=_no_cards)
    assert second is not first
    assert first.detail.chain_version is None


def test_cache_evicts_the_least_recently_used_and_honors_version_and_ttl():
    now = {"t": 0.0}
    cache = AgentTaskDetailCache(max_entries=2, ttl_seconds=10.0, clock=lambda: now["t"])

    def detail(task_id: str) -> AgentTaskDetailResponse:
        return AgentTaskDetailResponse(id=task_id, original_prompt="p", transcribed_prompt="p", timestamp=datetime(2026, 1, 1), status="completed")

    cache.put("a", "v1", detail("a"))
    cache.put("b", "v1", detail("b"))
    assert cache.get("a", "v1") is not None
    cache.put("c", "v1", detail("c"))
    assert cache.get("b", "v1") is None
    assert cache.get("a", "v1") is not None
    assert cache.get("a", "v2") is None
    # A stale version drops the entry, so only "c" is left.
    assert len(cache) == 1

    cache.put("d", "v1", detail("d"))
    assert len(cache) == 2
    now["t"] = 11.0
    assert cache.get("d", "v1") is None
    assert cache.get("c", "v1") is None
    assert len(cache) == 0


# --- the slim chain read ---------------------------------------------------------------------


def _store_artifacts(db_path, task_id: str, artifacts: dict) -> None:
    with sqlite3.connect(db_path) as conn:
        conn.execute("UPDATE agent_tasks SET accumulated_artifacts = ? WHERE id = ?", (json.dumps(artifacts), task_id))


def _artifacts_with_chain_copy(task_id: str) -> dict:
    """What a follow-up stores: the keys the page reads, after a large copy of every earlier turn."""
    return {
        "chain_agentTasks": [{"id": turn, "text": "x" * 2000, "result": {"message": "y" * 2000}} for turn in TURN_IDS],
        "reference_paths": [f"/files/{task_id}.pdf"],
        "connection_ids": ["conn-1"],
        "model_id": f"model-for-{task_id}",
        "unrelated": "left behind",
    }


class _WithoutSlimRead:
    """The real service, minus the slim read, so the builder falls back to the full chain."""

    def __init__(self, real):
        self._real = real

    def __getattr__(self, name):
        if name == "get_agent_task_chain_for_detail":
            raise AttributeError(name)
        return getattr(self._real, name)


@pytest.mark.asyncio
async def test_the_slim_chain_read_keeps_only_what_the_page_reads(chain):
    database, db_path = chain
    for task_id in TURN_IDS[:3]:
        _store_artifacts(db_path, task_id, _artifacts_with_chain_copy(task_id))

    records = await database.agent_task_service.get_agent_task_chain_for_detail("t0")
    by_id = {record.id: record for record in records}

    assert [record.id for record in records] == TURN_IDS
    assert by_id["t1"].accumulated_artifacts == {
        "reference_paths": ["/files/t1.pdf"],
        "connection_ids": ["conn-1"],
        "model_id": "model-for-t1",
    }
    # A turn that stored nothing still reads, with every key empty, and everything else about the record is whole.
    assert by_id["t4"].accumulated_artifacts == {"reference_paths": None, "connection_ids": None, "model_id": None}
    assert by_id["t4"].original_prompt == "Request t4"
    assert len(by_id["t4"].execution_timeline) == 5


@pytest.mark.asyncio
async def test_the_detail_is_identical_whether_or_not_the_chain_copy_is_read(chain):
    database, db_path = chain
    for task_id in TURN_IDS[:4]:
        _store_artifacts(db_path, task_id, _artifacts_with_chain_copy(task_id))

    slim = await detail_builder.load_agent_task_detail(database, "t0", lean=False, load_report_cards=_no_cards, cache=AgentTaskDetailCache())
    full_knowledge = type("Knowledge", (), {"agent_task_service": _WithoutSlimRead(database.agent_task_service)})()
    full = await detail_builder.load_agent_task_detail(full_knowledge, "t0", lean=False, load_report_cards=_no_cards, cache=AgentTaskDetailCache())

    assert slim.detail.model_dump() == full.detail.model_dump()
    by_id = {item.id: item for item in slim.detail.follow_ups}
    assert by_id["t2"].reference_paths == ["/files/t2.pdf"]
    assert by_id["t2"].model_id == "model-for-t2"
    assert by_id["t5"].reference_paths == []
    assert by_id["t5"].model_id is None


@pytest.mark.asyncio
async def test_a_malformed_artifacts_column_fails_the_same_way_with_or_without_the_slim_read(chain):
    database, db_path = chain
    with sqlite3.connect(db_path) as conn:
        conn.execute("UPDATE agent_tasks SET accumulated_artifacts = '{not json' WHERE id = 't2'")

    with pytest.raises(Exception):
        await database.agent_task_service.get_agent_task_chain_for_detail("t0")
    with pytest.raises(Exception):
        await database.agent_task_service.get_agent_task_chain("t0")
