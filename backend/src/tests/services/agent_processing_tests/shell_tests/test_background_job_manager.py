"""BackgroundJobManager: real child processes supervised in their own session, with limits, output, and chain-scoped lifecycle."""

from __future__ import annotations

import asyncio
import contextlib
import os
import sys

import pytest

from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_manager import (
    BackgroundJobLimitError,
    BackgroundJobManager,
    clamp_tail_chars,
)

FAST = {"poll_seconds": 0.05, "terminate_grace_seconds": 0.5}
SLEEP_FOREVER = "import time\ntime.sleep(60)"


@contextlib.asynccontextmanager
async def _manager(**overrides):
    manager = BackgroundJobManager(**{**FAST, **overrides})
    try:
        yield manager
    finally:
        await manager.stop_all()


async def _start(manager, tmp_path, code, *, root="root-1", label="job", env=None):
    return await manager.start(
        root_task_id=root,
        agent_task_id="task-1",
        argv=[sys.executable, "-c", code],
        cwd=str(tmp_path),
        env=env if env is not None else os.environ.copy(),
        label=label,
        command_echo="python -c <code>",
        log_directory=tmp_path / "logs",
    )


async def _finished(job):
    await asyncio.wait_for(job.finished.wait(), timeout=20)


async def _until(predicate, timeout=10.0):
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not predicate():
        if loop.time() > deadline:
            raise AssertionError("condition was not reached in time")
        await asyncio.sleep(0.02)


def _group_alive(pid):
    """False once no member of the group remains. macOS answers EPERM for a group that holds only zombies, and a zombie is already dead, so that counts as gone."""
    try:
        os.killpg(pid, 0)
        return True
    except (ProcessLookupError, PermissionError):
        return False


@pytest.mark.asyncio
async def test_a_job_runs_to_completion_and_records_its_output(tmp_path):
    async with _manager() as manager:
        job = await _start(manager, tmp_path, "print('hello')\nprint('done')", label="greeter")
        await _finished(job)

        assert job.status == "exited"
        assert job.exit_code == 0
        assert job.stop_reason is None
        assert job.latest_line == "done"
        assert job.line_count == 2
        assert open(job.log_path).read() == "hello\ndone\n"
        assert job.log_path.startswith(str(tmp_path / "logs"))
        described = manager.describe(job, tail_chars=1000)
        assert described["output_tail"] == "hello\ndone\n"
        assert described["output_truncated"] is False
        assert described["label"] == "greeter"


@pytest.mark.asyncio
async def test_a_nonzero_exit_code_is_recorded(tmp_path):
    async with _manager() as manager:
        job = await _start(manager, tmp_path, "import sys\nsys.exit(3)")
        await _finished(job)

        assert job.status == "exited"
        assert job.exit_code == 3


@pytest.mark.asyncio
async def test_the_job_runs_in_the_given_directory_with_the_given_environment(tmp_path):
    async with _manager() as manager:
        env = {**os.environ, "BASIL_JOB_TEST": "yes"}
        code = "import os\nprint(os.getcwd())\nprint(os.environ['BASIL_JOB_TEST'])"
        job = await _start(manager, tmp_path, code, env=env)
        await _finished(job)

        lines = open(job.log_path).read().splitlines()
        assert os.path.realpath(lines[0]) == os.path.realpath(str(tmp_path))
        assert lines[1] == "yes"


@pytest.mark.asyncio
async def test_a_job_cannot_wait_for_input(tmp_path):
    async with _manager() as manager:
        job = await _start(manager, tmp_path, "import sys\nprint(repr(sys.stdin.read()))")
        await _finished(job)

        assert job.exit_code == 0
        assert job.latest_line == "''"


@pytest.mark.asyncio
async def test_an_exit_is_announced_once(tmp_path):
    async with _manager() as manager:
        job = await _start(manager, tmp_path, "print('x')")
        assert manager.has_unannounced_exit("root-1") is False
        await _finished(job)

        assert manager.has_unannounced_exit("root-1") is True
        assert manager.take_unannounced_exits("root-1") == [job]
        assert manager.has_unannounced_exit("root-1") is False
        assert manager.take_unannounced_exits("root-1") == []


