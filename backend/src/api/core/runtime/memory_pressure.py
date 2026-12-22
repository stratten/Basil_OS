"""Measures how much of this Mac's memory other apps are holding, for the model setup recommends.

A 24 GB Mac whose other apps hold 15 GB can run a much smaller model than the same Mac sitting idle, but the registry picks the model from total memory alone. This module takes a short burst of live readings, works out how far the other apps' use sits above a normal share of the machine, and reports the memory setup should plan around.

It is a snapshot, not a history, because setup must not make anyone wait. It also only ever lowers the memory the recommendation sees, never raises it. When a bigger model is chosen anyway, the load-time preflight is the second line of defense and suggests a smaller one.
"""

from __future__ import annotations

import logging
import os
import statistics
import time
from dataclasses import dataclass
from typing import Callable, List, Optional

from api.core.runtime.live_memory import LiveMemory, MemoryReader, read_live_memory
from api.core.runtime.machine_name import this_machines_possessive

logger = logging.getLogger(__name__)

PRESSURE_DISABLED_ENVIRONMENT_KEY = "BASIL_MEMORY_PRESSURE"

# Readings in one burst, and the pause between them. About half a second in total, so setup never visibly waits.
BURST_SAMPLE_COUNT = 4
BURST_SAMPLE_INTERVAL_SECONDS = 0.15
# The recommendation holds steady for this long once measured, so the model setup offers cannot flip between two status checks while its download runs.
CACHE_SECONDS = 15 * 60
# Other apps may hold this share of the machine before it counts against the recommendation. The registry's memory tiers already assume a normally used Mac.
NORMAL_OTHER_USE_FRACTION = 0.40
# A reading is only reported as a limit when it removes at least this much from the machine's memory.
MINIMUM_EXCESS_GB = 1.0

BytesNowReader = Callable[[], float]
Sleeper = Callable[[float], None]


@dataclass(frozen=True)
class MemoryPressure:
    total_gb: float
    # The median of the burst's available-memory readings, the figure that resists one busy instant.
    typical_available_gb: float
    # Memory held by everything except the local models Basil itself has loaded, which Basil can unload.
    other_use_gb: float
    # How far the other apps' use sits above a normal share of the machine. Zero on a Mac that is mostly idle.
    excess_use_gb: float
    sample_count: int

    @property
    def effective_ram_gb(self) -> int:
        """The memory size setup should plan around: the machine's memory less the excess other apps hold."""
        return max(1, int(self.total_gb - self.excess_use_gb))

    @property
    def is_limiting(self) -> bool:
        return self.excess_use_gb >= MINIMUM_EXCESS_GB


def is_enabled() -> bool:
    return os.environ.get(PRESSURE_DISABLED_ENVIRONMENT_KEY, "").strip().lower() not in {"off", "0", "false"}


def _basil_held_gb() -> float:
    try:
        from api.core.models.loaded_models import resident_model_gb

        return float(resident_model_gb())
    except Exception as error:
        logger.debug("Basil's own loaded models could not be read: %s", error)
        return 0.0


def assess_memory_pressure(
    readings: List[LiveMemory],
    basil_held_gb: float = 0.0,
) -> Optional[MemoryPressure]:
    """Turn a burst of readings into a pressure figure. None when there is nothing to read."""
    if not readings:
        return None
    total_gb = statistics.median(reading.total_gb for reading in readings)
    typical_available_gb = statistics.median(reading.available_gb for reading in readings)
    other_use_gb = max(0.0, total_gb - typical_available_gb - max(0.0, basil_held_gb))
    excess_use_gb = max(0.0, other_use_gb - NORMAL_OTHER_USE_FRACTION * total_gb)
    return MemoryPressure(
        total_gb=total_gb,
        typical_available_gb=typical_available_gb,
        other_use_gb=other_use_gb,
        excess_use_gb=excess_use_gb,
        sample_count=len(readings),
    )


def _take_burst(read_memory: MemoryReader, sleep: Sleeper) -> List[LiveMemory]:
    readings: List[LiveMemory] = []
    for index in range(BURST_SAMPLE_COUNT):
        reading = read_memory()
        if reading is not None:
            readings.append(reading)
        if index < BURST_SAMPLE_COUNT - 1:
            sleep(BURST_SAMPLE_INTERVAL_SECONDS)
    return readings


_cached: Optional[tuple[float, Optional[MemoryPressure]]] = None


def clear_memory_pressure_cache() -> None:
    global _cached
    _cached = None


def measure_memory_pressure(
    read_memory: Optional[MemoryReader] = None,
    sleep: Sleeper = time.sleep,
    now: Callable[[], float] = time.monotonic,
    use_cache: bool = True,
) -> Optional[MemoryPressure]:
    """A short burst of live readings, or None when pressure measuring is off or memory cannot be read.

    ``use_cache`` is only for the production path. A caller that passes its own reader gets a fresh measurement every time.
    """
    global _cached
    if not is_enabled():
        return None
    caching = use_cache and read_memory is None
    if caching and _cached is not None and now() - _cached[0] < CACHE_SECONDS:
        return _cached[1]
    pressure = assess_memory_pressure(_take_burst(read_memory or read_live_memory, sleep), _basil_held_gb())
    if caching:
        _cached = (now(), pressure)
    return pressure


def memory_use_note(pressure: Optional[MemoryPressure], smaller_model_name: str, larger_model_name: str) -> Optional[str]:
    """The plain sentence that says why setup offers a smaller model than this Mac's memory alone would. None when pressure changed nothing."""
    if pressure is None or not pressure.is_limiting:
        return None
    return (
        f"Your other apps are using about {pressure.other_use_gb:.0f} GB of {this_machines_possessive()} {pressure.total_gb:.0f} GB right now, "
        f"so I'm offering {smaller_model_name} instead of {larger_model_name}. "
        f"You can add the larger one later in Settings once other apps are closed, and a cloud model avoids the question because it does not use {this_machines_possessive()} memory."
    )
