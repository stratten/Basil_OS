"""Cross-platform process-tree signaling, liveness checks, and detachment flags."""

from __future__ import annotations

import contextlib
import os
import signal
import subprocess
from typing import Any, Dict


def detached_subprocess_kwargs() -> Dict[str, Any]:
    """Return ``Popen`` / ``create_subprocess_exec`` kwargs for an isolated process group."""
    if os.name == "nt":
        flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
        return {"creationflags": flags}
    return {"start_new_session": True}


def quit_surviving_subprocess_kwargs() -> Dict[str, Any]:
    """Return kwargs for a background job that must survive parent exit."""
    if os.name == "nt":
        flags = (
            getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
            | getattr(subprocess, "DETACHED_PROCESS", 0x00000008)
            | getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        )
        return {"creationflags": flags, "close_fds": True}
    return {"start_new_session": True}


def is_process_group_alive(pid: int) -> bool:
    """Return True if any process in the target group/tree is still alive."""
    if pid <= 0:
        return False
    if os.name != "nt":
        try:
            os.killpg(pid, 0)
            return True
        except ProcessLookupError:
            pass
        except PermissionError:
            return True
        try:
            os.kill(pid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
    try:
        import psutil

        proc = psutil.Process(pid)
        return proc.is_running() and proc.status() != psutil.STATUS_ZOMBIE
    except Exception:
        return False


def terminate_process_group(pid: int) -> None:
    """Politely stop a process and its entire child tree across POSIX and Windows."""
    if pid <= 0:
        return
    if os.name != "nt":
        try:
            os.killpg(pid, signal.SIGTERM)
            return
        except PermissionError:
            return
        except ProcessLookupError:
            pass
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.kill(pid, signal.SIGTERM)
        return
    _signal_windows_tree(pid, force=False)


def kill_process_group(pid: int) -> None:
    """Forcefully terminate a process and its entire child tree across POSIX and Windows."""
    if pid <= 0:
        return
    if os.name != "nt":
        sig = getattr(signal, "SIGKILL", signal.SIGTERM)
        try:
            os.killpg(pid, sig)
            return
        except PermissionError:
            return
        except ProcessLookupError:
            pass
        with contextlib.suppress(ProcessLookupError, PermissionError):
            os.kill(pid, sig)
        return
    _signal_windows_tree(pid, force=True)


def _signal_windows_tree(pid: int, *, force: bool) -> None:
    try:
        import psutil

        root = psutil.Process(pid)
        targets = [*root.children(recursive=True), root]
        for proc in targets:
            with contextlib.suppress(psutil.NoSuchProcess, psutil.AccessDenied):
                if force:
                    proc.kill()
                else:
                    proc.terminate()
    except Exception:
        with contextlib.suppress(OSError):
            os.kill(pid, signal.SIGTERM)
