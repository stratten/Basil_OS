"""BackgroundJobManager tells the task window what the chain's jobs look like, and lets the person stop or dismiss one."""

from __future__ import annotations

import asyncio
import contextlib
import os
import sys

import pytest

from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_manager import (
    STOPPED_BY_USER,
    BackgroundJobManager,
)

SLEEP_FOREVER = "import time\ntime.sleep(60)"


class _Recorder:
    def __init__(self) -> None:
        self.events: list[tuple[str, list[dict]]] = []

    async def __call__(self, root_task_id, jobs) -> None:
        self.events.append((root_task_id, jobs))

    def last(self, root="root-1") -> list[dict]:
        matching = [jobs for event_root, jobs in self.events if event_root == root]
        return matching[-1] if matching else []


@contextlib.asynccontextmanager
async def _manager(recorder, **overrides):
    manager = BackgroundJobManager(poll_seconds=0.05, terminate_grace_seconds=0.5, publisher=recorder, **overrides)
    try:
        yield manager
    finally:
        await manager.stop_all()


async def _start(manager, tmp_path, code, *, root="root-1", label="job"):
    return await manager.start(
        root_task_id=root,
        agent_task_id="task-1",
        argv=[sys.executable, "-c", code],
        cwd=str(tmp_path),
        env=os.environ.copy(),
        label=label,
        command_echo="python -c <code>",
        log_directory=tmp_path / "logs",
    )


async def _until(predicate, timeout=10.0):
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not predicate():
        if loop.time() > deadline:
            raise AssertionError("condition was not reached in time")
        await asyncio.sleep(0.02)


@pytest.mark.asyncio
async def test_starting_a_job_publishes_it_as_running(tmp_path):
    recorder = _Recorder()
    async with _manager(recorder) as manager:
        job = await _start(manager, tmp_path, SLEEP_FOREVER, label="Run the suite")
        await _until(lambda: recorder.events)

        (entry,) = recorder.last()
        assert entry["job_id"] == job.job_id
        assert entry["label"] == "Run the suite"
        assert entry["status"] == "running"
        assert entry["exit_code"] is None
        assert entry["finished_at"] is None
        assert entry["started_at"] == job.started_at


@pytest.mark.asyncio
async def test_the_published_job_leaves_out_the_log_path_and_pid(tmp_path):
    recorder = _Recorder()
    async with _manager(recorder) as manager:
        await _start(manager, tmp_path, SLEEP_FOREVER)
        await _until(lambda: recorder.events)

        (entry,) = recorder.last()
        assert "log_path" not in entry
        assert "pid" not in entry
        assert "cwd" not in entry


@pytest.mark.asyncio
async def test_output_from_a_running_job_is_published_while_it_runs(tmp_path):
    recorder = _Recorder()
    async with _manager(recorder) as manager:
        await _start(manager, tmp_path, "import sys, time\nprint('step one', flush=True)\nsys.stdout.flush()\ntime.sleep(60)")
        await _until(lambda: recorder.events and recorder.last() and recorder.last()[0]["latest_line"] == "step one")

        (entry,) = recorder.last()
        assert entry["status"] == "running"
        assert entry["line_count"] == 1


@pytest.mark.asyncio
async def test_an_exit_is_published_with_its_code_and_final_output(tmp_path):
    recorder = _Recorder()
    async with _manager(recorder) as manager:
        job = await _start(manager, tmp_path, "print('all done')\nraise SystemExit(3)")
        await asyncio.wait_for(job.finished.wait(), timeout=20)
        await _until(lambda: recorder.last() and recorder.last()[0]["status"] == "exited")

        (entry,) = recorder.last()
        assert entry["exit_code"] == 3
        assert entry["latest_line"] == "all done"
        assert entry["finished_at"] is not None


@pytest.mark.asyncio
async def test_a_stop_by_the_user_is_recorded_as_such_and_leaves_the_ending_for_the_agent(tmp_path):
    recorder = _Recorder()
    async with _manager(recorder) as manager:
        job = await _start(manager, tmp_path, SLEEP_FOREVER)

        stopped = await manager.stop("root-1", job.job_id, by_user=True)

        assert stopped is job
        assert job.status == "stopped"
        assert job.stop_reason == STOPPED_BY_USER
        assert manager.has_unannounced_exit("root-1") is True
        await _until(lambda: recorder.last() and recorder.last()[0]["status"] == "stopped")
        assert recorder.last()[0]["stop_reason"] == STOPPED_BY_USER


