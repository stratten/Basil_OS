"""dev.sh decides between "still starting" and "failed" with scripts/backend_startup_verdict.sh, so it must wait through a long step, fail a hung or dead backend by name, and ignore a record left by an earlier run."""

from __future__ import annotations

import subprocess
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = REPO_ROOT / "scripts" / "backend_startup_verdict.sh"


def write_record(path: Path, **fields) -> None:
    now = time.time()
    record = {
        "schema": "1",
        "pid": "4242",
        "state": "starting",
        "phase": "Database migration: agent tasks table",
        "detail": "",
        "started_at": f"{now - 40:.3f}",
        "phase_started_at": f"{now - 25:.3f}",
        "updated_at": f"{now:.3f}",
    }
    record.update({key: str(value) for key, value in fields.items()})
    path.write_text("".join(f"{key}={value}\n" for key, value in record.items()), encoding="utf-8")


def verdict(path: Path, *, pid: int = 4242, wait_started: float | None = None, launched_after: float | str = "", env: dict | None = None):
    started = int(wait_started if wait_started is not None else time.time())
    command = (
        f'set -euo pipefail; source "{SCRIPT}"; '
        f'backend_startup_verdict {pid} "{path}" {started} "{launched_after}"; '
        'printf "%s\\n%s\\n%s\\n" "$STARTUP_VERDICT" "$STARTUP_STATUS" "$STARTUP_REASON"'
    )
    result = subprocess.run(["/bin/bash", "-c", command], capture_output=True, text=True, timeout=30, env={"PATH": "/usr/bin:/bin", **(env or {})})
    assert result.returncode == 0, result.stderr
    lines = result.stdout.split("\n")
    return lines[0], lines[1], lines[2]


def test_a_long_step_with_a_fresh_heartbeat_keeps_waiting_and_names_the_step(tmp_path):
    record = tmp_path / "startup_progress.txt"
    write_record(record, phase_started_at=f"{time.time() - 300:.3f}", started_at=f"{time.time() - 320:.3f}")

    state, status, reason = verdict(record)

    assert state == "waiting"
    assert "Database migration: agent tasks table" in status
    assert "300s in this step" in status or "301s in this step" in status
    assert reason == ""


def test_a_heartbeat_that_stopped_is_a_hung_backend(tmp_path):
    record = tmp_path / "startup_progress.txt"
    write_record(record, updated_at=f"{time.time() - 90:.3f}")

    state, _, reason = verdict(record)

    assert state == "failed"
    assert "hung" in reason
    assert "Database migration: agent tasks table" in reason


def test_a_step_past_the_limit_is_stuck_even_with_a_live_heartbeat(tmp_path):
    record = tmp_path / "startup_progress.txt"
    write_record(record, phase_started_at=f"{time.time() - 120:.3f}")

    state, _, reason = verdict(record, env={"BASIL_STARTUP_PHASE_LIMIT_SECONDS": "60"})

    assert state == "failed"
    assert "past the 60s limit" in reason


def test_a_reported_failure_is_returned_with_its_phase_and_detail(tmp_path):
    record = tmp_path / "startup_progress.txt"
    write_record(record, state="failed", phase="Starting model services", detail="ValueError: boom")

    state, _, reason = verdict(record)

    assert state == "failed"
    assert "Starting model services" in reason
    assert "ValueError: boom" in reason


def test_a_backend_that_is_ready_but_does_not_answer_health_fails_after_the_grace(tmp_path):
    record = tmp_path / "startup_progress.txt"
    write_record(record, state="ready", phase="Ready", phase_started_at=f"{time.time() - 5:.3f}")
    assert verdict(record)[0] == "waiting"

    write_record(record, state="ready", phase="Ready", phase_started_at=f"{time.time() - 45:.3f}")
    state, _, reason = verdict(record)

    assert state == "failed"
    assert "/health still does not answer" in reason


def test_a_record_from_an_earlier_run_is_ignored(tmp_path):
    record = tmp_path / "startup_progress.txt"
    write_record(record, pid="1111", state="ready", started_at=f"{time.time() - 86400:.3f}", updated_at=f"{time.time() - 86000:.3f}")

    state, status, _ = verdict(record, pid=4242, launched_after=time.time() - 10)

    assert state == "waiting"
    assert "waiting for the backend to report startup progress" in status


