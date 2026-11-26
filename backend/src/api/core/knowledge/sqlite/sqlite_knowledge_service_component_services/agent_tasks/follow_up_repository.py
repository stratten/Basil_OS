"""Durable agent-requested follow-up checks that resume an Agent Task chain later."""

from __future__ import annotations

import asyncio
import sqlite3
import uuid
from typing import Any, Callable, Dict, List, Optional, TypeVar

from ..infrastructure.connection import run_read_transaction, run_write_transaction_async
from api.core.utc_time import utc_now_iso_seconds

MAX_PENDING_FOLLOW_UPS_PER_ROOT = 5
# How many checks a chain may book in a row on its own, with no turn from the user in between. A turn from the user starts the count again, so a chain that is kept alive by its user can check as often as it needs to.
MAX_CONSECUTIVE_FOLLOW_UPS_WITHOUT_USER = 50
# The turns Basil starts on its own: a check the agent booked, and a continuation of a gap the outcome check found.
_SCHEDULED_CHECK_ORIGIN = "scheduled_follow_up"
_AUTOMATIC_TURN_ORIGINS = frozenset({_SCHEDULED_CHECK_ORIGIN, "agent_follow_up"})

_COLUMNS = (
    "id, root_task_id, source_agent_task_id, instructions, reason, due_at, status, "
    "defer_count, follow_up_agent_task_id, error_message, created_at, updated_at"
)
_FINISH_STATUSES = frozenset({"failed", "missed", "canceled"})

T = TypeVar("T")


class FollowUpLimitExceeded(ValueError):
    """Raised when a task chain already holds the maximum number of follow-ups."""


def _consecutive_checks_without_user(conn: sqlite3.Connection, root_task_id: str) -> int:
    """How many scheduled checks the chain has run since its last turn that did not start on its own.

    The chain's turns are read newest first. Scheduled checks are counted, a continuation that Basil started to close a gap is passed over without counting, and the first turn that is anything else, such as a message from the user, ends the count. A database without the agent task table has no turns to count.
    """
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_tasks'").fetchone() is None:
        return 0
    count = 0
    for row in conn.execute(
        "SELECT origin_type FROM agent_tasks WHERE id = ? OR root_task_id = ? ORDER BY chain_sequence_number DESC",
        (root_task_id, root_task_id),
    ):
        origin = row[0]
        if origin not in _AUTOMATIC_TURN_ORIGINS:
            break
        if origin == _SCHEDULED_CHECK_ORIGIN:
            count += 1
    return count


def _row_to_dict(row: sqlite3.Row) -> Dict[str, Any]:
    return {key: row[key] for key in row.keys()}


