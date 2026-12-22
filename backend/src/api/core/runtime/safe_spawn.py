"""Spawn helpers that prefer ``posix_spawn`` over fork/exec.

``asyncio.create_subprocess_exec`` runs ``subprocess.Popen`` synchronously on the event-loop thread.
With the default ``close_fds=True`` Popen takes the fork path, which in a large multi-threaded macOS process can stall the whole process.
Python switches to ``posix_spawn`` only when ``close_fds=False`` and no feature that needs fork is requested, so these helpers set ``close_fds=False`` for eligible calls.
Python creates its own descriptors non-inheritable (PEP 446), so descriptors owned by other threads do not leak into the child.
Async spawns that need ``cwd`` or a new session go through a small launcher that applies them inside the child, so they stay on ``posix_spawn`` too.
Calls that need ``preexec_fn``, ``pass_fds``, a user or group and similar, and every synchronous ``run`` with ``cwd``, keep the default path and are logged once at DEBUG.
"""

from __future__ import annotations

import asyncio
import os
import shutil
import subprocess
import sys
import time
from typing import Any, Dict, Sequence

from api.core.logging.api_logger import api_logger

logger = api_logger.getChild("safe_spawn")

SLOW_SPAWN_WARNING_SECONDS = 2.0

# Popen options that force the fork path when set
_FORK_ONLY_KEYS = ("cwd", "start_new_session", "preexec_fn", "pass_fds", "user", "group", "extra_groups", "process_group")

_ineligible_logged: set[str] = set()


def resolve_executable(program: str) -> str:
    """Return an absolute path for ``program`` when it can be found; posix_spawn needs a path with a directory part."""
    if os.path.dirname(program):
        return program
    return shutil.which(program) or program


def posix_spawn_eligible(kwargs: Dict[str, Any]) -> bool:
    """True when none of the options that require fork/exec are present."""
    if kwargs.get("shell"):
        return False
    for key in _FORK_ONLY_KEYS:
        value = kwargs.get(key)
        if value is None or value is False:
            continue
        if isinstance(value, (tuple, list)) and not value:
            continue
        if key == "process_group" and value == -1:
            continue
        return False
    umask = kwargs.get("umask")
    if isinstance(umask, int) and umask >= 0:
        return False
    return True


def _prepare(program: str, kwargs: Dict[str, Any]) -> tuple[str, Dict[str, Any]]:
    prepared = dict(kwargs)
    resolved = resolve_executable(program)
    if os.name == "posix" and posix_spawn_eligible(prepared) and os.path.dirname(resolved):
        prepared.setdefault("close_fds", False)
    else:
        key = os.path.basename(program)
        if key not in _ineligible_logged:
            _ineligible_logged.add(key)
            logger.debug("Spawn of %s keeps the default fork path (ineligible for posix_spawn)", key)
    return resolved, prepared


def _log_if_slow(program: str, started: float) -> None:
    elapsed = time.monotonic() - started
    if elapsed > SLOW_SPAWN_WARNING_SECONDS:
        logger.warning("Spawning %s took %.1fs; the spawn runs on the calling thread", os.path.basename(program), elapsed)


# ``cwd`` and ``start_new_session`` are the two options callers need most that force Popen onto the fork path.
# The launcher applies them inside the child, after a ``posix_spawn``, and then replaces itself with the real program, so the process id the caller sees is the program's own.
# Arguments after ``-c``: working directory (empty for none), "1" to start a new session, the resolved program, then the program's argv.
_LAUNCHER_SOURCE = (
    "import os, signal, sys\n"
    "for _name in ('SIGPIPE', 'SIGXFZ', 'SIGXFSZ'):\n"
    "    if hasattr(signal, _name):\n"
    "        signal.signal(getattr(signal, _name), signal.SIG_DFL)\n"
    "if sys.argv[2] == '1':\n"
    "    try:\n"
    "        os.setsid()\n"
    "    except OSError:\n"
    "        pass\n"
    "if sys.argv[1]:\n"
    "    try:\n"
    "        os.chdir(sys.argv[1])\n"
    "    except OSError as error:\n"
    "        sys.stderr.write('basil: cannot change directory to %s: %s\\n' % (sys.argv[1], error))\n"
    "        sys.stderr.flush()\n"
    "        os._exit(126)\n"
    "try:\n"
    "    os.execv(sys.argv[3], sys.argv[4:])\n"
    "except OSError as error:\n"
    "    sys.stderr.write('basil: cannot run %s: %s\\n' % (sys.argv[3], error))\n"
    "    sys.stderr.flush()\n"
    "    os._exit(127)\n"
)


def _launcher_applies(kwargs: Dict[str, Any]) -> bool:
    """True when the only fork-forcing options are ``cwd`` and ``start_new_session``, which the launcher can apply itself."""
    if not (kwargs.get("cwd") or kwargs.get("start_new_session")):
        return False
    remaining = {key: value for key, value in kwargs.items() if key not in ("cwd", "start_new_session")}
    return posix_spawn_eligible(remaining)


