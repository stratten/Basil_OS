"""What lets a background job outlive a Basil quit, and lets the next launch take it back.

A job the person chose to keep at quit keeps running in its own session. Files beside its log make that safe. The wrapper script every job runs through writes ``<job>.exit`` with the command's exit code when it ends, and ``<job>.exit.limit`` when its watchdog cut the job at the kept-job limit. The manager writes ``<job>.job.json`` (the manifest) at quit so the next launch knows which processes to adopt. A process is adopted only when its pid is alive and its start time matches the manifest, so a pid the system reused for something else is never signaled.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
from pathlib import Path
from typing import Any, Dict, Mapping, Optional, Sequence

logger = logging.getLogger(__name__)

KEPT_JOB_MAX_RUNTIME_SECONDS = 72 * 60 * 60
QUIT_DECISION_TTL_SECONDS = 120.0
WATCHDOG_POLL_SECONDS = 5
MANIFEST_SUFFIX = ".job.json"
EXIT_SUFFIX = ".exit"
LIMIT_SUFFIX = ".limit"
MANIFEST_VERSION = 1
START_TIME_TOLERANCE_SECONDS = 2.0

# $0 is a fixed name; $1 the exit file, $2 the limit in seconds, $3 the watchdog poll in seconds, then the command. The watchdog ignores TERM so a stop of the job still lets it finish its own cleanup, and exits within one poll of the job ending.
_WRAPPER_SCRIPT = r"""exit_file=$1
limit=$2
poll=$3
shift 3
parent=$$
deadline=$(( $(date +%s) + limit ))
(
  trap '' TERM HUP
  while kill -0 "$parent" 2>/dev/null; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      : > "$exit_file.limit"
      kill -TERM -- "-$parent" 2>/dev/null
      sleep 3
      kill -KILL -- "-$parent" 2>/dev/null
      exit 0
    fi
    sleep "$poll"
  done
) &
watchdog=$!
"$@"
status=$?
kill "$watchdog" 2>/dev/null
echo "$status" > "$exit_file.tmp" && mv "$exit_file.tmp" "$exit_file"
exit "$status"
"""


def wrap_argv(argv: Sequence[str], exit_path: Path, limit_seconds: float, *, poll_seconds: float = WATCHDOG_POLL_SECONDS) -> list[str]:
    """The cross-platform command line that runs ``argv`` under the pure-Python exit-file watchdog."""
    from .job_watchdog_runner import build_watchdog_argv

    return build_watchdog_argv(
        argv,
        exit_path=exit_path,
        limit_seconds=limit_seconds,
        poll_seconds=poll_seconds,
    )


def exit_path_for(log_path: Path | str) -> Path:
    path = Path(log_path)
    return path.with_name(path.stem + EXIT_SUFFIX)


def manifest_path_for(log_path: Path | str) -> Path:
    path = Path(log_path)
    return path.with_name(path.stem + MANIFEST_SUFFIX)


def read_exit_code(exit_path: Path) -> Optional[int]:
    try:
        return int(exit_path.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        return None


def process_start_time(pid: int) -> Optional[float]:
    """When the process with this pid started, as epoch seconds, or None when it cannot be determined."""
    try:
        import psutil

        return float(psutil.Process(pid).create_time())
    except Exception:
        return None


def _pid_exists(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def is_same_process(pid: int, expected_start_time: Optional[float]) -> bool:
    """True when ``pid`` is a live process and, when a start time was recorded, the one that was recorded. A zombie counts as ended."""
    try:
        import psutil

        process = psutil.Process(pid)
        if process.status() == psutil.STATUS_ZOMBIE:
            return False
        actual = float(process.create_time())
    except ImportError:
        return _pid_exists(pid)
    except Exception:
        return False
    if expected_start_time is None:
        return True
    return abs(actual - expected_start_time) <= START_TIME_TOLERANCE_SECONDS


class AdoptedProcess:
    """Stands in for ``asyncio.subprocess.Process`` for a job this backend did not spawn, so the supervisor and the stop paths use it unchanged: it has ``pid``, ``returncode``, and an awaitable ``wait``.

    ``ended_reason`` is ``timed_out`` when the watchdog cut the job at the kept-job limit and ``lost`` when the job ended with no exit file (it was killed from outside, or the machine restarted); ``unobserved_exit`` is True in the second case, and ``returncode`` is then -1 so the stop paths treat the process as ended.
    """

    def __init__(self, *, pid: int, exit_path: Path | str, expected_start_time: Optional[float], poll_seconds: float) -> None:
        self.pid = pid
        self.returncode: Optional[int] = None
        self.ended_reason: Optional[str] = None
        self.unobserved_exit = False
        self._exit_path = Path(exit_path)
        self._expected_start_time = expected_start_time
        self._poll_seconds = poll_seconds

    async def wait(self) -> int:
        while is_same_process(self.pid, self._expected_start_time):
            await asyncio.sleep(self._poll_seconds)
        code = read_exit_code(self._exit_path)
        if Path(f"{self._exit_path}{LIMIT_SUFFIX}").exists():
            self.ended_reason = "timed_out"
        elif code is None:
            self.ended_reason = "lost"
        self.unobserved_exit = code is None
        self.returncode = code if code is not None else -1
        return self.returncode


def write_manifest(*, job: Any, exit_path: str, process_started_at: Optional[float]) -> Path:
    """Record everything the next launch needs to take ``job`` back. Atomic: the file is complete or absent."""
    path = manifest_path_for(job.log_path)
    payload: Dict[str, Any] = {
        "version": MANIFEST_VERSION,
        "job_id": job.job_id,
        "root_task_id": job.root_task_id,
        "agent_task_id": job.agent_task_id,
        "label": job.label,
        "command_echo": job.command_echo,
        "cwd": job.cwd,
        "log_path": job.log_path,
        "pid": job.pid,
        "process_started_at": process_started_at,
        "started_at": job.started_at,
        "exit_path": exit_path,
        "read_offset": job.read_offset,
        "line_count": job.line_count,
        "latest_line": job.latest_line,
    }
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(payload), encoding="utf-8")
    with contextlib.suppress(OSError):
        os.chmod(temporary, 0o600)
    os.replace(temporary, path)
    return path


_REQUIRED_STRINGS = ("job_id", "root_task_id", "agent_task_id", "label", "command_echo", "cwd", "log_path", "exit_path", "latest_line")


def read_manifest(path: Path) -> Optional[Mapping[str, Any]]:
    """The manifest at ``path`` when it is well formed, otherwise None."""
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(record, dict) or record.get("version") != MANIFEST_VERSION:
        return None
    if any(not isinstance(record.get(key), str) for key in _REQUIRED_STRINGS):
        return None
    pid = record.get("pid")
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        return None
    for key in ("started_at",):
        if not isinstance(record.get(key), (int, float)) or isinstance(record.get(key), bool):
            return None
    for key in ("read_offset", "line_count"):
        if not isinstance(record.get(key), int) or isinstance(record.get(key), bool) or record[key] < 0:
            return None
    started = record.get("process_started_at")
    if started is not None and (not isinstance(started, (int, float)) or isinstance(started, bool)):
        return None
    return record
