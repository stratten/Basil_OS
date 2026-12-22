"""The exit-file wrapper, process identity, manifests, and the adopted-process stand-in behind jobs that outlive a quit."""

from __future__ import annotations

import asyncio
import contextlib
import os
import signal
import subprocess
import sys
import time

import pytest

from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_persistence import (
    LIMIT_SUFFIX,
    AdoptedProcess,
    exit_path_for,
    is_same_process,
    manifest_path_for,
    process_start_time,
    read_exit_code,
    read_manifest,
    wrap_argv,
    write_manifest,
)


class _Job:
    job_id = "job-1"
    root_task_id = "root-1"
    agent_task_id = "task-1"
    label = "Build"
    command_echo = "make"
    cwd = "/tmp"
    pid = 4321
    started_at = 1000.0
    read_offset = 12
    line_count = 3
    latest_line = "compiling"

    def __init__(self, log_path) -> None:
        self.log_path = str(log_path)


def test_wrap_argv_runs_the_command_under_the_sh_wrapper(tmp_path):
    argv = wrap_argv(["echo", "hi"], tmp_path / "job.exit", 90, poll_seconds=2)

    assert argv[0] == sys.executable
    assert argv[1].endswith("shell/job_watchdog_runner.py") and "-m" not in argv[1:3]
    assert argv[2:5] == [str(tmp_path / "job.exit"), "90", "2.0"]
    assert argv[5:] == ["--", "echo", "hi"]


def test_the_wrapper_records_the_exit_code_and_returns_it(tmp_path):
    exit_path = tmp_path / "job.exit"

    result = subprocess.run(wrap_argv([sys.executable, "-c", "raise SystemExit(7)"], exit_path, 60), timeout=20)

    assert result.returncode == 7
    assert read_exit_code(exit_path) == 7
    assert not (tmp_path / "job.exit.tmp").exists()


def test_the_wrapper_passes_arguments_with_spaces_and_quotes_through_unchanged(tmp_path):
    exit_path = tmp_path / "job.exit"
    output = tmp_path / "out.txt"
    code = "import sys; open(sys.argv[1], 'w').write(sys.argv[2])"

    subprocess.run(wrap_argv([sys.executable, "-c", code, str(output), "a b 'c' \"d\" $HOME"], exit_path, 60), check=True, timeout=20)

    assert output.read_text() == "a b 'c' \"d\" $HOME"


def test_the_watchdog_cuts_a_job_at_the_limit_and_leaves_a_marker(tmp_path):
    exit_path = tmp_path / "job.exit"
    process = subprocess.Popen(wrap_argv(["sleep", "60"], exit_path, 1, poll_seconds=1), start_new_session=True)
    try:
        process.wait(timeout=20)
    finally:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.killpg(process.pid, signal.SIGKILL)

    assert (tmp_path / f"job.exit{LIMIT_SUFFIX}").exists()


def test_the_watchdog_does_not_outlive_a_job_that_ends_on_its_own(tmp_path):
    exit_path = tmp_path / "job.exit"

    subprocess.run(wrap_argv(["true"], exit_path, 3600, poll_seconds=1), check=True, timeout=20)

    assert read_exit_code(exit_path) == 0
    assert not (tmp_path / f"job.exit{LIMIT_SUFFIX}").exists()


def test_read_exit_code_is_none_for_a_missing_or_garbled_file(tmp_path):
    assert read_exit_code(tmp_path / "missing.exit") is None
    garbled = tmp_path / "garbled.exit"
    garbled.write_text("not a number")
    assert read_exit_code(garbled) is None


def test_a_process_is_the_same_only_when_alive_and_started_when_recorded():
    started = process_start_time(os.getpid())

    assert is_same_process(os.getpid(), started) is True
    assert is_same_process(os.getpid(), None) is True
    assert is_same_process(os.getpid(), (started or time.time()) + 1000) is False


def test_an_ended_process_is_not_the_same_process(tmp_path):
    finished = subprocess.Popen(["true"])
    finished.wait()

    assert is_same_process(finished.pid, None) is False


def test_a_manifest_round_trips_and_stays_private(tmp_path):
    log_path = tmp_path / "job-1.log"
    path = write_manifest(job=_Job(log_path), exit_path=str(exit_path_for(log_path)), process_started_at=1234.5)

    assert path == manifest_path_for(log_path)
    assert path.name == "job-1.job.json"
    assert oct(path.stat().st_mode & 0o777) == "0o600"
    record = read_manifest(path)
    assert record is not None
    assert record["pid"] == 4321 and record["read_offset"] == 12 and record["process_started_at"] == 1234.5
    assert record["exit_path"] == str(tmp_path / "job-1.exit")
    assert not list(tmp_path.glob("*.tmp"))


@pytest.mark.parametrize("text", ["", "not json", "[]", '{"version": 2}', '{"version": 1}'])
def test_a_malformed_manifest_is_rejected(tmp_path, text):
    path = tmp_path / "bad.job.json"
    path.write_text(text)

    assert read_manifest(path) is None


def test_a_manifest_with_a_wrong_field_type_is_rejected(tmp_path):
    log_path = tmp_path / "job-1.log"
    path = write_manifest(job=_Job(log_path), exit_path="x.exit", process_started_at=None)
    text = path.read_text().replace('"pid": 4321', '"pid": "4321"')
    path.write_text(text)

    assert read_manifest(path) is None


@pytest.mark.asyncio
async def test_an_adopted_process_reports_the_recorded_exit_code(tmp_path):
    finished = subprocess.Popen(["true"])
    finished.wait()
    exit_path = tmp_path / "job.exit"
    exit_path.write_text("5\n")
    process = AdoptedProcess(pid=finished.pid, exit_path=exit_path, expected_start_time=None, poll_seconds=0.02)

    assert await asyncio.wait_for(process.wait(), timeout=5) == 5
    assert process.returncode == 5 and process.ended_reason is None and process.unobserved_exit is False


@pytest.mark.asyncio
async def test_an_adopted_process_cut_at_the_limit_says_so(tmp_path):
    finished = subprocess.Popen(["true"])
    finished.wait()
    exit_path = tmp_path / "job.exit"
    (tmp_path / f"job.exit{LIMIT_SUFFIX}").write_text("")
    process = AdoptedProcess(pid=finished.pid, exit_path=exit_path, expected_start_time=None, poll_seconds=0.02)

    await asyncio.wait_for(process.wait(), timeout=5)

    assert process.ended_reason == "timed_out"


@pytest.mark.asyncio
async def test_an_adopted_process_that_left_no_exit_file_is_lost(tmp_path):
    finished = subprocess.Popen(["true"])
    finished.wait()
    process = AdoptedProcess(pid=finished.pid, exit_path=tmp_path / "job.exit", expected_start_time=None, poll_seconds=0.02)

    await asyncio.wait_for(process.wait(), timeout=5)

    assert process.ended_reason == "lost"
    assert process.unobserved_exit is True
    assert process.returncode == -1


@pytest.mark.asyncio
async def test_an_adopted_process_waits_while_the_recorded_process_runs(tmp_path):
    running = subprocess.Popen(["sleep", "30"])
    try:
        process = AdoptedProcess(pid=running.pid, exit_path=tmp_path / "job.exit", expected_start_time=process_start_time(running.pid), poll_seconds=0.02)
        waiter = asyncio.create_task(process.wait())
        await asyncio.sleep(0.2)
        assert not waiter.done()
        running.kill()
        running.wait()
        await asyncio.wait_for(waiter, timeout=5)
    finally:
        if running.poll() is None:
            running.kill()
