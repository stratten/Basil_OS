"""Plain data types for the substrate tables (Companion 1)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Tuple

PLATFORM_VALUES = ("macos", "windows", "linux", "ios", "android", "web", "cloud")
ROLE_VALUES = ("executor", "controller", "capture")
APPROVAL_POLICIES = ("all", "low_medium_only", "none")
LEDGER_STATUSES = ("received", "applying", "applied", "rejected", "expired")
FINAL_LEDGER_STATUSES = ("applied", "rejected", "expired")


@dataclass(frozen=True)
class PeerIdentity:
    peer_id: str
    display_name: str
    platform: str
    roles: Tuple[str, ...]
    sign_public_key_b64: str
    created_at: str


@dataclass(frozen=True)
class TrustedPeer:
    peer_id: str
    display_name: str
    platform: str
    roles: Tuple[str, ...]
    sign_public_key_b64: str
    allowed_commands: Tuple[str, ...]
    approval_policy: str
    paired_at: str
    revoked_at: Optional[str] = None
    last_seen_at: Optional[str] = None

    @property
    def is_revoked(self) -> bool:
        return self.revoked_at is not None


@dataclass(frozen=True)
class PublishedDoc:
    doc_path: str
    revision: int
    content_sha256: str
    transport_etag: Optional[str]
    published_at: str


@dataclass(frozen=True)
class LedgerRow:
    cmd_id: str
    issuer_peer_id: str
    task_id: Optional[str]
    type: str
    received_at: str
    status: str
    reason: Optional[str]
    result_json: Optional[str]
    receipt_published_at: Optional[str]
    updated_at: str


@dataclass(frozen=True)
class TaskOrigin:
    task_id: str
    origin_peer_id: str
    origin_platform: str
    created_by_cmd_id: Optional[str]
    created_at: str
