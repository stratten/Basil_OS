"""In-memory transport with fault injection, for tests only (Companion 3). Tests choose the failure and never sleep to wait for it."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional, Sequence, Tuple

from ..layout import is_safe_relative_path
from .base import (
    ChangeBatch,
    Entry,
    Fetched,
    PermanentTransportError,
    PreconditionFailed,
    TransportCapabilities,
    TransportError,
    TransportState,
    TransportStatus,
)


@dataclass
class _Version:
    data: bytes
    etag: str
    visible_at: float


@dataclass
class _Cell:
    current: Optional[_Version] = None
    previous: Optional[_Version] = None


@dataclass
class FakeBackend:
    """The shared storage. Several FakeTransport instances over one backend behave like several peers over one provider."""

    clock: Callable[[], float] = time.monotonic
    cells: Dict[str, _Cell] = field(default_factory=dict)
    version: int = 0
    changes: List[Tuple[int, str]] = field(default_factory=list)
    changed: Optional[asyncio.Event] = None

    def event(self) -> asyncio.Event:
        loop = asyncio.get_running_loop()
        if self.changed is None or getattr(self, "_loop", None) is not loop:
            self.changed = asyncio.Event()
            self._loop = loop
        return self.changed

    def record(self, path: str) -> None:
        self.version += 1
        self.changes.append((self.version, path))
        if self.changed is not None:
            self.changed.set()
            self.changed = None


class FakeTransport:
    capabilities = TransportCapabilities(
        conditional_put=True,
        long_poll=True,
        min_poll_interval_ms=0,
        transactional_batch=False,
        ordered_change_feed=False,
        max_object_bytes=None,
    )

    def __init__(self, backend: Optional[FakeBackend] = None, *, max_wait_s: float = 0.05) -> None:
        self.backend = backend or FakeBackend()
        self._max_wait_s = max_wait_s
        self._failures: List[TransportError] = []
        self._delay_s = 0.0
        self._hide_for_s = 0.0
        self._duplicate_next_list = False
        self._drop_next_wait = False
        self._status = TransportStatus(TransportState.OK, "")
        self.activity = False
        self.calls: List[str] = []

    # fault injection

    def fail_next(self, count: int, error: TransportError) -> None:
        self._failures.extend([error] * count)

    def delay(self, ms: int) -> None:
        self._delay_s = ms / 1000

    def hide_writes_for(self, ms: int) -> None:
        """Writes made after this call become visible to get and list only after ``ms`` of backend clock time."""
        self._hide_for_s = ms / 1000

    def duplicate_next_list(self) -> None:
        self._duplicate_next_list = True

    def drop_next_wait(self) -> None:
        self._drop_next_wait = True

    def corrupt(self, path: str, data: bytes) -> None:
        cell = self.backend.cells.setdefault(path, _Cell())
        self.backend.version += 1
        cell.previous = cell.current
        cell.current = _Version(data, f"v{self.backend.version}", self.backend.clock())
        self.backend.record(path)

    def set_status(self, state: TransportState, message: str = "") -> None:
        self._status = TransportStatus(state, message)

    def set_activity(self, active: bool) -> None:
        self.activity = bool(active)

    # internals

    async def _enter(self, name: str) -> None:
        self.calls.append(name)
        if self._delay_s:
            await asyncio.sleep(self._delay_s)
        if self._failures:
            raise self._failures.pop(0)
        await asyncio.sleep(0)

    def _check_path(self, path: str, *, allow_root: bool = False) -> None:
        if allow_root and path == "":
            return
        if not is_safe_relative_path(path):
            raise PermanentTransportError("path is not a safe relative path")

    def _visible(self, cell: Optional[_Cell]) -> Optional[_Version]:
        if cell is None:
            return None
        if cell.current is not None and cell.current.visible_at <= self.backend.clock():
            return cell.current
        return cell.previous

    def _truth(self, path: str) -> Optional[_Version]:
        cell = self.backend.cells.get(path)
        return None if cell is None else cell.current

    # interface

    async def get(self, path: str) -> Optional[Fetched]:
        await self._enter("get")
        self._check_path(path)
        version = self._visible(self.backend.cells.get(path))
        return None if version is None else Fetched(version.data, version.etag)

    async def put(self, path: str, data: bytes, *, expect_etag: Optional[str]) -> str:
        await self._enter("put")
        self._check_path(path)
        truth = self._truth(path)
        if expect_etag is None:
            if truth is not None:
                raise PreconditionFailed("the file already exists")
        elif truth is None or truth.etag != expect_etag:
            raise PreconditionFailed("the file changed")
        self.backend.version += 1
        cell = self.backend.cells.setdefault(path, _Cell())
        cell.previous = cell.current if cell.current is not None and cell.current.visible_at <= self.backend.clock() else cell.previous
        cell.current = _Version(bytes(data), f"v{self.backend.version}", self.backend.clock() + self._hide_for_s)
        self.backend.record(path)
        return cell.current.etag

    async def list(self, prefix: str) -> list[Entry]:
        await self._enter("list")
        self._check_path(prefix, allow_root=True)
        head = f"{prefix}/" if prefix else ""
        entries: list[Entry] = []
        for path in sorted(self.backend.cells):
            if not path.startswith(head) or "/" in path[len(head):]:
                continue
            version = self._visible(self.backend.cells[path])
            if version is not None:
                entries.append(Entry(path, len(version.data), version.etag))
        if self._duplicate_next_list:
            self._duplicate_next_list = False
            entries = entries + entries
        return entries

    async def delete(self, path: str, *, expect_etag: Optional[str]) -> None:
        await self._enter("delete")
        self._check_path(path)
        truth = self._truth(path)
        if truth is None:
            if expect_etag is not None:
                raise PreconditionFailed("the file does not exist")
            return
        if expect_etag is not None and truth.etag != expect_etag:
            raise PreconditionFailed("the file changed")
        del self.backend.cells[path]
        self.backend.record(path)

    def _paths_since(self, version: int, prefixes: Sequence[str]) -> list[str]:
        heads = tuple(f"{p}/" if p else "" for p in prefixes)
        found = {path for number, path in self.backend.changes if number > version and path.startswith(heads)}
        return sorted(found)

    def _present(self, prefixes: Sequence[str]) -> list[str]:
        heads = tuple(f"{p}/" if p else "" for p in prefixes)
        return sorted(path for path in self.backend.cells if path.startswith(heads))

    async def wait_for_changes(self, prefixes: Sequence[str], cursor: Optional[str]) -> ChangeBatch:
        await self._enter("wait_for_changes")
        if cursor is None:
            return ChangeBatch(tuple(self._present(prefixes)), str(self.backend.version))
        since = int(cursor)
        if self._drop_next_wait:
            self._drop_next_wait = False
            return ChangeBatch((), cursor)
        paths = self._paths_since(since, prefixes)
        if not paths:
            try:
                await asyncio.wait_for(self.backend.event().wait(), self._max_wait_s)
            except asyncio.TimeoutError:
                return ChangeBatch((), cursor)
            paths = self._paths_since(since, prefixes)
        return ChangeBatch(tuple(paths), str(self.backend.version) if paths else cursor)

    async def status(self) -> TransportStatus:
        return self._status