def test_no_progress_for_this_launch_fails_only_after_the_silent_limit(tmp_path):
    record = tmp_path / "missing.txt"

    assert verdict(record, wait_started=time.time() - 30)[0] == "waiting"

    state, _, reason = verdict(record, wait_started=time.time() - 75)
    assert state == "failed"
    assert "reported no startup progress" in reason


def test_a_wrapper_pid_is_matched_by_the_launch_time(tmp_path):
    record = tmp_path / "startup_progress.txt"
    write_record(record, pid="9999", started_at=f"{time.time() - 20:.3f}")

    state, status, _ = verdict(record, pid=4242, launched_after=time.time() - 30)

    assert state == "waiting"
    assert "Database migration" in status


def test_a_garbled_record_does_not_crash_the_verdict(tmp_path):
    record = tmp_path / "startup_progress.txt"
    record.write_text("pid=4242\nstate=starting\nupdated_at=not-a-number\nphase_started_at=\n", encoding="utf-8")

    state, _, reason = verdict(record)

    assert state in {"waiting", "failed"}
    assert reason == "" or "hung" in reason


def test_the_failure_report_survives_a_log_with_no_warnings_and_a_missing_log(tmp_path):
    quiet = tmp_path / "quiet.log"
    quiet.write_text("2026-12-08 06:14:10 - api.x - INFO - fine\n", encoding="utf-8")
    for log in (quiet, tmp_path / "does-not-exist.log"):
        command = f'set -euo pipefail; source "{SCRIPT}"; print_backend_startup_failure "reason" "{log}"; echo reached-the-end'

        result = subprocess.run(["/bin/bash", "-c", command], capture_output=True, text=True, timeout=30)

        assert result.returncode == 0, result.stderr
        assert "reached-the-end" in result.stdout


def test_the_failure_report_names_the_reason_the_log_and_the_errors(tmp_path):
    log = tmp_path / "uvicorn.log"
    log.write_text(
        "2026-12-08 06:14:10 - api.x - INFO - fine\n"
        "2026-12-08 06:14:11 - api.y - ERROR - the database is locked\n"
        "Traceback (most recent call last):\n"
        "2026-12-08 06:14:12 - api.z - INFO - routine\n",
        encoding="utf-8",
    )
    command = f'set -euo pipefail; source "{SCRIPT}"; print_backend_startup_failure "it hung in Starting model services" "{log}"'

    result = subprocess.run(["/bin/bash", "-c", command], capture_output=True, text=True, timeout=30)

    assert result.returncode == 0, result.stderr
    assert "Backend failed to start: it hung in Starting model services" in result.stdout
    assert str(log) in result.stdout
    assert "the database is locked" in result.stdout
    assert "Traceback" in result.stdout


PACKAGED_LAUNCHER = REPO_ROOT / "build" / "scripts" / "start_backend.sh"
VERDICT_BEGIN = "# BEGIN backend_startup_verdict"
VERDICT_END = "# END backend_startup_verdict"


def packaged_verdict_block() -> str:
    text = PACKAGED_LAUNCHER.read_text(encoding="utf-8")
    start = text.index(VERDICT_BEGIN) + len(VERDICT_BEGIN) + 1
    return text[start : text.index(VERDICT_END)]


def packaged_wait_section() -> str:
    text = PACKAGED_LAUNCHER.read_text(encoding="utf-8")
    return text[text.index(VERDICT_BEGIN) :]


def test_the_packaged_launcher_carries_an_identical_copy_of_the_verdict_library():
    library = SCRIPT.read_text(encoding="utf-8")
    library_body = library[library.index("# Prints the value of one key") :]

    assert packaged_verdict_block() == library_body


def write_packaged_harness(tmp_path: Path, *, pid: int, port: int) -> Path:
    harness = tmp_path / "wait_section.sh"
    harness.write_text(
        "set -euo pipefail\n"
        'log() { echo "$*"; }\n'
        f"BACKEND_PORT={port}\n"
        f"ACTUAL_BACKEND_PID={pid}\n"
        f'SERVER_PORT_FILE="{tmp_path / "server_port"}"\n'
        f'BOOTSTRAP_LOG="{tmp_path / "bootstrap.log"}"\n'
        f'BACKEND_LOG_FILE="{tmp_path / "backend.log"}"\n'
        f'BACKEND_PID_FILE="{tmp_path / "pid"}"\n'
        + packaged_wait_section(),
        encoding="utf-8",
    )
    (tmp_path / "backend.log").write_text("2026-12-08 06:14:11 - api.y - ERROR - the database is locked\n", encoding="utf-8")
    return harness


