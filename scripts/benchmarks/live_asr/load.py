"""Load profiles that recreate the conditions around the earlier stalls.

L0: nothing. L1: agent-style shell bursts through the product's `safe_spawn.run` from a worker thread every 20 s. L2: four busy-loop processes standing in for other apps (video call, browser).
"""
from __future__ import annotations

import subprocess
import sys
import threading
import time
from typing import List, Optional

LOAD_PROFILES = ("L0", "L1", "L2")
SHELL_BURST_INTERVAL_SECONDS = 20.0
BUSY_PROCESS_COUNT = 4
SHELL_BURST_COMMAND = ["/bin/sh", "-c", "for i in 1 2 3 4 5 6 7 8 9 10; do ls -R /usr/lib > /dev/null 2>&1; done; sleep 0.2"]


class LoadGenerator:
    def __init__(self, profile: str) -> None:
        if profile not in LOAD_PROFILES:
            raise ValueError(f"Unknown load profile {profile!r}")
        self.profile = profile
        self.shell_bursts = 0
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._busy: List[subprocess.Popen] = []

    def start(self) -> None:
        if self.profile == "L1":
            self._thread = threading.Thread(target=self._shell_bursts, daemon=True, name="bench-shell-bursts")
            self._thread.start()
        elif self.profile == "L2":
            for _ in range(BUSY_PROCESS_COUNT):
                self._busy.append(subprocess.Popen([sys.executable, "-c", "while True: pass"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))

    def _shell_bursts(self) -> None:
        from api.core.runtime import safe_spawn

        while not self._stop.wait(SHELL_BURST_INTERVAL_SECONDS):
            try:
                safe_spawn.run(SHELL_BURST_COMMAND, capture_output=True, timeout=30)
                self.shell_bursts += 1
            except Exception:
                pass

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=35)
        for process in self._busy:
            process.terminate()
        for process in self._busy:
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
