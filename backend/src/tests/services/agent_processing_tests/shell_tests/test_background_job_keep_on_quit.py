"""Keeping a job alive through a quit and taking it back on the next launch."""

from __future__ import annotations

import asyncio
import contextlib
import os
import signal
import sys

import pytest

from api.services.agent_processing.tools.direct_application_interactions.shell import background_job_manager
from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_manager import (
    BackgroundJobManager,
)
from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_persistence import (
    manifest_path_for,
    process_start_time,
    read_manifest,
)

FAST = {"poll_seconds": 0.05, "terminate_grace_seconds": 0.5}
SLEEP_FOREVER = "import time\ntime.sleep(60)"


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


async def _until(predicate, timeout=10.0):
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not predicate():
        if loop.time() > deadline:
            raise AssertionError("condition was not reached in time")
        await asyncio.sleep(0.02)


async def _start(manager, workspace, code, *, root="root-1", label="job"):
    return await manager.start(
        root_task_id=root,
        agent_task_id="task-1",
        argv=[sys.executable, "-c", code],
        cwd=str(workspace),
        env=os.environ.copy(),
        label=label,
        command_echo="python -c <code>",
        log_directory=workspace / "background_jobs",
    )


@pytest.fixture
def workspaces(tmp_path):
    root = tmp_path / "agent_task_workspaces"
    (root / "ws1").mkdir(parents=True)
    return root


@pytest.fixture
def cleanup():
    pids = []
    yield pids
    for pid in pids:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(pid, signal.SIGKILL)


def _supervisors(manager):
    return [job.supervisor for jobs in manager._jobs.values() for job in jobs.values() if job.supervisor is not None]


async def _cancel(tasks):
    """Cancel supervisors the way a process exit would. A kept job's supervisor then ends without signaling it."""
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def _quit(manager):
    """End a manager the way a quit does: shut its jobs down, then let its supervisors go."""
    supervisors = _supervisors(manager)
    await manager.stop_all()
    await _cancel(supervisors)


@pytest.mark.asyncio
async def test_a_job_that_ends_leaves_its_exit_code_beside_its_log(workspaces):
    manager = BackgroundJobManager(**FAST)
    job = await _start(manager, workspaces / "ws1", "raise SystemExit(3)")

    await asyncio.wait_for(job.finished.wait(), timeout=20)

    assert job.exit_code == 3
    assert (workspaces / "ws1" / "background_jobs" / f"{job.job_id}.exit").read_text().strip() == "3"


@pytest.mark.asyncio
async def test_the_general_runtime_cap_is_twenty_four_hours():
    assert background_job_manager.MAX_JOB_RUNTIME_SECONDS == 24 * 60 * 60


@pytest.mark.asyncio
async def test_running_jobs_of_every_chain_are_listed_oldest_first(workspaces, cleanup):
    manager = BackgroundJobManager(**FAST)
    first = await _start(manager, workspaces / "ws1", SLEEP_FOREVER, root="root-1")
    second = await _start(manager, workspaces / "ws1", SLEEP_FOREVER, root="root-2")
    cleanup.extend([first.pid, second.pid])

    assert [job.job_id for job in manager.running_jobs_all()] == [first.job_id, second.job_id]

    await manager.stop_all()


@pytest.mark.asyncio
async def test_a_kept_job_survives_shutdown_and_a_job_not_kept_does_not(workspaces, cleanup):
    manager = BackgroundJobManager(**FAST)
    kept = await _start(manager, workspaces / "ws1", SLEEP_FOREVER, label="kept")
    stopped = await _start(manager, workspaces / "ws1", SLEEP_FOREVER, label="stopped")
    cleanup.extend([kept.pid, stopped.pid])

    assert manager.record_quit_decision([kept.job_id, "job-unknown"]) == [kept.job_id]
    await _quit(manager)

    assert _alive(kept.pid)
    await _until(lambda: not _alive(stopped.pid))
    record = read_manifest(manifest_path_for(kept.log_path))
    assert record is not None and record["job_id"] == kept.job_id and record["pid"] == kept.pid
    assert not manifest_path_for(stopped.log_path).exists()


