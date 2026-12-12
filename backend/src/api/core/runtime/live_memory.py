"""Reads how much memory this Mac has free right now, as opposed to how much it has in total.

The static hardware profile only knows the installed memory. A local model that fits a 16 GB Mac on paper can still fail to load when other apps hold most of it, so loads and setup advice also read this live figure.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Callable, List, Optional

logger = logging.getLogger(__name__)

_BYTES_PER_GB = 1024.0 ** 3


@dataclass(frozen=True)
class LiveMemory:
    total_gb: float
    available_gb: float
    used_percent: float


@dataclass(frozen=True)
class MemoryConsumer:
    name: str
    memory_gb: float


def read_live_memory() -> Optional[LiveMemory]:
    """Memory the system could give a new process right now (free plus reclaimable), or None when it cannot be read."""
    try:
        import psutil

        memory = psutil.virtual_memory()
        return LiveMemory(
            total_gb=float(memory.total) / _BYTES_PER_GB,
            available_gb=float(memory.available) / _BYTES_PER_GB,
            used_percent=float(memory.percent),
        )
    except Exception as error:
        logger.debug("Live memory could not be read: %s", error)
        return None


def top_memory_consumers(limit: int = 5, minimum_gb: float = 0.3) -> List[MemoryConsumer]:
    """The processes holding the most memory, so a refusal can say what to close. Processes under ``minimum_gb`` are left out."""
    try:
        import psutil

        consumers: List[MemoryConsumer] = []
        for process in psutil.process_iter(["name", "memory_info"]):
            info = process.info
            memory_info = info.get("memory_info")
            name = info.get("name")
            if memory_info is None or not name:
                continue
            memory_gb = float(memory_info.rss) / _BYTES_PER_GB
            if memory_gb >= minimum_gb:
                consumers.append(MemoryConsumer(name=str(name), memory_gb=round(memory_gb, 1)))
        consumers.sort(key=lambda consumer: consumer.memory_gb, reverse=True)
        return consumers[:limit]
    except Exception as error:
        logger.debug("Memory consumers could not be read: %s", error)
        return []


MemoryReader = Callable[[], Optional[LiveMemory]]
