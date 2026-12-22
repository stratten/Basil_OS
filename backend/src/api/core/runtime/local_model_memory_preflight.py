"""Decides, from the memory this Mac has free right now, whether a local model can be loaded.

A load that the static hardware profile calls safe can still fail when other apps hold most of the memory. This module turns the live reading into one of three verdicts: load as planned, load with a smaller context window and prompt cache, or refuse with a plain explanation. A refusal beats a silent crash or a Mac that freezes.
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field, replace
from typing import Callable, List, Literal, Optional, Tuple

from api.core.models.reasoning.local_model_failure import LocalModelDecodeError, LocalModelFailureKind
from api.core.runtime.hardware_capability_service import HardwareCapabilityProfile
from api.core.runtime.machine_name import this_machine
from api.core.runtime.live_memory import (
    LiveMemory,
    MemoryConsumer,
    MemoryReader,
    read_live_memory,
    top_memory_consumers,
)

logger = logging.getLogger(__name__)

# The smallest working set a loaded model needs beyond its weights: compute buffers plus a small context.
WORKING_MINIMUM_GB = 1.0
# Memory left for the operating system and the other apps when the context window and prompt cache are shrunk to fit.
SYSTEM_RESERVE_GB = 1.0
PREFLIGHT_DISABLED_ENVIRONMENT_KEY = "BASIL_MEMORY_PREFLIGHT"

Verdict = Literal["fits", "shrink", "refuse"]
ConsumerReader = Callable[[], List[MemoryConsumer]]


@dataclass(frozen=True)
class MemoryPreflight:
    verdict: Verdict
    weights_gb: float
    available_gb: Optional[float]
    total_gb: Optional[float]
    # The memory budget a shrunk load should plan for. None unless the verdict is "shrink".
    usable_budget_gb: Optional[int]
    message: str
    consumers: List[MemoryConsumer] = field(default_factory=list)


class LocalModelMemoryError(LocalModelDecodeError):
    """A local model was not loaded because this Mac does not have the memory for it right now.

    It is a memory-kind local-model failure, so the task, conversation and setup-assistant surfaces that already explain a failed decode explain this too, with the same recovery options. The message names the cause and the fix.
    """

    def __init__(self, preflight: MemoryPreflight, model_name: str) -> None:
        super().__init__(code=0, kind=LocalModelFailureKind.MEMORY, model_name=model_name, n_ctx=None)
        self.preflight = preflight
        self.args = (preflight.message,)

    def __str__(self) -> str:
        return self.preflight.message


def preflight_enabled() -> bool:
    return os.environ.get(PREFLIGHT_DISABLED_ENVIRONMENT_KEY, "").strip().lower() not in {"off", "0", "false", "disabled"}


def _consumer_sentence(consumers: List[MemoryConsumer]) -> str:
    if not consumers:
        return ""
    named = ", ".join(f"{consumer.name} ({consumer.memory_gb:g} GB)" for consumer in consumers[:3])
    return f" The apps using the most memory right now are {named}."


def smaller_model_suggestion(weights_gb: float, available_gb: float) -> Optional[Tuple[str, float]]:
    """The most capable local reasoning model that is smaller than ``weights_gb`` and would load in ``available_gb``, as its display name and size in GB.

    A refused load is the moment someone is most likely to pick a different model, so the message names one that would work right now. Returns None when the registry cannot be read or no smaller model would fit.
    """
    try:
        from api.core.models.model_download.disk_space import parse_registry_size_gb
        from api.core.models.models_registry import get_local_reasoning_models

        best: Optional[Tuple[str, float]] = None
        for config in get_local_reasoning_models().values():
            size_gb = parse_registry_size_gb(config.get("size"))
            if size_gb is None or size_gb >= weights_gb or size_gb + WORKING_MINIMUM_GB > available_gb:
                continue
            if config.get("superseded_by_mlx") is True:
                continue
            if best is None or size_gb > best[1]:
                best = (str(config.get("display_name") or ""), size_gb)
        return best if best and best[0] else None
    except Exception:
        logger.debug("Could not look up a smaller local model to suggest", exc_info=True)
        return None


def refusal_message(
    *,
    model_name: str,
    weights_gb: float,
    available_gb: float,
    consumers: List[MemoryConsumer],
    resident_gb: float = 0.0,
) -> str:
    needed = weights_gb + WORKING_MINIMUM_GB
    message = (
        f"There is not enough free memory to load {model_name}. It needs about {needed:.1f} GB and {this_machine()} has {available_gb:.1f} GB free right now."
        f"{_consumer_sentence(consumers)}"
    )
    if resident_gb >= 0.5:
        message += f" Basil is also holding {resident_gb:.1f} GB for models it already loaded, which you can unload in Settings under Models."
    suggestion = smaller_model_suggestion(weights_gb, available_gb)
    if suggestion is not None:
        message += f" {suggestion[0]} (about {suggestion[1]:.1f} GB) would load right now."
    return message + " Close some apps, or choose a smaller model or an API model, then try again."


def assess_local_model_load(
    *,
    model_name: str,
    weights_gb: float,
    static_budget_gb: int,
    resident_gb: float = 0.0,
    read_memory: Optional[MemoryReader] = None,
    read_consumers: Optional[ConsumerReader] = None,
) -> MemoryPreflight:
    """Judge one load against the live memory reading.

    ``static_budget_gb`` is the budget the hardware profile planned for. ``resident_gb`` is what Basil already holds for other loaded models, named in a refusal so the person knows it can be released.
    """

    read_memory = read_memory or read_live_memory
    read_consumers = read_consumers or top_memory_consumers
    live: Optional[LiveMemory] = read_memory() if preflight_enabled() else None
    if live is None:
        return MemoryPreflight("fits", weights_gb, None, None, None, "Free memory could not be read, so the load goes ahead as planned.")

    needed_minimum = weights_gb + WORKING_MINIMUM_GB
    if live.available_gb < needed_minimum:
        consumers = read_consumers()
        return MemoryPreflight(
            "refuse",
            weights_gb,
            live.available_gb,
            live.total_gb,
            None,
            refusal_message(
                model_name=model_name,
                weights_gb=weights_gb,
                available_gb=live.available_gb,
                consumers=consumers,
                resident_gb=resident_gb,
            ),
            consumers,
        )

    live_budget = int(max(live.available_gb - SYSTEM_RESERVE_GB, needed_minimum))
    if live_budget < static_budget_gb:
        return MemoryPreflight(
            "shrink",
            weights_gb,
            live.available_gb,
            live.total_gb,
            live_budget,
            f"{live.available_gb:.1f} GB is free right now, less than the {static_budget_gb} GB planned, so the context window and prompt cache are made smaller.",
        )
    return MemoryPreflight("fits", weights_gb, live.available_gb, live.total_gb, None, "There is enough free memory for this model.")


def hardware_profile_for_preflight(profile: HardwareCapabilityProfile, preflight: MemoryPreflight) -> HardwareCapabilityProfile:
    """The profile a load should plan with: the static one, or one whose memory budget is the live figure for a shrunk load."""
    if preflight.verdict == "shrink" and preflight.usable_budget_gb is not None:
        return replace(profile, local_model_memory_budget_gb=preflight.usable_budget_gb)
    return profile
