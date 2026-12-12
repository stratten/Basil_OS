"""The startup progress file lets a launcher tell a busy backend from a hung or dead one."""

from __future__ import annotations

import subprocess
import sys
import textwrap
import time
from pathlib import Path

from api.core.runtime import startup_progress
from api.core.runtime.startup_progress import (
    MAX_VALUE_CHARS,
    PROGRESS_FILE_ENV,
    STATE_FAILED,
    STATE_READY,
    STATE_STARTING,
    StartupProgress,
    default_progress_path,
)

BACKEND_SRC = str(Path(__file__).resolve().parents[2])


def read_record(path: Path) -> dict:
    record = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        key, _, value = line.partition("=")
        record[key] = value
    return record


class FakeClock:
    def __init__(self, now: float = 1000.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


def test_start_writes_the_first_record_for_this_process(tmp_path):
    path = tmp_path / "runtime" / "startup_progress.txt"
    clock = FakeClock()
    progress = StartupProgress(path, pid=4321, clock=clock, heartbeat_seconds=60)
    progress.start("Loading backend modules")
    try:
        record = read_record(path)
        assert record["schema"] == "1"
        assert record["pid"] == "4321"
        assert record["state"] == STATE_STARTING
        assert record["phase"] == "Loading backend modules"
        assert record["started_at"] == "1000.000"
        assert record["phase_started_at"] == "1000.000"
        assert record["updated_at"] == "1000.000"
        assert record["detail"] == ""
    finally:
        progress.stop()


def test_a_new_phase_restarts_the_phase_clock_but_a_repeated_one_does_not(tmp_path):
    path = tmp_path / "startup_progress.txt"
    clock = FakeClock()
    progress = StartupProgress(path, pid=1, clock=clock, heartbeat_seconds=60)
    progress.start("Loading backend modules")
    try:
        clock.now = 1010.0
        progress.begin_phase("Database migration: agent_tasks")
        assert read_record(path)["phase_started_at"] == "1010.000"

        clock.now = 1020.0
        progress.begin_phase("Database migration: agent_tasks")
        record = read_record(path)
        assert record["phase_started_at"] == "1010.000", "Repeating the phase name must not reset how long it has run"
        assert record["started_at"] == "1000.000"
    finally:
        progress.stop()


def test_the_heartbeat_refreshes_updated_at_while_the_phase_stays_put(tmp_path):
    path = tmp_path / "startup_progress.txt"
    progress = StartupProgress(path, pid=1, heartbeat_seconds=0.05)
    progress.start("Database migration: agent_tasks")
    try:
        first = float(read_record(path)["updated_at"])
        deadline = time.monotonic() + 3.0
        latest = first
        while time.monotonic() < deadline and latest <= first:
            time.sleep(0.05)
            latest = float(read_record(path)["updated_at"])
        assert latest > first
        assert read_record(path)["phase"] == "Database migration: agent_tasks"
    finally:
        progress.stop()


def test_ready_stops_the_heartbeat_and_later_phases_are_ignored(tmp_path):
    path = tmp_path / "startup_progress.txt"
    clock = FakeClock()
    progress = StartupProgress(path, pid=1, clock=clock, heartbeat_seconds=0.02)
    progress.start("Loading backend modules")
    progress.mark_ready()
    ready_text = path.read_text(encoding="utf-8")
    assert read_record(path)["state"] == STATE_READY

    clock.now = 2000.0
    progress.begin_phase("Late phase")
    progress.mark_failed("late failure")
    time.sleep(0.15)
    progress.stop()

    assert path.read_text(encoding="utf-8") == ready_text, "A ready backend must not rewrite its record"


def test_failed_records_the_detail_and_keeps_the_phase_it_died_in(tmp_path):
    path = tmp_path / "startup_progress.txt"
    progress = StartupProgress(path, pid=1, heartbeat_seconds=60)
    progress.start("Loading backend modules")
    progress.begin_phase("Starting agent task recovery")
    progress.mark_failed("Traceback\nValueError: boom")
    progress.stop()

    record = read_record(path)
    assert record["state"] == STATE_FAILED
    assert record["phase"] == "Starting agent task recovery"
    assert record["detail"] == "Traceback ValueError: boom"


def test_values_stay_on_one_line_and_are_bounded(tmp_path):
    path = tmp_path / "startup_progress.txt"
    progress = StartupProgress(path, pid=1, heartbeat_seconds=60)
    progress.start("first line\nsecond line\r\nthird")
    try:
        record = read_record(path)
        assert record["phase"] == "first line second line third"

        progress.begin_phase("x" * 5000)
        assert len(read_record(path)["phase"]) == MAX_VALUE_CHARS
        assert len(path.read_text(encoding="utf-8").splitlines()) == 8
    finally:
        progress.stop()


def test_an_unwritable_location_never_raises(tmp_path):
    blocker = tmp_path / "blocker"
    blocker.write_text("a file where a directory is needed", encoding="utf-8")
    progress = StartupProgress(blocker / "startup_progress.txt", pid=1, heartbeat_seconds=60)
    progress.start("Loading backend modules")
    progress.begin_phase("Another phase")
    progress.mark_ready()
    progress.stop()


def test_the_default_path_honors_the_override_and_skips_validation_runtimes(tmp_path):
    assert default_progress_path({PROGRESS_FILE_ENV: str(tmp_path / "custom.txt")}) == tmp_path / "custom.txt"
    assert default_progress_path({"BASIL_RUNTIME_PROFILE": "validation"}) is None
    assert default_progress_path({
        "BASIL_RUNTIME_PROFILE": "validation",
        PROGRESS_FILE_ENV: str(tmp_path / "session.txt"),
    }) == tmp_path / "session.txt"
    assert default_progress_path({}) == Path.home() / ".basil" / "runtime" / "startup_progress.txt"


def test_module_functions_are_no_ops_before_start():
    startup_progress.reset_for_tests()
    startup_progress.begin_phase("anything")
    startup_progress.ready()
    startup_progress.failed("anything")


def test_module_start_with_an_explicit_path_reports_and_marks_ready(tmp_path):
    path = tmp_path / "startup_progress.txt"
    startup_progress.reset_for_tests()
    try:
        assert startup_progress.start("Loading backend modules", path=path) is not None
        startup_progress.begin_phase("Opening the database")
        assert read_record(path)["phase"] == "Opening the database"
        startup_progress.ready()
        assert read_record(path)["state"] == STATE_READY
    finally:
        startup_progress.reset_for_tests()


def test_under_pytest_the_module_does_not_write_the_owners_real_file():
    startup_progress.reset_for_tests()
    assert startup_progress.start("Loading backend modules") is None


def test_a_process_that_exits_while_starting_leaves_a_failed_record(tmp_path):
    path = tmp_path / "startup_progress.txt"
    script = textwrap.dedent(
        f"""
        import sys
        from pathlib import Path
        sys.path.insert(0, {BACKEND_SRC!r})
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "startup_progress", {str(Path(BACKEND_SRC) / "api" / "core" / "runtime" / "startup_progress.py")!r}
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.start("Loading backend modules", path=Path({str(path)!r}))
        module.begin_phase("Database migration: agent_tasks")
        raise SystemExit(3)
        """
    )
    result = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True, timeout=60)
    assert result.returncode == 3, result.stderr

    record = read_record(path)
    assert record["state"] == STATE_FAILED
    assert record["phase"] == "Database migration: agent_tasks"
    assert "Database migration: agent_tasks" in record["detail"]