@pytest.mark.asyncio
async def test_a_decision_that_lapses_keeps_nothing(workspaces, cleanup, monkeypatch):
    manager = BackgroundJobManager(**FAST)
    job = await _start(manager, workspaces / "ws1", SLEEP_FOREVER)
    cleanup.append(job.pid)
    manager.record_quit_decision([job.job_id])
    monkeypatch.setattr(background_job_manager, "QUIT_DECISION_TTL_SECONDS", -1.0)

    await manager.stop_all()

    await _until(lambda: not _alive(job.pid))


@pytest.mark.asyncio
async def test_without_any_decision_every_job_is_stopped(workspaces, cleanup):
    manager = BackgroundJobManager(**FAST)
    job = await _start(manager, workspaces / "ws1", SLEEP_FOREVER)
    cleanup.append(job.pid)

    await manager.stop_all()

    await _until(lambda: not _alive(job.pid))


@pytest.mark.asyncio
async def test_kill_all_now_skips_a_kept_job_and_kills_the_rest(workspaces, cleanup):
    manager = BackgroundJobManager(**FAST)
    kept = await _start(manager, workspaces / "ws1", SLEEP_FOREVER)
    other = await _start(manager, workspaces / "ws1", SLEEP_FOREVER)
    cleanup.extend([kept.pid, other.pid])
    manager.record_quit_decision([kept.job_id])
    supervisors = _supervisors(manager)

    assert manager.kill_all_now() == 1

    await _until(lambda: not _alive(other.pid))
    assert _alive(kept.pid)
    assert manifest_path_for(kept.log_path).exists()
    await _cancel(supervisors)


@pytest.mark.asyncio
async def test_kill_all_now_removes_the_manifest_of_a_job_whose_decision_lapsed(workspaces, cleanup, monkeypatch):
    manager = BackgroundJobManager(**FAST)
    job = await _start(manager, workspaces / "ws1", SLEEP_FOREVER)
    cleanup.append(job.pid)
    manager.record_quit_decision([job.job_id])
    assert manifest_path_for(job.log_path).exists()
    monkeypatch.setattr(background_job_manager, "QUIT_DECISION_TTL_SECONDS", -1.0)
    supervisors = _supervisors(manager)

    assert manager.kill_all_now() == 1

    await _until(lambda: not _alive(job.pid))
    assert not manifest_path_for(job.log_path).exists()
    await _cancel(supervisors)


@pytest.mark.asyncio
async def test_a_kept_job_is_adopted_by_the_next_manager_and_can_be_stopped(workspaces, cleanup):
    first = BackgroundJobManager(**FAST)
    job = await _start(first, workspaces / "ws1", "import time\nprint('started', flush=True)\ntime.sleep(60)")
    cleanup.append(job.pid)
    await _until(lambda: job.latest_line == "started")
    first.record_quit_decision([job.job_id])
    await _quit(first)

    second = BackgroundJobManager(**FAST)
    assert await second.adopt_kept_jobs(workspaces) == 1

    adopted = second.get("root-1", job.job_id)
    assert adopted is not None and adopted.is_running
    assert adopted.pid == job.pid and adopted.label == "job" and adopted.latest_line == "started"
    assert adopted.line_count == 1
    await second.stop("root-1", job.job_id, by_user=True)
    assert adopted.status == "stopped" and adopted.stop_reason == "stopped_by_user"
    await _until(lambda: not _alive(job.pid))
    assert not manifest_path_for(job.log_path).exists()