def packaged_wait_environment(tmp_path: Path, progress: Path) -> dict:
    return {"PATH": "/usr/bin:/bin", "HOME": str(tmp_path), "BASIL_STARTUP_PROGRESS_FILE": str(progress)}


def run_packaged_wait(tmp_path: Path, *, pid: int, port: int, progress: Path):
    harness = write_packaged_harness(tmp_path, pid=pid, port=port)
    return subprocess.run(["/bin/bash", str(harness)], capture_output=True, text=True, timeout=60, env=packaged_wait_environment(tmp_path, progress))


def free_port() -> int:
    import socket

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def test_the_packaged_launcher_stops_a_hung_backend_and_names_the_step(tmp_path):
    sleeper = subprocess.Popen(["/bin/sleep", "60"])
    try:
        progress = tmp_path / "startup_progress.txt"
        write_record(progress, pid=sleeper.pid, updated_at=f"{time.time() - 120:.3f}", phase="Database housekeeping")

        result = run_packaged_wait(tmp_path, pid=sleeper.pid, port=free_port(), progress=progress)
        sleeper.wait(timeout=10)

        assert result.returncode == 1, result.stdout + result.stderr
        assert "hung in 'Database housekeeping'" in result.stdout
        assert "the database is locked" in result.stdout
        assert sleeper.returncode is not None
        assert not (tmp_path / "pid").exists()
    finally:
        sleeper.kill()


def test_the_packaged_launcher_reports_a_process_that_died(tmp_path):
    finished = subprocess.Popen(["/usr/bin/true"])
    finished.wait()

    result = run_packaged_wait(tmp_path, pid=finished.pid, port=free_port(), progress=tmp_path / "missing.txt")

    assert result.returncode == 1, result.stdout + result.stderr
    assert f"the backend process (PID: {finished.pid}) exited" in result.stdout


def test_the_packaged_launcher_keeps_waiting_while_the_backend_reports_progress(tmp_path):
    sleeper = subprocess.Popen(["/bin/sleep", "60"])
    launcher = None
    try:
        progress = tmp_path / "startup_progress.txt"
        # The step began 400s ago, far past the old 45s budget, but its heartbeat is fresh.
        write_record(progress, pid=sleeper.pid, started_at=f"{time.time() - 500:.3f}", phase_started_at=f"{time.time() - 400:.3f}")
        harness = write_packaged_harness(tmp_path, pid=sleeper.pid, port=free_port())
        launcher = subprocess.Popen(["/bin/bash", str(harness)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=packaged_wait_environment(tmp_path, progress))

        for _ in range(6):
            time.sleep(1)
            write_record(progress, pid=sleeper.pid, started_at=f"{time.time() - 500:.3f}", phase_started_at=f"{time.time() - 400:.3f}")

        assert launcher.poll() is None, "the launcher gave up while the backend was still reporting progress"
        assert sleeper.poll() is None
    finally:
        if launcher is not None:
            launcher.kill()
            launcher.communicate()
        sleeper.kill()


def test_the_packaged_launcher_exits_zero_and_records_the_port_when_health_answers(tmp_path):
    served = tmp_path / "served"
    served.mkdir()
    (served / "health").write_text("ok", encoding="utf-8")
    port = free_port()
    server = subprocess.Popen(["/usr/bin/python3", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", str(served)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(50):
            if subprocess.run(["/usr/bin/curl", "-s", "--max-time", "1", "--fail", f"http://127.0.0.1:{port}/health"], capture_output=True).returncode == 0:
                break
            time.sleep(0.2)

        result = run_packaged_wait(tmp_path, pid=server.pid, port=port, progress=tmp_path / "missing.txt")

        assert result.returncode == 0, result.stdout + result.stderr
        assert (tmp_path / "server_port").read_text(encoding="utf-8").strip() == str(port)
        assert "Backend is healthy" in result.stdout
    finally:
        server.kill()
