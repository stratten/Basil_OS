"""Tell whatever launched the backend what it is doing while it starts.

The backend cannot answer ``/health`` until every startup step has finished, so a launcher that only polls ``/health`` cannot tell a backend that is busy migrating a large database from one that is hung.
This module writes a small ``key=value`` file that a launcher (``dev.sh``, ``build/scripts/start_backend.sh``, the Mac app) reads instead.

The file holds:

* ``pid`` and ``started_at`` identify the process that wrote it, so a launcher ignores the file a previous run left behind.
* ``state`` is ``starting``, ``ready`` or ``failed``.
* ``phase`` and ``phase_started_at`` name the step in progress and when it began.
* ``updated_at`` is a heartbeat a background thread refreshes every second, so a live process is distinguishable from a hung or dead one even inside a single long step.
* ``detail`` explains a failure.

The module uses only the standard library so it can be started before the heavy imports and the database migrations run.
Every public function is a no-op until :func:`start` has been called, so code can mark phases without caring whether the process is the real backend.
"""

from __future__ import annotations

import atexit
import os
import sys
import threading
import time
from pathlib import Path
from typing import Callable, Optional

PROGRESS_FILE_ENV = "BASIL_STARTUP_PROGRESS_FILE"
PROGRESS_FILE_NAME = "startup_progress.txt"
HEARTBEAT_SECONDS = 1.0
MAX_VALUE_CHARS = 300

STATE_STARTING = "starting"
STATE_READY = "ready"
STATE_FAILED = "failed"


def default_progress_path(environment: Optional[dict] = None) -> Optional[Path]:
    """Where the progress file lives, or ``None`` when this process must not write one.

    A validation runtime has its own isolated home and must never overwrite the file the owner's real backend and launchers are watching, so it writes only when ``BASIL_STARTUP_PROGRESS_FILE`` names a file.
    """
    env = os.environ if environment is None else environment
    explicit = env.get(PROGRESS_FILE_ENV)
    if explicit:
        return Path(explicit)
    if env.get("BASIL_RUNTIME_PROFILE") == "validation":
        return None
    return Path.home() / ".basil" / "runtime" / PROGRESS_FILE_NAME


def _clean(value: str) -> str:
    """Keep a value on one line and bounded, because launchers read the file with line-oriented tools."""
    single_line = " ".join(str(value).split())
    if len(single_line) > MAX_VALUE_CHARS:
        return single_line[: MAX_VALUE_CHARS - 1] + "…"
    return single_line


class StartupProgress:
    """Publishes the current startup phase and a heartbeat to a progress file."""

    def __init__(
        self,
        path: Path,
        *,
        pid: Optional[int] = None,
        clock: Callable[[], float] = time.time,
        heartbeat_seconds: float = HEARTBEAT_SECONDS,
    ) -> None:
        self.path = Path(path)
        self._pid = os.getpid() if pid is None else pid
        self._clock = clock
        self._heartbeat_seconds = heartbeat_seconds
        self._lock = threading.Lock()
        self._state = STATE_STARTING
        self._phase = ""
        self._detail = ""
        self._started_at = clock()
        self._phase_started_at = self._started_at
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    @property
    def state(self) -> str:
        return self._state

    @property
    def phase(self) -> str:
        return self._phase

    def start(self, phase: str) -> None:
        """Write the first record and start the heartbeat thread."""
        with self._lock:
            self._phase = _clean(phase)
            self._write_locked()
        self._thread = threading.Thread(
            target=self._heartbeat_loop,
            name="startup-progress-heartbeat",
            daemon=True,
        )
        self._thread.start()

    def begin_phase(self, phase: str) -> None:
        """Record that a new step has begun. A repeated name keeps its original start time."""
        cleaned = _clean(phase)
        with self._lock:
            if self._state != STATE_STARTING or cleaned == self._phase:
                return
            self._phase = cleaned
            self._phase_started_at = self._clock()
            self._write_locked()

    def mark_ready(self) -> None:
        """Record that startup finished and stop the heartbeat."""
        with self._lock:
            if self._state != STATE_STARTING:
                return
            self._state = STATE_READY
            self._phase = "Ready"
            self._phase_started_at = self._clock()
            self._write_locked()
        self._stop.set()

    def mark_failed(self, detail: str) -> None:
        """Record that startup failed, with the phase it was in, and stop the heartbeat."""
        with self._lock:
            if self._state != STATE_STARTING:
                return
            self._state = STATE_FAILED
            self._detail = _clean(detail)
            self._write_locked()
        self._stop.set()

    def stop(self) -> None:
        self._stop.set()
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=2.0)

    def render(self) -> str:
        """The file contents for the current state. Callers hold the lock."""
        now = self._clock()
        lines = [
            "schema=1",
            f"pid={self._pid}",
            f"state={self._state}",
            f"phase={self._phase}",
            f"detail={self._detail}",
            f"started_at={self._started_at:.3f}",
            f"phase_started_at={self._phase_started_at:.3f}",
            f"updated_at={now:.3f}",
        ]
        return "\n".join(lines) + "\n"

    def _write_locked(self) -> None:
        """Replace the file atomically so a reader never sees a half-written record. A write failure is swallowed, because reporting progress must never stop the backend from starting."""
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            temporary = self.path.with_name(f"{self.path.name}.{self._pid}.tmp")
            temporary.write_text(self.render(), encoding="utf-8")
            os.replace(temporary, self.path)
        except OSError:
            pass

    def _heartbeat_loop(self) -> None:
        while not self._stop.wait(self._heartbeat_seconds):
            with self._lock:
                if self._state != STATE_STARTING:
                    return
                self._write_locked()


_progress: Optional[StartupProgress] = None
_exit_hook_registered = False


def start(phase: str = "Loading backend modules", *, path: Optional[Path] = None) -> Optional[StartupProgress]:
    """Begin reporting. Returns ``None`` when this process must not report (under pytest, or in a validation runtime)."""
    global _progress, _exit_hook_registered
    if _progress is not None:
        return _progress
    if "pytest" in sys.modules and path is None:
        return None
    target = path if path is not None else default_progress_path()
    if target is None:
        return None
    progress = StartupProgress(target)
    progress.start(phase)
    _progress = progress
    if not _exit_hook_registered:
        atexit.register(_fail_if_still_starting)
        _exit_hook_registered = True
    return progress


def begin_phase(phase: str) -> None:
    progress = _progress
    if progress is not None:
        progress.begin_phase(phase)


def ready() -> None:
    progress = _progress
    if progress is not None:
        progress.mark_ready()


def failed(detail: str) -> None:
    progress = _progress
    if progress is not None:
        progress.mark_failed(detail)


def reset_for_tests() -> None:
    """Stop and forget the process-wide reporter."""
    global _progress
    progress, _progress = _progress, None
    if progress is not None:
        progress.stop()


def _fail_if_still_starting() -> None:
    """A process that exits while still starting (an import error, ``sys.exit``) leaves a record that names the phase it died in."""
    progress = _progress
    if progress is not None and progress.state == STATE_STARTING:
        progress.mark_failed(f"The backend process exited during startup phase: {progress.phase}")