@pytest.mark.asyncio
async def test_a_stop_by_the_agent_is_already_known_to_it(tmp_path):
    recorder = _Recorder()
    async with _manager(recorder) as manager:
        job = await _start(manager, tmp_path, SLEEP_FOREVER)

        await manager.stop("root-1", job.job_id)

        assert job.stop_reason == "stopped"
        assert manager.has_unannounced_exit("root-1") is False


@pytest.mark.asyncio
async def test_a_finished_job_can_be_dismissed_and_leaves_the_published_list(tmp_path):
    recorder = _Recorder()
    async with _manager(recorder) as manager:
        job = await _start(manager, tmp_path, "print('x')")
        await asyncio.wait_for(job.finished.wait(), timeout=20)

        dismissed = manager.dismiss("root-1", job.job_id)

        assert dismissed is job
        assert job.dismissed is True
        assert manager.ui_snapshot("root-1") == []
        await _until(lambda: recorder.events and recorder.events[-1][1] == [])
        # The agent can still see it.
        assert manager.get("root-1", job.job_id) is job


@pytest.mark.asyncio
async def test_a_running_job_cannot_be_dismissed(tmp_path):
    recorder = _Recorder()
    async with _manager(recorder) as manager:
        job = await _start(manager, tmp_path, SLEEP_FOREVER)

        manager.dismiss("root-1", job.job_id)

        assert job.dismissed is False
        assert len(manager.ui_snapshot("root-1")) == 1


@pytest.mark.asyncio
async def test_dismissing_an_unknown_job_returns_none(tmp_path):
    async with _manager(_Recorder()) as manager:
        assert manager.dismiss("root-1", "job-nope") is None


@pytest.mark.asyncio
async def test_the_list_is_per_chain_and_oldest_first(tmp_path):
    recorder = _Recorder()
    async with _manager(recorder) as manager:
        first = await _start(manager, tmp_path, SLEEP_FOREVER, label="first")
        second = await _start(manager, tmp_path, SLEEP_FOREVER, label="second")
        await _start(manager, tmp_path, SLEEP_FOREVER, root="root-2", label="other chain")

        labels = [entry["label"] for entry in manager.ui_snapshot("root-1")]

        assert labels == ["first", "second"]
        assert [entry["job_id"] for entry in manager.ui_snapshot("root-1")] == [first.job_id, second.job_id]
        assert [entry["label"] for entry in manager.ui_snapshot("root-2")] == ["other chain"]


@pytest.mark.asyncio
async def test_stopping_a_chain_publishes_an_empty_list(tmp_path):
    recorder = _Recorder()
    async with _manager(recorder) as manager:
        await _start(manager, tmp_path, SLEEP_FOREVER)

        await manager.stop_chain("root-1")

        await _until(lambda: recorder.events and recorder.events[-1][1] == [])


@pytest.mark.asyncio
async def test_stopping_a_chain_that_never_ran_a_job_publishes_nothing(tmp_path):
    recorder = _Recorder()
    async with _manager(recorder) as manager:
        assert await manager.stop_chain("root-never-ran-a-job") == 0

        # Publishing runs in the background, so give any stray publish a chance to land before asserting there was none.
        await asyncio.sleep(0.2)
        assert recorder.events == []


@pytest.mark.asyncio
async def test_stopping_a_chain_whose_jobs_all_finished_still_publishes_the_cleared_list(tmp_path):
    recorder = _Recorder()
    async with _manager(recorder) as manager:
        job = await _start(manager, tmp_path, "print('done')")
        await asyncio.wait_for(job.finished.wait(), timeout=20)
        await _until(lambda: recorder.events and recorder.events[-1][1] != [])
        published_before = len(recorder.events)

        assert await manager.stop_chain("root-1") == 0

        await _until(lambda: len(recorder.events) > published_before and recorder.events[-1][1] == [])


@pytest.mark.asyncio
async def test_a_publisher_that_fails_does_not_disturb_the_job(tmp_path):
    async def failing(_root, _jobs):
        raise RuntimeError("socket gone")

    manager = BackgroundJobManager(poll_seconds=0.05, terminate_grace_seconds=0.5, publisher=failing)
    try:
        job = await _start(manager, tmp_path, "print('fine')")
        await asyncio.wait_for(job.finished.wait(), timeout=20)

        assert job.status == "exited"
        assert job.exit_code == 0
    finally:
        await manager.stop_all()
