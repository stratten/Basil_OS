"""Every launch of the packaged backend writes its own log file, and `logs/backend.log` stays as a link to the newest one.

The problem report and the startup-failure dialog read `logs/backend.log` by name, so that name has to keep working. The test runs the real log-setup block of `build/scripts/start_backend.sh` by itself, because the whole script stops whatever listens on ports 8000 to 8005.
"""

from __future__ import annotations

import subprocess
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = REPO_ROOT / "build" / "scripts" / "start_backend.sh"
BLOCK_START = 'APP_SUPPORT_DIR="$WRITABLE_APP_SUPPORT_DIR"\n'
BLOCK_END = "# Function for logging"


def log_setup_block() -> str:
    text = SCRIPT.read_text(encoding="utf-8")
    start = text.index(BLOCK_START)
    end = text.index(BLOCK_END, start)
    return text[start:end]


def launch(support: Path) -> subprocess.CompletedProcess:
    script = f'set -e\nWRITABLE_APP_SUPPORT_DIR="{support}"\n{log_setup_block()}\nprintf "%s" "$BACKEND_LOG_FILE"\n'
    result = subprocess.run(["/bin/bash", "-c", script], capture_output=True, text=True, timeout=30, env={"PATH": "/usr/bin:/bin"})
    assert result.returncode == 0, result.stderr
    return result


def test_each_launch_gets_its_own_file_and_the_link_follows_the_newest(tmp_path):
    first = Path(launch(tmp_path).stdout)
    time.sleep(1.1)
    second = Path(launch(tmp_path).stdout)

    assert first != second
    assert first.parent == tmp_path / "logs" / "backend"
    assert first.name.startswith("backend_") and first.name.endswith(".log")
    link = tmp_path / "logs" / "backend.log"
    assert link.is_symlink()
    assert link.resolve() == second.resolve()
    assert first.exists() and second.exists()


def test_the_log_is_readable_through_the_fixed_name(tmp_path):
    log = Path(launch(tmp_path).stdout)
    log.write_text("2026-12-10 11:00:00 - [BACKEND] Backend failed to start: the database is locked\n", encoding="utf-8")

    link = tmp_path / "logs" / "backend.log"
    assert link.is_file(), "The problem report checks is_file() on this name"
    assert "the database is locked" in link.read_text(encoding="utf-8")


def test_an_old_single_log_is_kept_beside_the_per_run_files(tmp_path):
    (tmp_path / "logs").mkdir()
    old = tmp_path / "logs" / "backend.log"
    old.write_text("every earlier launch appended here\n", encoding="utf-8")

    log = Path(launch(tmp_path).stdout)

    kept = list((tmp_path / "logs" / "backend").glob("backend_before_per_run_logs_*.log"))
    assert len(kept) == 1
    assert kept[0].read_text(encoding="utf-8") == "every earlier launch appended here\n"
    assert (tmp_path / "logs" / "backend.log").resolve() == log.resolve()


def test_an_empty_old_log_is_replaced_without_leaving_a_stray_file(tmp_path):
    (tmp_path / "logs").mkdir()
    (tmp_path / "logs" / "backend.log").write_text("", encoding="utf-8")

    log = Path(launch(tmp_path).stdout)

    assert list((tmp_path / "logs" / "backend").glob("backend_before_per_run_logs_*.log")) == []
    assert (tmp_path / "logs" / "backend.log").resolve() == log.resolve()
