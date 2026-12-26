"""A small in-memory cache for the detail of finished agent task chains.

A long chain takes seconds to read and shape, and the person reopens it over and over. The detail route keeps the result for a chain that has finished and checks the chain's fingerprint on every request, so a changed chain is never served from here.
"""

import asyncio
import time
from collections import OrderedDict
from typing import Any, Awaitable, Callable, Dict, Hashable, Optional, Tuple

from .models import AgentTaskDetailResponse

DEFAULT_MAX_ENTRIES = 6
# A backstop for data the fingerprint cannot see, such as delegated provider report cards.
DEFAULT_TTL_SECONDS = 600.0


class CachedAgentTaskDetail:
    """A built detail response and, once someone asks for it, its JSON text."""

    def __init__(self, detail: AgentTaskDetailResponse) -> None:
        self.detail = detail
        self._json_bytes: Optional[bytes] = None

    async def json_bytes(self) -> bytes:
        """The response as JSON, encoded off the event loop and remembered for the next request."""
        if self._json_bytes is None:
            # Encoded by field alias, the same form FastAPI gives a returned model.
            self._json_bytes = await asyncio.to_thread(
                lambda: self.detail.model_dump_json(by_alias=True).encode("utf-8")
            )
        return self._json_bytes


class AgentTaskDetailCache:
    """Least-recently-used cache of built details, keyed by request and valid for one chain version."""

    def __init__(
        self,
        max_entries: int = DEFAULT_MAX_ENTRIES,
        ttl_seconds: float = DEFAULT_TTL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._max_entries = max_entries
        self._ttl_seconds = ttl_seconds
        self._clock = clock
        self._entries: "OrderedDict[Hashable, Tuple[str, float, CachedAgentTaskDetail]]" = OrderedDict()
        self._building: Dict[Tuple[Hashable, str], "asyncio.Future[CachedAgentTaskDetail]"] = {}

    def clear(self) -> None:
        self._entries.clear()

    def __len__(self) -> int:
        return len(self._entries)

    def get(self, key: Hashable, version: str) -> Optional[CachedAgentTaskDetail]:
        """The kept detail for `key` when it was built from `version` and has not outlived its time limit."""
        stored = self._entries.get(key)
        if stored is None:
            return None
        stored_version, stored_at, cached = stored
        if stored_version != version or self._clock() - stored_at > self._ttl_seconds:
            del self._entries[key]
            return None
        self._entries.move_to_end(key)
        return cached

    def put(self, key: Hashable, version: str, detail: AgentTaskDetailResponse) -> CachedAgentTaskDetail:
        cached = CachedAgentTaskDetail(detail)
        self._entries[key] = (version, self._clock(), cached)
        self._entries.move_to_end(key)
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)
        return cached

    async def get_or_build(
        self,
        key: Hashable,
        version: str,
        build: Callable[[], Awaitable[AgentTaskDetailResponse]],
    ) -> CachedAgentTaskDetail:
        """Serve the kept detail, or build it once for however many requests ask for it at the same time."""
        hit = self.get(key, version)
        if hit is not None:
            return hit
        flight_key = (key, version)
        flight = self._building.get(flight_key)
        if flight is None:
            flight = asyncio.ensure_future(self._build_and_store(key, version, build))
            self._building[flight_key] = flight
            flight.add_done_callback(lambda finished: self._building.pop(flight_key, None))
        # Shielded so a caller that disconnects does not cancel the build the others are waiting on.
        return await asyncio.shield(flight)

    async def _build_and_store(
        self,
        key: Hashable,
        version: str,
        build: Callable[[], Awaitable[AgentTaskDetailResponse]],
    ) -> CachedAgentTaskDetail:
        return self.put(key, version, await build())


DETAIL_CACHE = AgentTaskDetailCache()

# Enough for the turns of the longest chains a person keeps open at once, since each turn is one entry.
DEFAULT_MAX_TURN_ENTRIES = 2500
# Longer than the whole-chain limit, because a turn is reused across many requests while a chain is still working. It is still a backstop for what the version cannot see, such as delegated provider report cards.
DEFAULT_TURN_TTL_SECONDS = 1800.0


class AgentTurnShapeCache:
    """Least-recently-used cache of one finished turn's shaped detail, valid for one version of that turn.

    The whole-chain cache cannot help while a chain is still working, because the working turn changes the chain's version on every write. A finished turn does not change, so its shaped result is kept here and only the turns that are new or changed are read and shaped again.
    """

    def __init__(
        self,
        max_entries: int = DEFAULT_MAX_TURN_ENTRIES,
        ttl_seconds: float = DEFAULT_TURN_TTL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._max_entries = max_entries
        self._ttl_seconds = ttl_seconds
        self._clock = clock
        self._entries: "OrderedDict[Hashable, Tuple[str, float, Any]]" = OrderedDict()

    def clear(self) -> None:
        self._entries.clear()

    def __len__(self) -> int:
        return len(self._entries)

    def get(self, key: Hashable, version: str) -> Optional[Any]:
        """The kept value for `key` when it was shaped from `version` and has not outlived its time limit."""
        stored = self._entries.get(key)
        if stored is None:
            return None
        stored_version, stored_at, value = stored
        if stored_version != version or self._clock() - stored_at > self._ttl_seconds:
            del self._entries[key]
            return None
        self._entries.move_to_end(key)
        return value

    def put(self, key: Hashable, version: str, value: Any) -> None:
        self._entries[key] = (version, self._clock(), value)
        self._entries.move_to_end(key)
        while len(self._entries) > self._max_entries:
            self._entries.popitem(last=False)


TURN_CACHE = AgentTurnShapeCache()