@pytest.mark.asyncio
async def test_an_adopted_job_keeps_counting_lines_after_the_ones_it_already_had(workspaces, cleanup):
    first = BackgroundJobManager(**FAST)
    code = "import time\nprint('one', flush=True)\ntime.sleep(1.5)\nprint('two', flush=True)\ntime.sleep(60)"
    job = await _start(first, workspaces / "ws1", code)
    cleanup.append(job.pid)
    await _until(lambda: job.line_count == 1)
    first.record_quit_decision([job.job_id])
    await _quit(first)

    second = BackgroundJobManager(**FAST)
    await second.adopt_kept_jobs(workspaces)
    adopted = second.get("root-1", job.job_id)

    await _until(lambda: adopted.line_count == 2)
    assert adopted.latest_line == "two"
    await second.stop_all()


@pytest.mark.asyncio
async def test_a_kept_job_that_ended_while_closed_comes_back_finished_with_its_exit_code(workspaces):
    first = BackgroundJobManager(**FAST)
    job = await _start(first, workspaces / "ws1", "import time\ntime.sleep(0.8)\nraise SystemExit(4)")
    first.record_quit_decision([job.job_id])
    await _quit(first)
    exit_path = workspaces / "ws1" / "background_jobs" / f"{job.job_id}.exit"
    await _until(exit_path.exists)

    second = BackgroundJobManager(**FAST)
    await second.adopt_kept_jobs(workspaces)
    adopted = second.get("root-1", job.job_id)
    await asyncio.wait_for(adopted.finished.wait(), timeout=10)

    assert adopted.status == "exited" and adopted.exit_code == 4
    assert not manifest_path_for(job.log_path).exists()
    assert second.has_unannounced_exit("root-1")


@pytest.mark.asyncio
async def test_a_process_that_is_not_the_recorded_one_is_never_signaled(workspaces, cleanup):
    first = BackgroundJobManager(**FAST)
    job = await _start(first, workspaces / "ws1", SLEEP_FOREVER)
    cleanup.append(job.pid)
    first.record_quit_decision([job.job_id])
    await _quit(first)
    path = manifest_path_for(job.log_path)
    path.write_text(path.read_text().replace(f'"process_started_at": {job.process_started_at}', f'"process_started_at": {(process_start_time(job.pid) or 0) + 5000}'))

    second = BackgroundJobManager(**FAST)
    await second.adopt_kept_jobs(workspaces)
    adopted = second.get("root-1", job.job_id)
    await asyncio.wait_for(adopted.finished.wait(), timeout=10)

    assert _alive(job.pid)
    assert adopted.status == "stopped" and adopted.exit_code is None and adopted.stop_reason == "lost"


@pytest.mark.asyncio
async def test_a_kept_job_past_the_kept_limit_is_cut_after_adoption(workspaces, cleanup):
    first = BackgroundJobManager(**FAST)
    job = await _start(first, workspaces / "ws1", SLEEP_FOREVER)
    cleanup.append(job.pid)
    first.record_quit_decision([job.job_id])
    await _quit(first)

    second = BackgroundJobManager(kept_max_runtime_seconds=0.0, **FAST)
    await second.adopt_kept_jobs(workspaces)
    adopted = second.get("root-1", job.job_id)
    await asyncio.wait_for(adopted.finished.wait(), timeout=15)

    assert adopted.status == "timed_out"
    await _until(lambda: not _alive(job.pid))


@pytest.mark.asyncio
async def test_a_malformed_manifest_is_deleted_and_adopts_nothing(workspaces):
    directory = workspaces / "ws1" / "background_jobs"
    directory.mkdir()
    bad = directory / "job-bad.job.json"
    bad.write_text("{not json")
    manager = BackgroundJobManager(**FAST)

    assert await manager.adopt_kept_jobs(workspaces) == 0
    assert not bad.exists()


@pytest.mark.asyncio
async def test_adopting_twice_does_not_register_a_job_twice(workspaces, cleanup):
    first = BackgroundJobManager(**FAST)
    job = await _start(first, workspaces / "ws1", SLEEP_FOREVER)
    cleanup.append(job.pid)
    first.record_quit_decision([job.job_id])
    await _quit(first)

    second = BackgroundJobManager(**FAST)
    assert await second.adopt_kept_jobs(workspaces) == 1
    assert await second.adopt_kept_jobs(workspaces) == 0
    await second.stop_all()
