"""The transport interface (Companion 3). A transport moves opaque bytes at relative paths and knows nothing else."""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import Optional, Protocol, Sequence


class TransportError(Exception):
    """Base class. A transport raises only subclasses of this past its boundary."""


class TransportNotConfigured(TransportError):
    """A chosen transport is missing a required setting. The message is shown to the owner as the Work from Anywhere status, so it says what to do next."""


class PreconditionFailed(TransportError):
    """create-if-absent found a file, or the etag did not match."""


class AuthRequired(TransportError):
    """The grant is missing, expired or revoked. Retrying cannot help."""


class TransientTransportError(TransportError):
    """Offline, rate limited or a server error. Safe to retry later."""

    def __init__(self, message: str = "", retry_after_ms: Optional[int] = None) -> None:
        super().__init__(message)
        self.retry_after_ms = retry_after_ms


class PermanentTransportError(TransportError):
    """A request that will never succeed as written (bad path, forbidden, too large)."""


@dataclass(frozen=True)
class Fetched:
    data: bytes
    etag: str


@dataclass(frozen=True)
class Entry:
    path: str
    size_bytes: int
    etag: str


@dataclass(frozen=True)
class ChangeBatch:
    paths: tuple[str, ...]
    cursor: str


@dataclass(frozen=True)
class TransportCapabilities:
    conditional_put: bool
    long_poll: bool
    min_poll_interval_ms: int
    transactional_batch: bool
    ordered_change_feed: bool
    max_object_bytes: Optional[int]


class TransportState(str, Enum):
    OK = "ok"
    NEEDS_REAUTH = "needs_reauth"
    OFFLINE = "offline"
    ERROR = "error"


@dataclass(frozen=True)
class TransportStatus:
    state: TransportState
    message: str


class SubstrateTransport(Protocol):
    capabilities: TransportCapabilities

    async def get(self, path: str) -> Optional[Fetched]: ...

    async def put(self, path: str, data: bytes, *, expect_etag: Optional[str]) -> str: ...

    async def list(self, prefix: str) -> list[Entry]: ...

    async def delete(self, path: str, *, expect_etag: Optional[str]) -> None: ...

    async def wait_for_changes(self, prefixes: Sequence[str], cursor: Optional[str]) -> ChangeBatch: ...

    async def status(self) -> TransportStatus: ...

    def set_activity(self, active: bool) -> None: ...
