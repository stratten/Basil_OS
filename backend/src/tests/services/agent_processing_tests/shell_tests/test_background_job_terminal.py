"""A background job's output goes through a pseudo-terminal, so it appears as it is printed instead of in a late burst."""

from __future__ import annotations

import asyncio
import contextlib
import os
import sys
import time

import pytest

from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_manager import BackgroundJobManager

pytestmark = pytest.mark.skipif(os.name != "posix", reason="The terminal is used on macOS and Linux only")

FAST = {"poll_seconds": 0.05, "terminate_grace_seconds": 0.5}
TAIL = 20_000


@contextlib.asynccontextmanager
async def _manager():
    manager = BackgroundJobManager(**FAST)
    try:
        yield manager
    finally:
        await manager.stop_all()


def _env(**extra: str) -> dict:
    env = os.environ.copy()
    env.pop("PYTHONUNBUFFERED", None)
    env.update(extra)
    return env


async def _start(manager, tmp_path, code, env):
    return await manager.start(
        root_task_id="root-1",
        agent_task_id="task-1",
        argv=[sys.executable, "-c", code],
        cwd=str(tmp_path),
        env=env,
        label="job",
        command_echo="python -c <code>",
        log_directory=tmp_path / "logs",
    )


async def _finished(job, timeout=20):
    await asyncio.wait_for(job.finished.wait(), timeout=timeout)


async def _until(predicate, timeout=8.0):
    deadline = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() > deadline:
            raise AssertionError("condition was not reached in time")
        await asyncio.sleep(0.05)


def _tail(manager, job) -> str:
    return manager.read_output_tail(job, TAIL)[0]


@pytest.mark.asyncio
async def test_a_line_is_in_the_log_while_the_job_is_still_running(tmp_path):
    code = "import time\nprint('first line')\ntime.sleep(8)\nprint('second line')"
    async with _manager() as manager:
        job = await _start(manager, tmp_path, code, _env())
        await _until(lambda: "first line" in _tail(manager, job), timeout=5)
        assert job.status == "running"
        assert "second line" not in _tail(manager, job)


@pytest.mark.asyncio
async def test_the_command_sees_a_terminal_unless_the_switch_is_turned_off(tmp_path):
    code = "import sys\nprint('terminal' if sys.stdout.isatty() and sys.stderr.isatty() else 'plain')"
    async with _manager() as manager:
        with_terminal = await _start(manager, tmp_path, code, _env())
        await _finished(with_terminal)
        assert _tail(manager, with_terminal).strip() == "terminal"

        without = await _start(manager, tmp_path, code, _env(BASIL_JOB_TERMINAL="0"))
        await _finished(without)
        assert _tail(manager, without).strip() == "plain"


@pytest.mark.asyncio
async def test_standard_output_and_error_stay_in_the_order_they_were_written(tmp_path):
    code = "import sys\nprint('one')\nprint('two', file=sys.stderr)\nprint('three')\nprint('four', file=sys.stderr)"
    async with _manager() as manager:
        job = await _start(manager, tmp_path, code, _env())
        await _finished(job)
        assert _tail(manager, job).split() == ["one", "two", "three", "four"]


@pytest.mark.asyncio
async def test_the_log_has_plain_line_breaks_and_no_carriage_returns(tmp_path):
    async with _manager() as manager:
        job = await _start(manager, tmp_path, "print('a')\nprint('b')", _env())
        await _finished(job)
        with open(job.log_path, "rb") as handle:
            assert handle.read() == b"a\nb\n"


@pytest.mark.asyncio
async def test_a_lot_of_output_does_not_block_the_command(tmp_path):
    code = "for index in range(4000):\n    print('line %05d ' % index + 'x' * 90)"
    async with _manager() as manager:
        job = await _start(manager, tmp_path, code, _env())
        await _finished(job, timeout=30)
        assert job.status == "exited"
        assert job.exit_code == 0
        assert "line 03999" in _tail(manager, job)


@pytest.mark.asyncio
async def test_a_program_left_running_by_the_command_does_not_keep_the_job_from_ending(tmp_path):
    # The watchdog looks for the command's exit every few seconds, so the leftover program has to outlive that by a wide margin for the test to tell "ended on time" from "waited for the leftover program".
    pid_file = tmp_path / "leftover.pid"
    code = (
        "import subprocess, sys\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(40)'])\n"
        f"open({str(pid_file)!r}, 'w').write(str(child.pid))\n"
        "print('parent done')"
    )
    started = time.monotonic()
    async with _manager() as manager:
        job = await _start(manager, tmp_path, code, _env())
        try:
            await _finished(job, timeout=20)
            assert time.monotonic() - started < 20
            assert job.status == "exited"
            assert "parent done" in _tail(manager, job)
        finally:
            if pid_file.exists():
                with contextlib.suppress(ProcessLookupError, ValueError):
                    os.kill(int(pid_file.read_text()), 9)


@pytest.mark.asyncio
async def test_a_job_is_reported_finished_as_soon_as_its_command_exits(tmp_path):
    # The watchdog's limit check runs every five seconds by default; the end of the command must not wait for it.
    async with _manager() as manager:
        started = time.monotonic()
        job = await _start(manager, tmp_path, "print('quick')", _env())
        await _finished(job, timeout=15)
        assert time.monotonic() - started < 3


@pytest.mark.asyncio
async def test_the_exit_code_is_still_reported_with_a_terminal(tmp_path):
    async with _manager() as manager:
        job = await _start(manager, tmp_path, "import sys\nprint('failing')\nsys.exit(3)", _env())
        await _finished(job)
        assert job.exit_code == 3
        assert "failing" in _tail(manager, job)
