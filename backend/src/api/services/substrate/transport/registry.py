"""Transport registry and retry policy (Companion 3)."""

from __future__ import annotations

import asyncio
import random
from dataclasses import dataclass
from typing import Awaitable, Callable, Dict, Optional, TypeVar

from .base import AuthRequired, SubstrateTransport, TransientTransportError, TransportNotConfigured

T = TypeVar("T")

TransportFactory = Callable[[object], SubstrateTransport]


class TransportRegistry:
    """Maps the substrate.transport preference value to a constructor. An unknown value disables the feature, it never crashes."""

    def __init__(self) -> None:
        self._factories: Dict[str, TransportFactory] = {}

    def register(self, name: str, factory: TransportFactory) -> None:
        self._factories[name] = factory

    def names(self) -> list[str]:
        return sorted(self._factories)

    def create(self, name: str, settings: object) -> tuple[Optional[SubstrateTransport], str]:
        """Returns (transport, diagnostic). The transport is None for "none", an unknown name, or a constructor failure."""
        if name == "none":
            return None, "no transport selected"
        factory = self._factories.get(name)
        if factory is None:
            return None, f"transport '{name}' is not available in this build"
        try:
            return factory(settings), ""
        except TransportNotConfigured as exc:  # the owner has not finished setting it up: say what is missing, in plain words
            return None, str(exc)
        except Exception as exc:  # a misconfigured transport must not take the app down
            return None, f"transport '{name}' could not start: {type(exc).__name__}"


@dataclass(frozen=True)
class RetryPolicy:
    initial_ms: int = 500
    factor: float = 2.0
    cap_ms: int = 5 * 60 * 1000
    jitter: float = 0.2

    def delay_ms(self, attempt: int, retry_after_ms: Optional[int] = None, rng: Optional[random.Random] = None) -> int:
        """Delay before retry number ``attempt`` (1 for the first retry). A provider's retry-after is a floor."""
        base = min(self.cap_ms, self.initial_ms * (self.factor ** max(0, attempt - 1)))
        spread = base * self.jitter
        generator = rng or random
        delay = int(base + generator.uniform(-spread, spread))
        if retry_after_ms is not None:
            delay = max(delay, retry_after_ms)
        return max(0, delay)


async def run_with_retry(
    operation: Callable[[], Awaitable[T]],
    policy: RetryPolicy = RetryPolicy(),
    *,
    max_attempts: Optional[int] = None,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    rng: Optional[random.Random] = None,
) -> T:
    """Retries only TransientTransportError. Precondition, permanent and auth errors propagate immediately."""
    attempt = 0
    while True:
        try:
            return await operation()
        except AuthRequired:
            raise
        except TransientTransportError as exc:
            attempt += 1
            if max_attempts is not None and attempt >= max_attempts:
                raise
            await sleep(policy.delay_ms(attempt, exc.retry_after_ms, rng) / 1000)
