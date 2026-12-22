"""Cross-platform watchdog entrypoint for quit-surviving background jobs.

On macOS and Linux the command's output goes to a pseudo-terminal, and the watchdog copies it into its own stdout (the job's log file). A program writing to a terminal flushes each line as it prints it, where one writing straight to a file holds its output back in a buffer of several kilobytes, so a job's log shows lines as they happen and keeps standard output and standard error in the order they were written. Set ``BASIL_JOB_TERMINAL=0`` in the job's environment to give the command the log file directly instead.

Invoked as a standalone script, not with ``-m``, so the child imports only the standard library and ``process_control.py`` loaded by path. A ``-m api...`` start would import every parent package, which starts the backend logger, creates a debug log file, and costs seconds for every job, and it would also need the job's sanitized environment to carry a PYTHONPATH:
    python <this file> <exit_file> <limit_seconds> <poll_seconds> -- <command> [args...]
"""

from __future__ import annotations

import importlib.util
import os
from pathlib import Path
import signal
import select
import subprocess
import sys
import threading
import time
from typing import Optional, Sequence, Tuple


def _load_process_control():
    """Load ``api/core/runtime/process_control.py`` (standard library only) without importing the ``api`` package."""
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "core" / "runtime" / "process_control.py"
        if parent.name == "api" and candidate.is_file():
            spec = importlib.util.spec_from_file_location("basil_job_watchdog_process_control", candidate)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module
    raise ImportError("process_control.py was not found above the watchdog runner")


_process_control = _load_process_control()
detached_subprocess_kwargs = _process_control.detached_subprocess_kwargs
kill_process_group = _process_control.kill_process_group
terminate_process_group = _process_control.terminate_process_group


def build_watchdog_argv(
    argv: Sequence[str],
    *,
    exit_path: Path,
    limit_seconds: float,
    poll_seconds: float = 5.0,
) -> list[str]:
    """Return the cross-platform command line invoking job_watchdog_runner."""
    return [
        sys.executable,
        str(Path(__file__).resolve()),
        str(exit_path),
        str(max(1, int(limit_seconds))),
        str(max(0.05, float(poll_seconds))),
        "--",
        *[str(part) for part in argv],
    ]


TERMINAL_ROWS = 40
TERMINAL_COLUMNS = 120
READ_CHUNK_BYTES = 65536
# After the command ends, how long to keep copying what is left in the terminal. A program the command started and left running can keep the terminal open indefinitely, so the copy is never waited on to the end.
DRAIN_SECONDS = 2.0


def _terminal_wanted() -> bool:
    return os.name == "posix" and os.environ.get("BASIL_JOB_TERMINAL", "1") != "0"


def _open_terminal() -> Optional[Tuple[int, int]]:
    """A pseudo-terminal as ``(master_fd, slave_fd)``, set up for a log: no echo, no newline-to-carriage-return translation, and a window the size of a normal terminal. None when this system cannot make one."""
    try:
        import fcntl
        import pty
        import struct
        import termios

        master_fd, slave_fd = pty.openpty()
    except (ImportError, OSError):
        return None
    try:
        attributes = termios.tcgetattr(slave_fd)
        attributes[1] &= ~termios.ONLCR
        attributes[3] &= ~(termios.ECHO | termios.ECHONL)
        termios.tcsetattr(slave_fd, termios.TCSANOW, attributes)
        try:
            fcntl.ioctl(slave_fd, termios.TIOCSWINSZ, struct.pack("HHHH", TERMINAL_ROWS, TERMINAL_COLUMNS, 0, 0))
        except OSError:
            pass
    except (OSError, termios.error):
        os.close(master_fd)
        os.close(slave_fd)
        return None
    return master_fd, slave_fd


class _TerminalCopy:
    """Copies what the command prints in a pseudo-terminal into this process's stdout, on a thread.

    The thread waits for output with a short timeout rather than a blocking read, because closing a terminal's master end while another thread is blocked reading it can itself block on macOS.
    """

    IDLE_SECONDS = 0.1

    def __init__(self, master_fd: int) -> None:
        self._master_fd = master_fd
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="job-terminal-copy", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        """Move output across until the terminal closes, or until a stop was asked for and nothing more is waiting. A closed terminal is an I/O error on Linux and end of file on macOS."""
        while True:
            try:
                ready, _write, _error = select.select([self._master_fd], [], [], self.IDLE_SECONDS)
                if not ready:
                    if self._stop.is_set():
                        return
                    continue
                chunk = os.read(self._master_fd, READ_CHUNK_BYTES)
            except (OSError, ValueError):
                return
            if not chunk:
                return
            view = memoryview(chunk)
            while view:
                try:
                    written = os.write(1, view)
                except OSError:
                    return
                view = view[written:]

    def finish(self) -> None:
        """Copy what the command left in the terminal, for a short while at most, then close it."""
        self._stop.set()
        self._thread.join(DRAIN_SECONDS)
        try:
            os.close(self._master_fd)
        except OSError:
            pass


def _start_command(cmd: Sequence[str]) -> Tuple[subprocess.Popen, Optional[_TerminalCopy]]:
    """Start the command. With a terminal it returns the copier; without one the command writes to this process's stdout directly."""
    terminal = _open_terminal() if _terminal_wanted() else None
    if terminal is None:
        return subprocess.Popen(cmd, **detached_subprocess_kwargs()), None
    master_fd, slave_fd = terminal
    try:
        child = subprocess.Popen(cmd, stdout=slave_fd, stderr=slave_fd, **detached_subprocess_kwargs())
    except BaseException:
        os.close(master_fd)
        raise
    finally:
        os.close(slave_fd)
    return child, _TerminalCopy(master_fd)


def _finish_terminal(copy: Optional[_TerminalCopy]) -> None:
    if copy is not None:
        copy.finish()


def _write_exit_atomic(exit_path: Path, exit_code: int) -> None:
    tmp_path = exit_path.with_name(exit_path.name + ".tmp")
    tmp_path.write_text(f"{exit_code}\n", encoding="utf-8")
    os.replace(tmp_path, exit_path)


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    if "--" not in args:
        sys.stderr.write("Usage: job_watchdog_runner <exit_file> <limit_s> <poll_s> -- <cmd...>\n")
        return 2
    sep = args.index("--")
    header, cmd = args[:sep], args[sep + 1:]
    if len(header) != 3 or not cmd:
        return 2

    exit_path = Path(header[0])
    limit_seconds = max(1, int(header[1]))
    poll_seconds = max(0.05, float(header[2]))
    deadline = time.monotonic() + limit_seconds

    child, terminal_copy = _start_command(cmd)

    def _forward_term(_signum: int, _frame: object) -> None:
        terminate_process_group(child.pid)

    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _forward_term)

    while True:
        code = child.poll()
        if code is not None:
            _finish_terminal(terminal_copy)
            _write_exit_atomic(exit_path, code)
            return code
        if time.monotonic() >= deadline:
            exit_path.with_name(exit_path.name + ".limit").write_text("", encoding="utf-8")
            terminate_process_group(child.pid)
            grace_end = time.monotonic() + 3.0
            while child.poll() is None and time.monotonic() < grace_end:
                time.sleep(0.05)
            if child.poll() is None:
                kill_process_group(child.pid)
            code = child.wait()
            _finish_terminal(terminal_copy)
            _write_exit_atomic(exit_path, code)
            return code
        # Waiting on the command itself, not sleeping, so its exit is noticed the moment it happens; the timeout is only how often the time limit is checked.
        try:
            child.wait(timeout=min(poll_seconds, max(0.02, deadline - time.monotonic())))
        except subprocess.TimeoutExpired:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
