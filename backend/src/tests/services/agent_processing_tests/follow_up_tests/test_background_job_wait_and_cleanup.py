"""Background jobs and the wait tool, task cancellation, archiving, and shutdown."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import time as real_time
from types import SimpleNamespace

import pytest

from api.services.agent_follow_ups import archive_follow_ups
from api.services.agent_processing.lifecycle.execution_graph import tool_run_watchdog
from api.services.agent_processing.lifecycle.submission.agent_task_submission_service import AgentTaskSubmissionService
from api.services.agent_processing.shared.agent_run_control import discard_run_control, run_control_for
from api.services.agent_processing.shared.agent_runtime_context import (
    reset_current_agent_context,
    set_current_agent_context,
)
from api.services.agent_processing.tools.direct_application_interactions.shell import background_job_manager as manager_module
from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_manager import (
    BackgroundJob,
    get_background_job_manager,
    reset_background_job_manager_for_tests,
)
from api.services.agent_processing.tools.internal_basil_tools import agent_follow_up_tool as tool_module
from api.services.agent_processing.tools.internal_basil_tools.agent_follow_up_tool import (
    JOB_FINISHED_NEXT_STEP,
    WAIT_TOOL_NAME,
    create_agent_follow_up_tools,
)


class _Clock:
    def __init__(self) -> None:
        self.now = 1_000_000.0

    def time(self) -> float:
        return self.now


@pytest.fixture(autouse=True)
def _fresh_manager():
    reset_background_job_manager_for_tests()
    yield
    reset_background_job_manager_for_tests()


@pytest.fixture
def clock(monkeypatch):
    fake = _Clock()
    monkeypatch.setattr(tool_module, "time", SimpleNamespace(time=fake.time))
    return fake


@pytest.fixture
def progress(monkeypatch):
    calls = []
    monkeypatch.setattr(tool_run_watchdog, "record_tool_progress", lambda **kwargs: calls.append(kwargs))
    return calls


@pytest.fixture
def agent_context():
    context = {"agent_task_id": "task-1"}
    token = set_current_agent_context(context)
    try:
        yield context
    finally:
        reset_current_agent_context(token)


@pytest.fixture
def broadcasts(monkeypatch):
    sent = []

    async def _capture(payload, **kwargs):
        sent.append(payload)

    monkeypatch.setattr("api.services.websocket_connection_manager.broadcast_json_text", _capture)
    return sent


@pytest.fixture
def run_control(agent_context):
    control = run_control_for("task-1")
    control.attach()
    try:
        yield control
    finally:
        control.detach()
        discard_run_control("task-1", control)


def _install_sleep(monkeypatch, clock, on_sleep=None):
    slept = []

    async def _fake_sleep(seconds):
        slept.append(seconds)
        if on_sleep is not None:
            on_sleep(len(slept))
        clock.now += seconds

    monkeypatch.setattr(tool_module, "asyncio", SimpleNamespace(sleep=_fake_sleep))
    return slept


def _register_job(root="task-1", *, status="running", label="API tests", exit_code=None, announced=False, latest_line="", line_count=0):
    job = BackgroundJob(
        job_id=f"job-{label.replace(' ', '-').lower()}",
        root_task_id=root,
        agent_task_id=root,
        label=label,
        command_echo="pytest",
        cwd="/tmp",
        log_path="/tmp/none.log",
        pid=0,
        started_at=real_time.time(),
        status=status,
        exit_code=exit_code,
        announced=announced,
        latest_line=latest_line,
        line_count=line_count,
        last_output_at=real_time.time() if latest_line else 0.0,
    )
    get_background_job_manager()._jobs.setdefault(root, {})[job.job_id] = job
    return job


def _end(job, exit_code=0):
    job.status = "exited"
    job.exit_code = exit_code
    job.finished_at = real_time.time()
    job.finished.set()


async def _wait(seconds=600, reason="the tests to finish"):
    return json.loads(await next(item for item in create_agent_follow_up_tools() if item.name == WAIT_TOOL_NAME).ainvoke({"seconds": seconds, "reason": reason}))


# ---------------------------
# The wait ends when a job does
# ---------------------------
@pytest.mark.asyncio
async def test_a_job_that_exits_during_a_wait_ends_it_at_the_next_tick(monkeypatch, clock, progress, agent_context):
    job = _register_job()

    def _exit_on_third_tick(tick):
        if tick == 3:
            _end(job, exit_code=0)

    slept = _install_sleep(monkeypatch, clock, on_sleep=_exit_on_third_tick)

    result = await _wait()

    assert result["success"] is True
    assert result["interrupted_by"] == "job_finished"
    assert result["waited_seconds"] == 15
    assert sum(slept) == 15
    assert result["finished_jobs"] == [{"job_id": job.job_id, "label": "API tests", "status": "exited", "exit_code": 0}]
    assert result["next_step"] == JOB_FINISHED_NEXT_STEP
    assert "shell_service_check_background_job" in result["next_step"]
    assert get_background_job_manager().has_unannounced_exit("task-1") is False
    assert agent_context[tool_module.WAIT_USED_CONTEXT_KEY] == 15
    assert [call["status"] for call in progress] == ["waiting", "active"]


@pytest.mark.asyncio
async def test_a_job_that_ended_before_the_wait_started_ends_it_at_once(monkeypatch, clock, progress, agent_context):
    job = _register_job(status="exited", exit_code=2)
    slept = _install_sleep(monkeypatch, clock)

    result = await _wait()

    assert slept == []
    assert result["interrupted_by"] == "job_finished"
    assert result["waited_seconds"] == 0
    assert result["finished_jobs"][0]["job_id"] == job.job_id
    assert result["finished_jobs"][0]["exit_code"] == 2


@pytest.mark.asyncio
async def test_an_exit_the_agent_already_heard_about_does_not_end_a_later_wait(monkeypatch, clock, progress, agent_context):
    _register_job(status="exited", exit_code=0, announced=True)
    slept = _install_sleep(monkeypatch, clock)

    result = await _wait(seconds=60)

    assert sum(slept) == 60
    assert "interrupted_by" not in result
    assert "finished_jobs" not in result


@pytest.mark.asyncio
async def test_an_exit_is_reported_to_the_agent_only_once(monkeypatch, clock, progress, agent_context):
    _register_job(status="exited", exit_code=0)
    slept = _install_sleep(monkeypatch, clock)

    first = await _wait(seconds=60)
    second = await _wait(seconds=60)

    assert first["interrupted_by"] == "job_finished"
    assert "interrupted_by" not in second
    assert "finished_jobs" not in second
    assert sum(slept) == 60


@pytest.mark.asyncio
async def test_another_tasks_job_never_ends_this_wait(monkeypatch, clock, progress, agent_context):
    _register_job(root="some-other-task", status="exited", exit_code=0)
    slept = _install_sleep(monkeypatch, clock)

    result = await _wait(seconds=60)

    assert sum(slept) == 60
    assert "interrupted_by" not in result
    assert get_background_job_manager().has_unannounced_exit("some-other-task") is True


@pytest.mark.asyncio
async def test_a_job_still_running_does_not_end_the_wait(monkeypatch, clock, progress, agent_context):
    _register_job(status="running")
    slept = _install_sleep(monkeypatch, clock)

    result = await _wait(seconds=60)

    assert sum(slept) == 60
    assert "interrupted_by" not in result
    assert "finished_jobs" not in result


@pytest.mark.asyncio
async def test_a_user_note_outranks_a_finished_job_and_the_job_is_still_reported(monkeypatch, clock, progress, agent_context, run_control):
    _register_job(status="exited", exit_code=0)
    run_control.enqueue("Skip the slow suites please")
    _install_sleep(monkeypatch, clock)

    result = await _wait()

    assert result["interrupted_by"] == "note"
    assert "note" in result["next_step"]
    assert result["finished_jobs"][0]["status"] == "exited"
    assert [note.text for note in run_control.pending()] == ["Skip the slow suites please"]


@pytest.mark.asyncio
async def test_a_pause_request_keeps_its_own_next_step_when_a_job_also_finished(monkeypatch, clock, progress, agent_context, run_control):
    _register_job(status="exited", exit_code=0)
    run_control.request_pause()
    _install_sleep(monkeypatch, clock)

    result = await _wait()

    assert result["interrupted_by"] == "pause"
    assert result["finished_jobs"][0]["job_id"]
    assert "pause" in result["next_step"]
    assert result["next_step"] != JOB_FINISHED_NEXT_STEP


# ---------------------------
# The status line shows the job's latest output
# ---------------------------
@pytest.mark.asyncio
async def test_the_wait_shows_the_latest_job_output_and_updates_it_as_it_changes(monkeypatch, clock, progress, agent_context, broadcasts):
    job = _register_job(status="running")

    def _print_lines(tick):
        if tick == 2:
            job.latest_line, job.line_count, job.last_output_at = "Compiling 41/90", 41, real_time.time()
        if tick == 4:
            job.latest_line, job.line_count, job.last_output_at = "Compiling 80/90", 80, real_time.time()

    _install_sleep(monkeypatch, clock, on_sleep=_print_lines)

    await _wait(seconds=60, reason="the build to finish")

    started = [event for event in broadcasts if event["event_type"] == "agent_wait_started"]
    assert [event["reason"] for event in started] == [
        "the build to finish",
        "the build to finish (latest output: Compiling 41/90)",
        "the build to finish (latest output: Compiling 80/90)",
    ]
    assert len({event["resume_at_epoch_ms"] for event in started}) == 1
    assert broadcasts[-1]["event_type"] == "agent_wait_finished"
    output_updates = [call for call in progress if call["progress_kind"] == "agent_wait_output"]
    assert [call["wait_reason"] for call in output_updates] == [event["reason"] for event in started[1:]]
    assert all(call["tool_name"] == WAIT_TOOL_NAME and call["status"] == "waiting" for call in output_updates)


@pytest.mark.asyncio
async def test_an_unchanged_output_line_is_not_broadcast_again(monkeypatch, clock, progress, agent_context, broadcasts):
    job = _register_job(status="running", latest_line="Downloading", line_count=1)
    _install_sleep(monkeypatch, clock)

    await _wait(seconds=60, reason="the download")

    started = [event for event in broadcasts if event["event_type"] == "agent_wait_started"]
    assert [event["reason"] for event in started] == ["the download", "the download (latest output: Downloading)"]
    assert job.latest_line == "Downloading"


@pytest.mark.asyncio
async def test_a_wait_with_no_job_keeps_the_original_broadcast_and_progress_sequence(monkeypatch, clock, progress, agent_context, broadcasts):
    _install_sleep(monkeypatch, clock)

    await _wait(seconds=60, reason="build")

    assert [event["event_type"] for event in broadcasts] == ["agent_wait_started", "agent_wait_finished"]
    assert broadcasts[0]["reason"] == "build"
    assert [call["status"] for call in progress] == ["waiting", "active"]


@pytest.mark.asyncio
async def test_a_wait_with_an_empty_reason_still_labels_the_job_output(monkeypatch, clock, progress, agent_context, broadcasts):
    _register_job(status="running", latest_line="step 3 of 9", line_count=3)
    _install_sleep(monkeypatch, clock)

    await _wait(seconds=60, reason="")

    started = [event for event in broadcasts if event["event_type"] == "agent_wait_started"]
    assert started[-1]["reason"] == "the background job (latest output: step 3 of 9)"


def test_the_reason_helper_handles_each_shape():
    assert tool_module._reason_with_job_output("the tests", None) == "the tests"
    assert tool_module._reason_with_job_output("the tests.", ("line", 3)) == "the tests (latest output: line)"
    assert tool_module._reason_with_job_output("   ", ("line", 3)) == "the background job (latest output: line)"


# ---------------------------
# Cancel, archive, and shutdown stop the jobs
# ---------------------------
async def _start_real_sleeper(tmp_path, root="root-1"):
    return await get_background_job_manager().start(
        root_task_id=root,
        agent_task_id=root,
        argv=[sys.executable, "-c", "import time\ntime.sleep(60)"],
        cwd=str(tmp_path),
        env=os.environ.copy(),
        label="sleeper",
        command_echo="python -c <code>",
        log_directory=tmp_path / "logs",
    )


@pytest.mark.asyncio
async def test_canceling_a_chain_stops_its_background_jobs(tmp_path):
    mine = await _start_real_sleeper(tmp_path, "root-1")
    theirs = await _start_real_sleeper(tmp_path, "root-2")
    try:
        service = AgentTaskSubmissionService(agent_task_orchestrator=None, db_service=SimpleNamespace())

        await service._retire_interrupted_task_waits(root_task_id="root-1", agent_task_ids=["task-1"])

        assert mine.status == "stopped"
        assert get_background_job_manager().jobs_for("root-1") == []
        assert theirs.is_running
    finally:
        await get_background_job_manager().stop_all()


@pytest.mark.asyncio
async def test_a_failure_stopping_jobs_does_not_stop_the_rest_of_the_cancel_cleanup(monkeypatch):
    class _Manager:
        async def stop_chain(self, root_task_id):
            raise RuntimeError("could not stop")

    class _FollowUps:
        def __init__(self):
            self.calls = []

        async def cancel_pending_for_root(self, root_task_id, *, reason):
            self.calls.append((root_task_id, reason))
            return 1

    monkeypatch.setattr(manager_module, "get_background_job_manager", lambda: _Manager())
    follow_ups = _FollowUps()
    service = AgentTaskSubmissionService(agent_task_orchestrator=None, db_service=SimpleNamespace(agent_task_follow_up_repository=follow_ups))

    assert await service._retire_interrupted_task_waits(root_task_id="root-1", agent_task_ids=["task-1"]) is None

    assert follow_ups.calls == [("root-1", "Task chain canceled")]


def _archive_fixtures(monkeypatch, root_task_id):
    class _FollowUps:
        def __init__(self):
            self.calls = []

        async def cancel_pending_for_root(self, root, *, reason):
            self.calls.append((root, reason))
            return 0

    follow_ups = _FollowUps()
    monkeypatch.setattr(archive_follow_ups, "get_sync_connection", lambda path, operation_name: SimpleNamespace(close=lambda: None))
    monkeypatch.setattr(archive_follow_ups, "root_task_id_for_agent_task", lambda connection, agent_task_id: root_task_id)
    return follow_ups, SimpleNamespace(db_path="unused.db", agent_task_follow_up_repository=follow_ups)


@pytest.mark.asyncio
async def test_archiving_a_chain_stops_its_background_jobs(monkeypatch, tmp_path):
    job = await _start_real_sleeper(tmp_path, "root-1")
    try:
        follow_ups, knowledge_service = _archive_fixtures(monkeypatch, "root-1")

        await archive_follow_ups.cancel_scheduled_follow_ups_for_archived_chain(knowledge_service, "task-9")

        assert follow_ups.calls == [("root-1", "Task archived")]
        assert job.status == "stopped"
        assert get_background_job_manager().jobs_for("root-1") == []
    finally:
        await get_background_job_manager().stop_all()


@pytest.mark.asyncio
async def test_archiving_a_task_with_no_resolvable_chain_touches_no_jobs(monkeypatch, tmp_path):
    job = await _start_real_sleeper(tmp_path, "root-1")
    try:
        _follow_ups, knowledge_service = _archive_fixtures(monkeypatch, None)

        await archive_follow_ups.cancel_scheduled_follow_ups_for_archived_chain(knowledge_service, "task-9")

        assert job.is_running
    finally:
        await get_background_job_manager().stop_all()


@pytest.mark.asyncio
async def test_a_failure_stopping_jobs_never_fails_the_archive(monkeypatch):
    class _Manager:
        async def stop_chain(self, root_task_id):
            raise RuntimeError("could not stop")

    monkeypatch.setattr(manager_module, "get_background_job_manager", lambda: _Manager())
    _follow_ups, knowledge_service = _archive_fixtures(monkeypatch, "root-1")

    assert await archive_follow_ups.cancel_scheduled_follow_ups_for_archived_chain(knowledge_service, "task-9") is None


@pytest.mark.asyncio
async def test_the_bundled_shutdown_route_kills_jobs_before_it_hard_exits(monkeypatch, tmp_path):
    from api import main as main_module

    job = await _start_real_sleeper(tmp_path, "root-1")
    exits = []
    monkeypatch.setattr(main_module, "IS_BUNDLED", True)
    monkeypatch.setattr(main_module.os, "_exit", lambda code: exits.append(code))
    try:
        response = await main_module.shutdown()

        assert "Shutdown initiated" in response.message
        await asyncio.wait_for(job.finished.wait(), timeout=20)
        assert job.status == "stopped"
    finally:
        # The route schedules the hard exit 0.1 seconds out. Wait for the stubbed exit to fire so it can never fire after monkeypatch has restored the real os._exit.
        for _ in range(250):
            if exits:
                break
            await asyncio.sleep(0.02)
        await get_background_job_manager().stop_all()
    assert exits == [0]
