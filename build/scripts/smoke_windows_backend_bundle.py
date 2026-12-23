"""Starts a Windows backend bundle several times the way the desktop host does, sends the requests the app's windows send in their first seconds, and fails if any start crashes or never becomes ready.

A single healthy start is not enough evidence on Windows: the bundled interpreter has been seen to fault in a thread it started, in a small share of launches, so this runs a number of cycles and keeps the process output (which includes the Python fault handler's dump) when one fails.

Usage: python smoke_windows_backend_bundle.py --bundle <backend folder> [--cycles 6] [--port 18766] [--startup-timeout 300] [--affinity-mask 1] [--procdump procdump.exe --dump-dir dumps] [--env NAME=VALUE]
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

FIRST_REQUEST_PATHS = [
    "/health",
    "/settings/activity-capture",
    "/activity-capture/status",
    "/meeting-detection/status",
    "/settings/hotkeys",
    "/settings/behavior",
    "/settings/appearance",
    "/settings/meeting-detection",
    "/voice-mode/status",
    "/settings/general",
    "/settings/voice-listener/settings",
    "/ambient-suggestions/status",
    "/models/download/active",
]


def is_listening(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.2):
            return True
    except OSError:
        return False


def fetch(port: int, path: str, token: str | None) -> str:
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers={"X-Basil-Token": token} if token else {})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return f"{path}={response.status}"
    except Exception as error:  # noqa: BLE001 - any failure is reported, and only a dead process fails the run.
        return f"{path}={type(error).__name__}"


def launch_environment(bundle: Path, root: Path, extra: dict[str, str] | None = None) -> dict[str, str]:
    site_packages = bundle / "python" / "Lib" / "site-packages"
    system_root = os.environ["SystemRoot"]
    environment = dict(os.environ)
    environment.update(
        APP_SUPPORT_DIR=str(root / "support"),
        USERPROFILE=str(root / "home"),
        HOME=str(root / "home"),
        PYTHONPATH=os.pathsep.join([str(bundle / "src"), str(site_packages)]),
        PYTHONNOUSERSITE="1",
        PYTHONUTF8="1",
        PYTHONIOENCODING="utf-8",
        PYTHONFAULTHANDLER="1",
        PYTHONOPTIMIZE="",
        OMP_NUM_THREADS="1",
        MKL_NUM_THREADS="1",
        OPENBLAS_NUM_THREADS="1",
        CUDA_VISIBLE_DEVICES="",
        BASIL_BUNDLED="true",
        BASIL_ROTATE_BACKEND_CREDENTIALS="1",
        PATH=os.pathsep.join([str(bundle / "python"), str(bundle / "bin"), str(bundle / "dependencies" / "libs"), str(site_packages / "torch" / "lib"), system_root + r"\System32", system_root]),
    )
    environment.update(extra or {})
    return environment


def read_webview_token(root: Path) -> str | None:
    credentials = root / "home" / ".basil" / "runtime" / "backend_credentials.json"
    for _ in range(100):
        if credentials.exists():
            try:
                return json.loads(credentials.read_text(encoding="utf-8"))["webview_token"]
            except (OSError, ValueError, KeyError):
                pass
        time.sleep(0.05)
    return None


def pin_to_cores(process: subprocess.Popen, mask: int) -> None:
    """Limits the process to the CPU cores in `mask` (bit 0 is core 0), which makes a thread-timing fault easier to hit."""
    import ctypes

    if not ctypes.windll.kernel32.SetProcessAffinityMask(int(process._handle), mask):  # noqa: SLF001 - the handle is the only way to reach the process by object.
        print(f"Could not set the CPU affinity mask {mask}: error {ctypes.GetLastError()}", file=sys.stderr)


def stop(process: subprocess.Popen) -> None:
    """Ends the process and everything it started, because a ProcDump wrapper leaves its child running when only the wrapper is killed."""
    subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True, check=False)
    process.wait()


def run_cycle(number: int, bundle: Path, port: int, startup_timeout: float, affinity_mask: int = 0, procdump: Path | None = None, dump_dir: Path | None = None, extra_environment: dict[str, str] | None = None) -> bool:
    root = Path(tempfile.mkdtemp(prefix="basil-smoke-"))
    (root / "home").mkdir()
    (root / "support").mkdir()
    output_path = root / "output.txt"
    started = time.time()
    with output_path.open("wb") as output:
        backend_command = [str(bundle / "python" / "python.exe"), "-m", "api.main", "--host", "127.0.0.1", "--port", str(port), "--port-file", str(root / "port.txt"), "--log-level", "info"]
        if procdump and dump_dir:
            # ProcDump starts the backend as its child and writes a minidump of it when it dies of an unhandled exception.
            backend_command = [str(procdump), "-accepteula", "-mm", "-e", "-x", str(dump_dir), *backend_command]
        process = subprocess.Popen(backend_command, cwd=str(bundle), env=launch_environment(bundle, root, extra_environment), stdout=output, stderr=subprocess.STDOUT)
        if affinity_mask:
            pin_to_cores(process, affinity_mask)
        failure = ""
        while not is_listening(port):
            if process.poll() is not None:
                failure = f"exited before listening with code {process.returncode}"
                break
            if time.time() - started > startup_timeout:
                failure = f"did not listen within {startup_timeout:.0f} seconds"
                break
            time.sleep(0.05)
        if not failure:
            listened = time.time() - started
            token = read_webview_token(root)
            with ThreadPoolExecutor(max_workers=14) as pool:
                results = list(pool.map(lambda path: fetch(port, path, token), FIRST_REQUEST_PATHS * 3))
            time.sleep(6)
            if process.poll() is not None:
                failure = f"died after startup with code {process.returncode}"
            else:
                print(f"cycle {number}: listened after {listened:.1f}s and stayed up ({len(set(results))} distinct results)")
        stop(process)
    if failure:
        print(f"cycle {number}: FAILED, {failure}")
        captured = output_path.read_text(encoding="utf-8", errors="replace")
        fault_start = captured.find("Windows fatal exception")
        # The fault handler's dump names the faulting thread first, and the nested frames after it can fill the tail, so print from the dump's first line when there is one.
        print(captured[fault_start:fault_start + 20000] if fault_start >= 0 else captured[-6000:])
    shutil.rmtree(root, ignore_errors=True)
    return not failure


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True, type=Path)
    parser.add_argument("--cycles", type=int, default=6)
    parser.add_argument("--port", type=int, default=18766)
    parser.add_argument("--startup-timeout", type=float, default=300)
    parser.add_argument("--procdump", type=Path, help="Path to Sysinternals procdump.exe, which runs the backend and writes a minidump into --dump-dir if it crashes.")
    parser.add_argument("--dump-dir", type=Path)
    parser.add_argument("--env", action="append", default=[], metavar="NAME=VALUE", help="An extra environment variable for the backend, for example PYTHONMALLOC=debug. May be repeated.")
    parser.add_argument("--affinity-mask", type=int, default=0, help="Run the backend on only the CPU cores in this bit mask (1 is core 0 alone); 0 leaves it unrestricted.")
    arguments = parser.parse_args()
    # The backend's banner contains characters the Windows console's default encoding cannot print, and a crash report must not die on one.
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if arguments.dump_dir:
        arguments.dump_dir.mkdir(parents=True, exist_ok=True)
    bundle = arguments.bundle.resolve()
    if not (bundle / "python" / "python.exe").exists():
        print(f"No python.exe under {bundle}", file=sys.stderr)
        return 2
    failures = sum(0 if run_cycle(number, bundle, arguments.port, arguments.startup_timeout, arguments.affinity_mask, arguments.procdump, arguments.dump_dir, dict(item.split("=", 1) for item in arguments.env)) else 1 for number in range(1, arguments.cycles + 1))
    print(f"{arguments.cycles - failures} of {arguments.cycles} cycles passed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