class AgentTaskFollowUpRepository:
    """Row-level persistence for ``agent_task_follow_ups``."""

    def __init__(self, db_path: str) -> None:
        self.db_path = db_path

    async def _write(self, operation_name: str, body: Callable[[sqlite3.Connection], T]) -> T:
        return await run_write_transaction_async(self.db_path, operation_name, body, ensure_schema=False)

    async def _read(self, body: Callable[[sqlite3.Connection], T]) -> T:
        return await asyncio.to_thread(run_read_transaction, self.db_path, body, ensure_schema=False)

    async def create_follow_up(
        self,
        *,
        root_task_id: str,
        source_agent_task_id: str,
        instructions: str,
        reason: str,
        due_at: str,
    ) -> Dict[str, Any]:
        follow_up_id = str(uuid.uuid4())
        now = utc_now_iso_seconds()

        def _body(conn: sqlite3.Connection) -> Dict[str, Any]:
            pending = conn.execute(
                "SELECT COUNT(*) FROM agent_task_follow_ups WHERE root_task_id = ? AND status IN ('scheduled', 'dispatching')",
                (root_task_id,),
            ).fetchone()[0]
            if pending >= MAX_PENDING_FOLLOW_UPS_PER_ROOT:
                raise FollowUpLimitExceeded(
                    f"This task already has {pending} pending follow-ups (limit {MAX_PENDING_FOLLOW_UPS_PER_ROOT}). Cancel one or ask the user before scheduling more."
                )
            consecutive = _consecutive_checks_without_user(conn, root_task_id)
            if consecutive >= MAX_CONSECUTIVE_FOLLOW_UPS_WITHOUT_USER:
                raise FollowUpLimitExceeded(
                    f"This task has already run {consecutive} scheduled checks in a row without hearing from the user (limit {MAX_CONSECUTIVE_FOLLOW_UPS_WITHOUT_USER}). Ask the user whether to keep checking."
                )
            conn.execute(
                """
                INSERT INTO agent_task_follow_ups (
                    id, root_task_id, source_agent_task_id, instructions, reason,
                    due_at, status, defer_count, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'scheduled', 0, ?, ?)
                """,
                (follow_up_id, root_task_id, source_agent_task_id, instructions, reason, due_at, now, now),
            )
            row = conn.execute(
                f"SELECT {_COLUMNS} FROM agent_task_follow_ups WHERE id = ?",
                (follow_up_id,),
            ).fetchone()
            return _row_to_dict(row)

        return await self._write("agent_follow_up_create", _body)

    async def get_follow_up(self, follow_up_id: str) -> Optional[Dict[str, Any]]:
        def _body(conn: sqlite3.Connection) -> Optional[Dict[str, Any]]:
            row = conn.execute(
                f"SELECT {_COLUMNS} FROM agent_task_follow_ups WHERE id = ?",
                (follow_up_id,),
            ).fetchone()
            return _row_to_dict(row) if row is not None else None

        return await self._read(_body)

    async def list_for_root(self, root_task_id: str) -> List[Dict[str, Any]]:
        def _body(conn: sqlite3.Connection) -> List[Dict[str, Any]]:
            rows = conn.execute(
                f"SELECT {_COLUMNS} FROM agent_task_follow_ups WHERE root_task_id = ? ORDER BY created_at ASC, id ASC",
                (root_task_id,),
            ).fetchall()
            return [_row_to_dict(row) for row in rows]

        return await self._read(_body)

    async def count_since_last_user_turn(self, root_task_id: str, *, reason: str) -> int:
        """How many follow-ups with this exact reason were booked by turns since the chain's last turn that did not start on its own.

        This is the count behind the limits on automatic follow-ups, which are per stretch of work with no new request from the user and not for the life of the chain. A turn from the user starts the count again. A follow-up booked by the user's own turn counts toward the new stretch. A follow-up whose booking turn cannot be found counts, so a missing turn never lets the limit be passed. A database without the agent task table counts every follow-up with the reason.
        """

        def _body(conn: sqlite3.Connection) -> int:
            if conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_tasks'").fetchone() is None:
                return int(
                    conn.execute(
                        "SELECT COUNT(*) FROM agent_task_follow_ups WHERE root_task_id = ? AND reason = ?",
                        (root_task_id, reason),
                    ).fetchone()[0]
                )
            automatic = sorted(_AUTOMATIC_TURN_ORIGINS)
            marks = ",".join("?" for _ in automatic)
            last_user_turn = conn.execute(
                "SELECT COALESCE(MAX(chain_sequence_number), 0) FROM agent_tasks "
                f"WHERE (id = ? OR root_task_id = ?) AND (origin_type IS NULL OR origin_type NOT IN ({marks}))",
                (root_task_id, root_task_id, *automatic),
            ).fetchone()[0]
            return int(
                conn.execute(
                    "SELECT COUNT(*) FROM agent_task_follow_ups AS f "
                    "LEFT JOIN agent_tasks AS t ON t.id = f.source_agent_task_id "
                    "WHERE f.root_task_id = ? AND f.reason = ? AND (t.id IS NULL OR t.chain_sequence_number >= ?)",
                    (root_task_id, reason, last_user_turn),
                ).fetchone()[0]
            )

        return await self._read(_body)

    async def earliest_pending_due_by_root(self, root_task_ids: List[str]) -> Dict[str, str]:
        """Map each given chain root to the due time of its soonest still-scheduled follow-up."""
        roots = [root for root in dict.fromkeys(root_task_ids) if root]
        if not roots:
            return {}

        def _body(conn: sqlite3.Connection) -> Dict[str, str]:
            placeholders = ",".join("?" for _ in roots)
            rows = conn.execute(
                "SELECT root_task_id, MIN(due_at) AS due_at FROM agent_task_follow_ups "
                f"WHERE status = 'scheduled' AND root_task_id IN ({placeholders}) GROUP BY root_task_id",
                roots,
            ).fetchall()
            return {row["root_task_id"]: row["due_at"] for row in rows}

        return await self._read(_body)

    async def all_pending_due_by_root(self) -> Dict[str, str]:
        """Map every chain root that still has a scheduled follow-up to its soonest due time."""

        def _body(conn: sqlite3.Connection) -> Dict[str, str]:
            rows = conn.execute(
                "SELECT root_task_id, MIN(due_at) AS due_at FROM agent_task_follow_ups "
                "WHERE status = 'scheduled' GROUP BY root_task_id"
            ).fetchall()
            return {row["root_task_id"]: row["due_at"] for row in rows}

        return await self._read(_body)

    async def claim_due_follow_ups(self, *, now_iso: str, limit: int = 5) -> List[Dict[str, Any]]:
        """Atomically move due ``scheduled`` rows to ``dispatching`` and return them."""

        def _body(conn: sqlite3.Connection) -> List[Dict[str, Any]]:
            rows = conn.execute(
                f"SELECT {_COLUMNS} FROM agent_task_follow_ups WHERE status = 'scheduled' AND due_at <= ? ORDER BY due_at ASC, id ASC LIMIT ?",
                (now_iso, int(limit)),
            ).fetchall()
            claimed: List[Dict[str, Any]] = []
            for row in rows:
                updated = conn.execute(
                    "UPDATE agent_task_follow_ups SET status = 'dispatching', updated_at = ? WHERE id = ? AND status = 'scheduled'",
                    (now_iso, row["id"]),
                ).rowcount
                if updated:
                    record = _row_to_dict(row)
                    record["status"] = "dispatching"
                    claimed.append(record)
            return claimed

        return await self._write("agent_follow_up_claim", _body)

    async def mark_submitted(self, follow_up_id: str, *, follow_up_agent_task_id: str) -> bool:
        now = utc_now_iso_seconds()

        def _body(conn: sqlite3.Connection) -> bool:
            return bool(
                conn.execute(
                    "UPDATE agent_task_follow_ups SET status = 'submitted', follow_up_agent_task_id = ?, error_message = NULL, updated_at = ? WHERE id = ? AND status = 'dispatching'",
                    (follow_up_agent_task_id, now, follow_up_id),
                ).rowcount
            )

        return await self._write("agent_follow_up_mark_submitted", _body)

    async def finish_without_submission(self, follow_up_id: str, *, status: str, error_message: str) -> bool:
        if status not in _FINISH_STATUSES:
            raise ValueError(f"Unsupported follow-up finish status: {status!r}")
        now = utc_now_iso_seconds()

        def _body(conn: sqlite3.Connection) -> bool:
            return bool(
                conn.execute(
                    "UPDATE agent_task_follow_ups SET status = ?, error_message = ?, updated_at = ? WHERE id = ? AND status = 'dispatching'",
                    (status, error_message, now, follow_up_id),
                ).rowcount
            )

        return await self._write("agent_follow_up_finish", _body)

    async def defer_follow_up(self, follow_up_id: str, *, due_at: str, reason: str) -> bool:
        now = utc_now_iso_seconds()

        def _body(conn: sqlite3.Connection) -> bool:
            return bool(
                conn.execute(
                    "UPDATE agent_task_follow_ups SET status = 'scheduled', due_at = ?, defer_count = defer_count + 1, error_message = ?, updated_at = ? WHERE id = ? AND status = 'dispatching'",
                    (due_at, reason, now, follow_up_id),
                ).rowcount
            )

        return await self._write("agent_follow_up_defer", _body)

    async def cancel_pending_for_root(self, root_task_id: str, *, reason: str) -> int:
        now = utc_now_iso_seconds()

        def _body(conn: sqlite3.Connection) -> int:
            return int(
                conn.execute(
                    "UPDATE agent_task_follow_ups SET status = 'canceled', error_message = ?, updated_at = ? WHERE root_task_id = ? AND status = 'scheduled'",
                    (reason, now, root_task_id),
                ).rowcount
            )

        return await self._write("agent_follow_up_cancel_for_root", _body)

    async def bring_soonest_due_now(self, root_task_id: str) -> int:
        """Make the soonest still-scheduled check of this chain due right now, so the scheduler picks it up on its next pass.

        Only that one check moves. A chain can hold several, and running them all at once would start turns that find the chain busy and wait. A check that is already past due, or already being dispatched, is left alone. Returns 1 when a check was brought forward and 0 when there was nothing to move.
        """
        now = utc_now_iso_seconds()

        def _body(conn: sqlite3.Connection) -> int:
            return int(
                conn.execute(
                    "UPDATE agent_task_follow_ups SET due_at = ?, updated_at = ? WHERE id = ("
                    "SELECT id FROM agent_task_follow_ups WHERE root_task_id = ? AND status = 'scheduled' AND due_at > ? "
                    "ORDER BY due_at ASC, id ASC LIMIT 1) AND status = 'scheduled'",
                    (now, now, root_task_id, now),
                ).rowcount
            )

        return await self._write("agent_follow_up_bring_due_now", _body)

    async def recover_interrupted_dispatches(self) -> int:
        """Return rows a previous process claimed but never finished to ``scheduled``."""
        now = utc_now_iso_seconds()

        def _body(conn: sqlite3.Connection) -> int:
            return int(
                conn.execute(
                    "UPDATE agent_task_follow_ups SET status = 'scheduled', updated_at = ? WHERE status = 'dispatching'",
                    (now,),
                ).rowcount
            )

        return await self._write("agent_follow_up_recover", _body)


__all__ = [
    "AgentTaskFollowUpRepository",
    "FollowUpLimitExceeded",
    "MAX_PENDING_FOLLOW_UPS_PER_ROOT",
    "MAX_CONSECUTIVE_FOLLOW_UPS_WITHOUT_USER",
    "utc_now_iso",
]