@pytest.mark.asyncio
async def test_a_running_job_is_not_an_exit_and_reports_its_latest_output(tmp_path):
    async with _manager() as manager:
        job = await _start(manager, tmp_path, "import time\nprint('Compiling 41/90', flush=True)\ntime.sleep(60)")
        await _until(lambda: job.latest_line == "Compiling 41/90")

        assert job.is_running
        assert manager.has_unannounced_exit("root-1") is False
        assert manager.latest_output("root-1") == ("Compiling 41/90", 1)
        assert manager.latest_output("another-root") is None


@pytest.mark.asyncio
async def test_stop_ends_the_job_and_everything_it_started(tmp_path):
    async with _manager() as manager:
        code = (
            "import subprocess, sys, time\n"
            "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])\n"
            "print('child-started', flush=True)\n"
            "time.sleep(60)"
        )
        job = await _start(manager, tmp_path, code)
        await _until(lambda: job.latest_line == "child-started")

        stopped = await manager.stop("root-1", job.job_id)

        assert stopped is job
        assert job.status == "stopped"
        assert job.stop_reason == "stopped"
        assert job.finished.is_set()
        await _until(lambda: not _group_alive(job.pid))


@pytest.mark.asyncio
async def test_stopping_an_unknown_or_foreign_job_returns_none(tmp_path):
    async with _manager() as manager:
        job = await _start(manager, tmp_path, SLEEP_FOREVER, root="root-1")

        assert await manager.stop("root-1", "job-missing") is None
        assert await manager.stop("root-2", job.job_id) is None
        assert job.is_running


@pytest.mark.asyncio
async def test_stopping_a_job_that_already_ended_changes_nothing(tmp_path):
    async with _manager() as manager:
        job = await _start(manager, tmp_path, "print('x')")
        await _finished(job)

        again = await manager.stop("root-1", job.job_id)

        assert again is job
        assert job.status == "exited"
        assert job.exit_code == 0


@pytest.mark.asyncio
async def test_a_chain_may_run_only_so_many_jobs_at_once(tmp_path):
    async with _manager(max_running_jobs=1) as manager:
        first = await _start(manager, tmp_path, SLEEP_FOREVER)

        with pytest.raises(BackgroundJobLimitError):
            await _start(manager, tmp_path, SLEEP_FOREVER)
        other_chain = await _start(manager, tmp_path, SLEEP_FOREVER, root="root-2")

        assert first.is_running and other_chain.is_running
        await manager.stop("root-1", first.job_id)
        replacement = await _start(manager, tmp_path, SLEEP_FOREVER)
        assert replacement.is_running


@pytest.mark.asyncio
async def test_a_job_that_runs_too_long_is_stopped(tmp_path):
    async with _manager(max_runtime_seconds=0.3) as manager:
        job = await _start(manager, tmp_path, SLEEP_FOREVER)
        await _finished(job)

        assert job.status == "timed_out"
        assert job.stop_reason == "timed_out"


@pytest.mark.asyncio
async def test_a_job_that_writes_too_much_is_stopped(tmp_path):
    async with _manager(max_log_bytes=2_000) as manager:
        code = "import time\nwhile True:\n    print('x' * 100, flush=True)\n    time.sleep(0.01)"
        job = await _start(manager, tmp_path, code)
        await _finished(job)

        assert job.status == "log_limit"
        assert job.stop_reason == "log_limit"


@pytest.mark.asyncio
async def test_a_missing_executable_registers_nothing_and_leaves_no_log(tmp_path):
    async with _manager() as manager:
        with pytest.raises(FileNotFoundError):
            await manager.start(
                root_task_id="root-1",
                agent_task_id="task-1",
                argv=["definitely-not-a-real-command-xyz"],
                cwd=str(tmp_path),
                env=os.environ.copy(),
                label="missing",
                command_echo="definitely-not-a-real-command-xyz",
                log_directory=tmp_path / "logs",
            )

        assert manager.jobs_for("root-1") == []
        assert list((tmp_path / "logs").glob("*.log")) == []