def _check_launch_target(program: str, cwd: str | None, env: Any) -> str:
    """Raise what ``Popen`` would raise for a bad directory or program, and return the program's absolute path."""
    if cwd:
        if not os.path.exists(cwd):
            raise FileNotFoundError(2, os.strerror(2), cwd)
        if not os.path.isdir(cwd):
            raise NotADirectoryError(20, os.strerror(20), cwd)
    if os.path.dirname(program):
        candidate = program if os.path.isabs(program) else os.path.join(cwd or os.getcwd(), program)
    else:
        search_path = env.get("PATH") if env else None
        candidate = shutil.which(program, path=search_path) or ""
    if not candidate or not os.path.exists(candidate):
        raise FileNotFoundError(2, os.strerror(2), program)
    if not os.access(candidate, os.X_OK):
        raise PermissionError(13, os.strerror(13), program)
    return candidate


def _route_through_launcher(program: str, args: Sequence[str], kwargs: Dict[str, Any]) -> tuple[str, tuple[str, ...], Dict[str, Any]]:
    """Rewrite a spawn that needs ``cwd`` or a new session into one that is eligible for ``posix_spawn``."""
    if os.name != "posix" or not _launcher_applies(kwargs):
        return program, tuple(args), kwargs
    prepared = dict(kwargs)
    raw_cwd = prepared.pop("cwd", None)
    cwd = os.fspath(raw_cwd) if raw_cwd else ""
    new_session = bool(prepared.pop("start_new_session", False))
    target = _check_launch_target(str(program), cwd or None, prepared.get("env"))
    launcher_args = (
        "-I",
        "-S",
        "-c",
        _LAUNCHER_SOURCE,
        cwd,
        "1" if new_session else "0",
        target,
        str(program),
        *args,
    )
    return sys.executable, launcher_args, prepared


async def create_subprocess_exec(program: str, *args: str, **kwargs: Any) -> asyncio.subprocess.Process:
    """Drop-in for ``asyncio.create_subprocess_exec`` that uses posix_spawn when eligible and reports slow spawns.

    A ``cwd`` or ``start_new_session`` request is applied by a tiny launcher inside the child, so it no longer pushes the spawn onto the fork path that can freeze the backend.
    """
    program, args, kwargs = _route_through_launcher(program, args, kwargs)
    resolved, prepared = _prepare(program, kwargs)
    started = time.monotonic()
    try:
        return await asyncio.create_subprocess_exec(resolved, *args, **prepared)
    finally:
        _log_if_slow(resolved, started)


def install_pytesseract_posix_spawn() -> None:
    """Make ``pytesseract``'s own ``subprocess.Popen`` calls eligible for ``posix_spawn``.

    ``pytesseract`` launches Tesseract with ``subprocess.Popen`` directly, so ``run`` and ``create_subprocess_exec`` never see it, and with the default ``close_fds=True`` every OCR call took the fork path.
    Backend logs from 2026-10-30 and 2026-11-04 end within 30 ms of an OCR start with a worker thread inside ``_fork_exec`` and every other Python thread silent, so the backend never recovered until it was restarted.
    ``pytesseract`` builds the Popen keyword arguments in one module-level function, so wrapping it covers every ``pytesseract`` call (``image_to_string`` and the version and language probes) without patching ``subprocess`` itself.
    The wrapper only adds ``close_fds=False`` when ``posix_spawn_eligible`` says no fork-only option is present, and it never overrides a value ``pytesseract`` already set.
    Calling it again is a no-op.
    ``posix_spawn`` is used only when the Tesseract command has a directory part, which both OCR services guarantee by assigning an absolute ``tesseract_cmd``; a bare ``tesseract`` keeps the fork path.
    """
    import pytesseract.pytesseract as pytesseract_module

    original = pytesseract_module.subprocess_args
    if getattr(original, "_basil_posix_spawn", False):
        return

    def subprocess_args(*args: Any, **kwargs: Any) -> Dict[str, Any]:
        options = original(*args, **kwargs)
        if posix_spawn_eligible(options):
            options.setdefault("close_fds", False)
        return options

    subprocess_args._basil_posix_spawn = True  # type: ignore[attr-defined]
    subprocess_args.__wrapped__ = original  # type: ignore[attr-defined]
    pytesseract_module.subprocess_args = subprocess_args


def run(args: Sequence[str], **kwargs: Any) -> subprocess.CompletedProcess:
    """Drop-in for ``subprocess.run`` with a list of arguments, using posix_spawn when eligible.

    The spawn is not timed separately because ``subprocess.run`` also waits for the process to finish.
    """
    command = list(args)
    resolved, prepared = _prepare(str(command[0]), kwargs)
    command[0] = resolved
    return subprocess.run(command, **prepared)
