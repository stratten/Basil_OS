"""The substrate's own SQLite file (substrate.sqlite3). It is separate from knowledge_base.db on purpose (Companion 1).

All methods are synchronous and short. Async callers run them with asyncio.to_thread.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Dict, Iterator, List, Optional, Tuple

from .canonical import now_timestamp
from .models import (
    APPROVAL_POLICIES,
    FINAL_LEDGER_STATUSES,
    LEDGER_STATUSES,
    LedgerRow,
    PeerIdentity,
    PublishedDoc,
    TaskOrigin,
    TrustedPeer,
)

SCHEMA_VERSION = 1

_SCHEMA = """
CREATE TABLE IF NOT EXISTS substrate_peer_identity (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    peer_id TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    platform TEXT NOT NULL,
    roles_json TEXT NOT NULL,
    sign_public_key_b64 TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS substrate_trusted_peers (
    peer_id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    platform TEXT NOT NULL,
    roles_json TEXT NOT NULL,
    sign_public_key_b64 TEXT NOT NULL,
    allowed_commands_json TEXT NOT NULL,
    approval_policy TEXT NOT NULL CHECK (approval_policy IN ('all', 'low_medium_only', 'none')),
    paired_at TEXT NOT NULL,
    revoked_at TEXT,
    last_seen_at TEXT
);
CREATE TABLE IF NOT EXISTS substrate_command_ledger (
    cmd_id TEXT PRIMARY KEY,
    issuer_peer_id TEXT NOT NULL,
    task_id TEXT,
    type TEXT NOT NULL,
    received_at TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('received', 'applying', 'applied', 'rejected', 'expired')),
    reason TEXT,
    result_json TEXT,
    receipt_published_at TEXT,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_substrate_ledger_issuer ON substrate_command_ledger (issuer_peer_id, received_at);
CREATE INDEX IF NOT EXISTS idx_substrate_ledger_status ON substrate_command_ledger (status, updated_at);
CREATE TABLE IF NOT EXISTS substrate_published_docs (
    doc_path TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    content_sha256 TEXT NOT NULL,
    transport_etag TEXT,
    published_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS substrate_seen_docs (
    doc_path TEXT PRIMARY KEY,
    writer_peer_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    envelope_sha256 TEXT NOT NULL,
    seen_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS substrate_task_origin (
    task_id TEXT PRIMARY KEY,
    origin_peer_id TEXT NOT NULL,
    origin_platform TEXT NOT NULL,
    created_by_cmd_id TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS substrate_task_settings (
    task_id TEXT PRIMARY KEY,
    sync_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sync_enabled IN (0, 1)),
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS substrate_peer_agreement_keys (
    peer_id TEXT PRIMARY KEY,
    agree_public_key_b64 TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS substrate_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    event TEXT NOT NULL,
    peer_id TEXT,
    detail TEXT NOT NULL DEFAULT ''
);
"""


class IdentityAlreadyExists(RuntimeError):
    """The identity row already exists. A second identity is never created implicitly."""


class SubstrateStore:
    def __init__(self, path: Path | str) -> None:
        self.path = Path(path)
        self._lock = threading.Lock()
        self._schema_ready = False

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.path, timeout=30)
        try:
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA busy_timeout = 30000")
            connection.execute("PRAGMA journal_mode = WAL")
            with connection:
                yield connection
        finally:
            connection.close()

    def ensure_schema(self) -> None:
        with self._lock, self._connect() as connection:
            connection.executescript(_SCHEMA)
            connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
            self._schema_ready = True

    def _ready(self) -> None:
        if not self._schema_ready:
            self.ensure_schema()

    # identity

    def get_identity(self) -> Optional[PeerIdentity]:
        self._ready()
        with self._connect() as connection:
            row = connection.execute("SELECT * FROM substrate_peer_identity WHERE id = 1").fetchone()
        if row is None:
            return None
        return PeerIdentity(
            row["peer_id"], row["display_name"], row["platform"], tuple(json.loads(row["roles_json"])),
            row["sign_public_key_b64"], row["created_at"],
        )

    def insert_identity(self, identity: PeerIdentity) -> None:
        self._ready()
        try:
            with self._lock, self._connect() as connection:
                connection.execute(
                    "INSERT INTO substrate_peer_identity (id, peer_id, display_name, platform, roles_json, sign_public_key_b64, created_at)"
                    " VALUES (1, ?, ?, ?, ?, ?, ?)",
                    (identity.peer_id, identity.display_name, identity.platform, json.dumps(list(identity.roles)),
                     identity.sign_public_key_b64, identity.created_at),
                )
        except sqlite3.IntegrityError as exc:
            raise IdentityAlreadyExists("this installation already has a substrate identity") from exc

    def update_identity_profile(self, display_name: str, roles: Tuple[str, ...]) -> None:
        self._ready()
        with self._lock, self._connect() as connection:
            connection.execute(
                "UPDATE substrate_peer_identity SET display_name = ?, roles_json = ? WHERE id = 1",
                (display_name, json.dumps(list(roles))),
            )

    def delete_identity(self) -> None:
        """Only for an explicit, user-confirmed identity replacement."""
        self._ready()
        with self._lock, self._connect() as connection:
            connection.execute("DELETE FROM substrate_peer_identity WHERE id = 1")

    # trust

    @staticmethod
    def _peer_from_row(row: sqlite3.Row) -> TrustedPeer:
        return TrustedPeer(
            row["peer_id"], row["display_name"], row["platform"], tuple(json.loads(row["roles_json"])),
            row["sign_public_key_b64"], tuple(json.loads(row["allowed_commands_json"])), row["approval_policy"],
            row["paired_at"], row["revoked_at"], row["last_seen_at"],
        )

    def upsert_trusted_peer(self, peer: TrustedPeer) -> None:
        if peer.approval_policy not in APPROVAL_POLICIES:
            raise ValueError("unknown approval policy")
        self._ready()
        with self._lock, self._connect() as connection:
            connection.execute(
                "INSERT INTO substrate_trusted_peers (peer_id, display_name, platform, roles_json, sign_public_key_b64,"
                " allowed_commands_json, approval_policy, paired_at, revoked_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                " ON CONFLICT(peer_id) DO UPDATE SET display_name = excluded.display_name, platform = excluded.platform,"
                " roles_json = excluded.roles_json, sign_public_key_b64 = excluded.sign_public_key_b64,"
                " allowed_commands_json = excluded.allowed_commands_json, approval_policy = excluded.approval_policy",
                (peer.peer_id, peer.display_name, peer.platform, json.dumps(list(peer.roles)), peer.sign_public_key_b64,
                 json.dumps(list(peer.allowed_commands)), peer.approval_policy, peer.paired_at, peer.revoked_at, peer.last_seen_at),
            )

    def get_trusted_peer(self, peer_id: str) -> Optional[TrustedPeer]:
        self._ready()
        with self._connect() as connection:
            row = connection.execute("SELECT * FROM substrate_trusted_peers WHERE peer_id = ?", (peer_id,)).fetchone()
        return None if row is None else self._peer_from_row(row)

    def list_trusted_peers(self, *, include_revoked: bool = False) -> List[TrustedPeer]:
        self._ready()
        query = "SELECT * FROM substrate_trusted_peers"
        if not include_revoked:
            query += " WHERE revoked_at IS NULL"
        with self._connect() as connection:
            rows = connection.execute(query + " ORDER BY paired_at, peer_id").fetchall()
        return [self._peer_from_row(row) for row in rows]

    def revoke_peer(self, peer_id: str, revoked_at: Optional[str] = None) -> bool:
        """Returns True when a peer was newly revoked. The row stays so its old documents can still be verified."""
        self._ready()
        with self._lock, self._connect() as connection:
            cursor = connection.execute(
                "UPDATE substrate_trusted_peers SET revoked_at = ? WHERE peer_id = ? AND revoked_at IS NULL",
                (revoked_at or now_timestamp(), peer_id),
            )
            return cursor.rowcount == 1

    def touch_peer(self, peer_id: str, seen_at: Optional[str] = None) -> None:
        self._ready()
        with self._lock, self._connect() as connection:
            connection.execute(
                "UPDATE substrate_trusted_peers SET last_seen_at = ? WHERE peer_id = ?", (seen_at or now_timestamp(), peer_id)
            )

    def set_agreement_key(self, peer_id: str, agree_public_key_b64: str) -> None:
        self._ready()
        with self._lock, self._connect() as connection:
            connection.execute(
                "INSERT INTO substrate_peer_agreement_keys (peer_id, agree_public_key_b64, updated_at) VALUES (?, ?, ?)"
                " ON CONFLICT(peer_id) DO UPDATE SET agree_public_key_b64 = excluded.agree_public_key_b64, updated_at = excluded.updated_at",
                (peer_id, agree_public_key_b64, now_timestamp()),
            )

    def get_agreement_key(self, peer_id: str) -> Optional[str]:
        self._ready()
        with self._connect() as connection:
            row = connection.execute(
                "SELECT agree_public_key_b64 FROM substrate_peer_agreement_keys WHERE peer_id = ?", (peer_id,)
            ).fetchone()
        return None if row is None else row["agree_public_key_b64"]

    def add_audit(self, event: str, peer_id: Optional[str] = None, detail: str = "") -> None:
        """Append-only. Never put a code, token or key in ``detail``."""
        self._ready()
        with self._lock, self._connect() as connection:
            connection.execute(
                "INSERT INTO substrate_audit (at, event, peer_id, detail) VALUES (?, ?, ?, ?)",
                (now_timestamp(), event, peer_id, detail[:500]),
            )

    def list_audit(self, limit: int = 100) -> List[Dict[str, Optional[str]]]:
        self._ready()
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT at, event, peer_id, detail FROM substrate_audit ORDER BY id DESC LIMIT ?", (max(1, min(limit, 1000)),)
            ).fetchall()
        return [{"at": r["at"], "event": r["event"], "peer_id": r["peer_id"], "detail": r["detail"]} for r in rows]

    def public_key_b64(self, peer_id: str) -> Optional[str]:
        """KeyDirectory for the read protocol: this peer's own key, or the key of any peer that was ever paired (revoked included)."""
        identity = self.get_identity()
        if identity is not None and identity.peer_id == peer_id:
            return identity.sign_public_key_b64
        peer = self.get_trusted_peer(peer_id)
        return None if peer is None else peer.sign_public_key_b64

    # published and seen documents

    def get_published(self, doc_path: str) -> Optional[PublishedDoc]:
        self._ready()
        with self._connect() as connection:
            row = connection.execute("SELECT * FROM substrate_published_docs WHERE doc_path = ?", (doc_path,)).fetchone()
        if row is None:
            return None
        return PublishedDoc(row["doc_path"], row["revision"], row["content_sha256"], row["transport_etag"], row["published_at"])

    def record_published(self, doc: PublishedDoc) -> None:
        self._ready()
        with self._lock, self._connect() as connection:
            connection.execute(
                "INSERT INTO substrate_published_docs (doc_path, revision, content_sha256, transport_etag, published_at)"
                " VALUES (?, ?, ?, ?, ?) ON CONFLICT(doc_path) DO UPDATE SET revision = excluded.revision,"
                " content_sha256 = excluded.content_sha256, transport_etag = excluded.transport_etag, published_at = excluded.published_at"
                " WHERE excluded.revision >= substrate_published_docs.revision",
                (doc.doc_path, doc.revision, doc.content_sha256, doc.transport_etag, doc.published_at),
            )

    def get_seen(self, doc_path: str) -> Optional[Tuple[int, str]]:
        self._ready()
        with self._connect() as connection:
            row = connection.execute(
                "SELECT revision, envelope_sha256 FROM substrate_seen_docs WHERE doc_path = ?", (doc_path,)
            ).fetchone()
        return None if row is None else (row["revision"], row["envelope_sha256"])

    def record_seen(self, doc_path: str, writer_peer_id: str, revision: int, envelope_sha256: str) -> None:
        """Rollback protection: the highest verified revision per path only ever moves up."""
        self._ready()
        with self._lock, self._connect() as connection:
            connection.execute(
                "INSERT INTO substrate_seen_docs (doc_path, writer_peer_id, revision, envelope_sha256, seen_at) VALUES (?, ?, ?, ?, ?)"
                " ON CONFLICT(doc_path) DO UPDATE SET writer_peer_id = excluded.writer_peer_id, revision = excluded.revision,"
                " envelope_sha256 = excluded.envelope_sha256, seen_at = excluded.seen_at"
                " WHERE excluded.revision > substrate_seen_docs.revision",
                (doc_path, writer_peer_id, revision, envelope_sha256, now_timestamp()),
            )

    # command ledger

    @staticmethod
    def _ledger_from_row(row: sqlite3.Row) -> LedgerRow:
        return LedgerRow(
            row["cmd_id"], row["issuer_peer_id"], row["task_id"], row["type"], row["received_at"], row["status"],
            row["reason"], row["result_json"], row["receipt_published_at"], row["updated_at"],
        )

    def ledger_begin(self, cmd_id: str, issuer_peer_id: str, task_id: Optional[str], command_type: str, now: Optional[str] = None) -> bool:
        """Insert a received row. Returns False when the command was already seen, so it is never applied twice."""
        self._ready()
        stamp = now or now_timestamp()
        with self._lock, self._connect() as connection:
            cursor = connection.execute(
                "INSERT OR IGNORE INTO substrate_command_ledger (cmd_id, issuer_peer_id, task_id, type, received_at, status, updated_at)"
                " VALUES (?, ?, ?, ?, ?, 'received', ?)",
                (cmd_id, issuer_peer_id, task_id, command_type, stamp, stamp),
            )
            return cursor.rowcount == 1

    def ledger_get(self, cmd_id: str) -> Optional[LedgerRow]:
        self._ready()
        with self._connect() as connection:
            row = connection.execute("SELECT * FROM substrate_command_ledger WHERE cmd_id = ?", (cmd_id,)).fetchone()
        return None if row is None else self._ledger_from_row(row)

    def ledger_set_status(
        self, cmd_id: str, status: str, *, reason: Optional[str] = None, result: Optional[dict] = None, now: Optional[str] = None
    ) -> None:
        """Statuses only move forward: a final row is never changed back to received or applying."""
        if status not in LEDGER_STATUSES:
            raise ValueError("unknown ledger status")
        self._ready()
        with self._lock, self._connect() as connection:
            connection.execute(
                "UPDATE substrate_command_ledger SET status = ?, reason = ?, result_json = ?, updated_at = ?"
                " WHERE cmd_id = ? AND status NOT IN ('applied', 'rejected', 'expired')",
                (status, reason, None if result is None else json.dumps(result, sort_keys=True), now or now_timestamp(), cmd_id),
            )

    def ledger_mark_receipt_published(self, cmd_id: str, now: Optional[str] = None) -> None:
        self._ready()
        with self._lock, self._connect() as connection:
            connection.execute(
                "UPDATE substrate_command_ledger SET receipt_published_at = ?, updated_at = ? WHERE cmd_id = ?",
                (now or now_timestamp(), now or now_timestamp(), cmd_id),
            )

    def ledger_unpublished_receipts(self) -> List[LedgerRow]:
        self._ready()
        marks = ",".join("?" for _ in FINAL_LEDGER_STATUSES)
        with self._connect() as connection:
            rows = connection.execute(
                f"SELECT * FROM substrate_command_ledger WHERE status IN ({marks}) AND receipt_published_at IS NULL ORDER BY received_at",
                FINAL_LEDGER_STATUSES,
            ).fetchall()
        return [self._ledger_from_row(row) for row in rows]

    def ledger_in_status(self, status: str) -> List[LedgerRow]:
        self._ready()
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT * FROM substrate_command_ledger WHERE status = ? ORDER BY received_at", (status,)
            ).fetchall()
        return [self._ledger_from_row(row) for row in rows]

    def ledger_purge_before(self, cutoff_timestamp: str) -> int:
        """Delete final rows with a published receipt that were received before the cutoff."""
        self._ready()
        with self._lock, self._connect() as connection:
            cursor = connection.execute(
                "DELETE FROM substrate_command_ledger WHERE received_at < ? AND receipt_published_at IS NOT NULL"
                " AND status IN ('applied', 'rejected', 'expired')",
                (cutoff_timestamp,),
            )
            return cursor.rowcount

    # task origin and settings

    def ensure_task_origin(self, origin: TaskOrigin) -> TaskOrigin:
        """Insert if absent. Origin never changes, so an existing row wins."""
        self._ready()
        with self._lock, self._connect() as connection:
            connection.execute(
                "INSERT OR IGNORE INTO substrate_task_origin (task_id, origin_peer_id, origin_platform, created_by_cmd_id, created_at)"
                " VALUES (?, ?, ?, ?, ?)",
                (origin.task_id, origin.origin_peer_id, origin.origin_platform, origin.created_by_cmd_id, origin.created_at),
            )
        stored = self.get_task_origin(origin.task_id)
        assert stored is not None
        return stored

    def get_task_origin(self, task_id: str) -> Optional[TaskOrigin]:
        self._ready()
        with self._connect() as connection:
            row = connection.execute("SELECT * FROM substrate_task_origin WHERE task_id = ?", (task_id,)).fetchone()
        if row is None:
            return None
        return TaskOrigin(row["task_id"], row["origin_peer_id"], row["origin_platform"], row["created_by_cmd_id"], row["created_at"])

    def set_task_sync_enabled(self, task_id: str, enabled: bool) -> None:
        self._ready()
        with self._lock, self._connect() as connection:
            connection.execute(
                "INSERT INTO substrate_task_settings (task_id, sync_enabled, updated_at) VALUES (?, ?, ?)"
                " ON CONFLICT(task_id) DO UPDATE SET sync_enabled = excluded.sync_enabled, updated_at = excluded.updated_at",
                (task_id, 1 if enabled else 0, now_timestamp()),
            )

    def is_task_sync_enabled(self, task_id: str) -> bool:
        """Default is enabled (decision D5, default A)."""
        self._ready()
        with self._connect() as connection:
            row = connection.execute("SELECT sync_enabled FROM substrate_task_settings WHERE task_id = ?", (task_id,)).fetchone()
        return True if row is None else bool(row["sync_enabled"])
