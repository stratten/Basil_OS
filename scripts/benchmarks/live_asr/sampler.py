"""Process sampling and event-loop lateness probing for the live-ASR replay worker."""
from __future__ import annotations

import asyncio
import os
import threading
import time
from typing import Any, Dict, List, Optional, Sequence

import psutil

ACTIVE_THREAD_CPU_SECONDS_PER_SECOND = 0.05


def percentile(values: Sequence[float], fraction: float) -> Optional[float]:
    if not values:
        return None
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, int(round(fraction * (len(ordered) - 1)))))
    return ordered[index]


class ProcessSampler(threading.Thread):
    """Samples this process once a second: CPU seconds, thread counts, memory, and whole-machine load."""

    def __init__(self, interval_seconds: float = 1.0) -> None:
        super().__init__(daemon=True, name="live-asr-bench-sampler")
        self._interval = interval_seconds
        self._stop_event = threading.Event()
        self._process = psutil.Process(os.getpid())
        self.samples: List[Dict[str, Any]] = []

    def _cpu_seconds(self) -> float:
        times = self._process.cpu_times()
        return float(times.user + times.system)

    def _thread_times(self) -> Dict[int, float]:
        try:
            return {entry.id: float(entry.user_time + entry.system_time) for entry in self._process.threads()}
        except psutil.Error:
            return {}

    def run(self) -> None:
        previous_cpu = self._cpu_seconds()
        previous_threads = self._thread_times()
        previous_wall = time.monotonic()
        psutil.cpu_percent(None)
        while not self._stop_event.wait(self._interval):
            now = time.monotonic()
            cpu = self._cpu_seconds()
            threads = self._thread_times()
            elapsed = max(1e-6, now - previous_wall)
            active = sum(
                1
                for thread_id, seconds in threads.items()
                if (seconds - previous_threads.get(thread_id, seconds)) / elapsed > ACTIVE_THREAD_CPU_SECONDS_PER_SECOND
            )
            self.samples.append(
                {
                    "wall": now,
                    "cores": (cpu - previous_cpu) / elapsed,
                    "threads": len(threads),
                    "active_threads": active,
                    "rss_mb": self._process.memory_info().rss / (1024 * 1024),
                    "machine_cpu_percent": psutil.cpu_percent(None),
                    "load_average": os.getloadavg()[0],
                }
            )
            previous_cpu, previous_threads, previous_wall = cpu, threads, now

    def stop(self) -> None:
        self._stop_event.set()
        self.join(timeout=5)

    def summary(self) -> Dict[str, Any]:
        if not self.samples:
            return {}
        cores = [sample["cores"] for sample in self.samples]
        machine = [sample["machine_cpu_percent"] for sample in self.samples]
        return {
            "samples": len(self.samples),
            "mean_cores": sum(cores) / len(cores),
            "peak_cores": max(cores),
            "peak_threads": max(sample["threads"] for sample in self.samples),
            "mean_threads": sum(sample["threads"] for sample in self.samples) / len(self.samples),
            "mean_active_threads": sum(sample["active_threads"] for sample in self.samples) / len(self.samples),
            "peak_rss_mb": max(sample["rss_mb"] for sample in self.samples),
            "mean_machine_cpu_percent": sum(machine) / len(machine),
            "peak_machine_cpu_percent": max(machine),
            "mean_load_average": sum(sample["load_average"] for sample in self.samples) / len(self.samples),
        }


class LoopLatenessProbe:
    """An asyncio ticker that records how late each tick runs, which is how a blocked event loop shows up."""

    def __init__(self, interval_seconds: float = 0.1) -> None:
        self._interval = interval_seconds
        self._task: Optional[asyncio.Task] = None
        self.lateness: List[float] = []

    async def _run(self) -> None:
        expected = time.monotonic() + self._interval
        while True:
            await asyncio.sleep(max(0.0, expected - time.monotonic()))
            now = time.monotonic()
            self.lateness.append(max(0.0, now - expected))
            expected += self._interval
            if now > expected:
                expected = now + self._interval

    def start(self) -> None:
        self._task = asyncio.get_running_loop().create_task(self._run())

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)

    def summary(self) -> Dict[str, Any]:
        return {
            "ticks": len(self.lateness),
            "p50_ms": (percentile(self.lateness, 0.5) or 0.0) * 1000,
            "p95_ms": (percentile(self.lateness, 0.95) or 0.0) * 1000,
            "p99_ms": (percentile(self.lateness, 0.99) or 0.0) * 1000,
            "max_ms": (max(self.lateness) if self.lateness else 0.0) * 1000,
        }