@pytest.mark.asyncio
async def test_stop_chain_stops_only_that_chain_and_forgets_it(tmp_path):
    async with _manager() as manager:
        mine = await _start(manager, tmp_path, SLEEP_FOREVER, root="root-1")
        theirs = await _start(manager, tmp_path, SLEEP_FOREVER, root="root-2")

        stopped = await manager.stop_chain("root-1")

        assert stopped == 1
        assert mine.status == "stopped"
        assert manager.jobs_for("root-1") == []
        assert theirs.is_running
        assert manager.get("root-2", theirs.job_id) is theirs
        assert await manager.stop_chain("root-1") == 0


@pytest.mark.asyncio
async def test_stop_all_stops_every_chain(tmp_path):
    async with _manager() as manager:
        first = await _start(manager, tmp_path, SLEEP_FOREVER, root="root-1")
        second = await _start(manager, tmp_path, SLEEP_FOREVER, root="root-2")

        assert await manager.stop_all() == 2

        assert first.finished.is_set() and second.finished.is_set()
        assert manager.jobs_for("root-1") == [] and manager.jobs_for("root-2") == []


@pytest.mark.asyncio
async def test_kill_all_now_kills_at_once_without_waiting(tmp_path):
    async with _manager() as manager:
        job = await _start(manager, tmp_path, SLEEP_FOREVER)

        assert manager.kill_all_now() == 1

        await _finished(job)
        assert job.status == "stopped"
        assert job.exit_code != 0
        assert manager.kill_all_now() == 0


@pytest.mark.asyncio
async def test_jobs_are_scoped_to_their_chain(tmp_path):
    async with _manager() as manager:
        job = await _start(manager, tmp_path, SLEEP_FOREVER, root="root-1")

        assert manager.get("root-1", job.job_id) is job
        assert manager.get("root-2", job.job_id) is None
        assert manager.jobs_for("root-2") == []


@pytest.mark.asyncio
async def test_only_the_newest_ended_jobs_are_remembered(tmp_path):
    async with _manager(max_finished_jobs=2) as manager:
        ended = []
        for index in range(4):
            job = await _start(manager, tmp_path, f"print({index})")
            await _finished(job)
            ended.append(job)

        kept = manager.jobs_for("root-1")

        assert [job.job_id for job in kept] == [ended[2].job_id, ended[3].job_id]


@pytest.mark.asyncio
async def test_a_running_job_is_never_forgotten_to_make_room(tmp_path):
    async with _manager(max_finished_jobs=1, max_running_jobs=3) as manager:
        running = await _start(manager, tmp_path, SLEEP_FOREVER)
        for index in range(3):
            job = await _start(manager, tmp_path, f"print({index})")
            await _finished(job)

        assert manager.get("root-1", running.job_id) is running
        assert len(manager.jobs_for("root-1")) == 2


@pytest.mark.asyncio
async def test_the_output_tail_redacts_secrets_and_says_when_it_left_output_out(tmp_path):
    async with _manager() as manager:
        code = "print('api_key=sk-secret123456789012')\nfor index in range(60):\n    print('line-%d' % index)"
        job = await _start(manager, tmp_path, code)
        await _finished(job)

        tail, truncated = manager.read_output_tail(job, 200)

        assert truncated is True
        assert len(tail) <= 200
        assert "sk-secret" not in tail
        assert tail.rstrip().endswith("line-59")
        full, full_truncated = manager.read_output_tail(job, 20_000)
        assert "[REDACTED]" in full
        assert "sk-secret" not in full
        assert full_truncated is False


@pytest.mark.asyncio
async def test_the_latest_line_is_redacted(tmp_path):
    async with _manager() as manager:
        job = await _start(manager, tmp_path, "print('Authorization: Bearer abcdefghijklmnop')")
        await _finished(job)

        assert "abcdefghijklmnop" not in job.latest_line
        assert "[REDACTED]" in job.latest_line


def test_tail_size_is_clamped():
    assert clamp_tail_chars(None) == 4_000
    assert clamp_tail_chars(0) == 4_000
    assert clamp_tail_chars(-5) == 4_000
    assert clamp_tail_chars(True) == 4_000
    assert clamp_tail_chars(10) == 200
    assert clamp_tail_chars(1_000) == 1_000
    assert clamp_tail_chars(10_000_000) == 20_000
