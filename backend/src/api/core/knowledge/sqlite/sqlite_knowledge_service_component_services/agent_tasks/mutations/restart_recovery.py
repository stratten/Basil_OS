"""Agent task restart recovery mutation operations."""

import asyncio
import json
import logging
import sqlite3
from datetime import datetime

from ...infrastructure.connection import run_read_transaction, run_write_transaction_async
from .root_summary import recompute_root_summary, root_task_id_for_agent_task

logger = logging.getLogger(__name__)


AWAITING_USER_INPUT_RESTART_RETENTION_DAYS = 7
EXPIRED_AWAITING_USER_INPUT_ERROR = (
    "Task expired: Basil restarted after this question had waited more than "
    f"{AWAITING_USER_INPUT_RESTART_RETENTION_DAYS} days for an answer"
)
EXPIRED_PAUSED_ERROR = (
    "Task expired: Basil restarted after this task had been paused for more than "
    f"{AWAITING_USER_INPUT_RESTART_RETENTION_DAYS} days"
)


STALE_INTERACTION_WRITE_BATCH_SIZE = 25


def find_stale_waiting_interactions(conn: sqlite3.Connection) -> list[tuple[str, str, str, int]]:
    """Find finished tasks whose timeline still has a waiting user interaction.

    A finished task can never receive the answer, so a lingering waiting entry (for example from a run canceled while it waited, before the cancel path recorded the resolution) would show a question nobody can answer.
    Returns ``(task_id, original_timeline_json, closed_timeline_json, closed_count)`` for each task that needs a change.
    This only reads, so it holds no write lock while it scans every finished task's timeline.
    The word ``waiting`` must appear in a timeline that has a waiting interaction, so the second ``LIKE`` skips parsing almost every row.
    """
    from api.services.agent_processing.lifecycle.runtime.user_interaction_timeline import (
        close_waiting_interactions_in_timeline,
    )

    rows = conn.execute(
        """
        SELECT id, execution_timeline
        FROM agent_tasks
        WHERE status IN ('completed', 'failed', 'canceled')
          AND execution_timeline LIKE '%user_interaction%'
          AND execution_timeline LIKE '%waiting%'
        """
    ).fetchall()
    changes: list[tuple[str, str, str, int]] = []
    for row in rows:
        original = row["execution_timeline"] or "[]"
        try:
            timeline = json.loads(original)
        except Exception:
            continue
        if not isinstance(timeline, list):
            continue
        updated, closed = close_waiting_interactions_in_timeline(timeline)
        if closed:
            changes.append((row["id"], original, json.dumps(updated), closed))
    return changes


def apply_stale_interaction_changes(
    conn: sqlite3.Connection,
    changes: list[tuple[str, str, str, int]],
) -> int:
    """Write the closed timelines, skipping any task whose timeline changed since it was read. Returns how many interactions were closed."""
    closed_total = 0
    for task_id, original, updated, closed in changes:
        cursor = conn.execute(
            """
            UPDATE agent_tasks
            SET execution_timeline = ?
            WHERE id = ?
              AND execution_timeline = ?
              AND status IN ('completed', 'failed', 'canceled')
            """,
            (updated, task_id, original),
        )
        if cursor.rowcount:
            closed_total += closed
    return closed_total


def close_waiting_interactions_for_task(conn: sqlite3.Connection, agent_task_id: str) -> int:
    """Close the waiting interactions on one task the restart just marked failed, so it never shows a question nobody can answer. One row, so it is cheap inside the recovery transaction."""
    from api.services.agent_processing.lifecycle.runtime.user_interaction_timeline import (
        close_waiting_interactions_in_timeline,
    )

    row = conn.execute("SELECT execution_timeline FROM agent_tasks WHERE id = ?", (agent_task_id,)).fetchone()
    if row is None or not row["execution_timeline"]:
        return 0
    try:
        timeline = json.loads(row["execution_timeline"])
    except Exception:
        return 0
    if not isinstance(timeline, list):
        return 0
    updated, closed = close_waiting_interactions_in_timeline(timeline)
    if closed:
        conn.execute(
            "UPDATE agent_tasks SET execution_timeline = ? WHERE id = ?",
            (json.dumps(updated), agent_task_id),
        )
    return closed


async def close_stale_waiting_interactions(db_path: str) -> int:
    """Close the waiting interactions left on finished tasks, without holding the write lock while scanning.

    The scan reads on a worker thread, then the changes are written in small transactions that each re-check the timeline they replace, so a task that changed in between is left for the next launch.
    This was part of ``mark_interrupted_active_agent_tasks``, where the scan held the single write lock for as long as it took to read every finished task's timeline.
    """
    changes = await asyncio.to_thread(run_read_transaction, db_path, find_stale_waiting_interactions)
    closed_total = 0
    for start in range(0, len(changes), STALE_INTERACTION_WRITE_BATCH_SIZE):
        batch = changes[start : start + STALE_INTERACTION_WRITE_BATCH_SIZE]
        closed_total += await run_write_transaction_async(
            db_path,
            "close_stale_waiting_interactions",
            lambda conn, batch=batch: apply_stale_interaction_changes(conn, batch),
        )
    return closed_total


async def mark_interrupted_active_agent_tasks(db_path: str) -> int:
    """Mark active task rows as failed after a backend restart.

    A task paused on a question for the user resumes from its durable checkpoint, so it survives a restart unless it has waited longer than the retention window.
    """
    interrupted_statuses = ("routing", "processing", "capturing")

    def _body(conn: sqlite3.Connection) -> int:
        placeholders = ",".join("?" * len(interrupted_statuses))
        cursor = conn.execute(
            f"""
            SELECT
                t.id,
                t.status,
                t.result_data,
                CASE
                    WHEN t.status IN ('awaiting_user_input', 'paused')
                     AND EXISTS (
                         SELECT 1
                         FROM agent_tasks root
                         WHERE root.id = COALESCE(t.root_task_id, t.id)
                           AND root.latest_agent_task_id IS NOT NULL
                           AND root.latest_agent_task_id != t.id
                     )
                    THEN 1
                    ELSE 0
                END AS is_superseded
            FROM agent_tasks t
            WHERE t.status IN ({placeholders})
               OR (
                   t.status IN ('awaiting_user_input', 'paused')
                   AND (
                       t.updated_at IS NULL
                       OR julianday(t.updated_at) < julianday('now', ?)
                       OR EXISTS (
                           SELECT 1
                           FROM agent_tasks root
                           WHERE root.id = COALESCE(t.root_task_id, t.id)
                             AND root.latest_agent_task_id IS NOT NULL
                             AND root.latest_agent_task_id != t.id
                       )
                   )
               )
            """,
            (*interrupted_statuses, f"-{AWAITING_USER_INPUT_RESTART_RETENTION_DAYS} days"),
        )
        rows = cursor.fetchall()
        interrupted_at = datetime.now().isoformat()
        impacted_roots = set()
        interrupted_task_ids: list[str] = []

        for row in rows:
            interrupted_task_ids.append(row["id"])
            try:
                result_data = json.loads(row["result_data"]) if row["result_data"] else {}
            except Exception:
                result_data = {}

            result_data["failure_info"] = {
                "success": False,
                "error": (
                    "Task superseded by a newer turn in the chain"
                    if row["is_superseded"]
                    else EXPIRED_AWAITING_USER_INPUT_ERROR
                    if row["status"] == "awaiting_user_input"
                    else EXPIRED_PAUSED_ERROR
                    if row["status"] == "paused"
                    else "Task interrupted by application restart"
                ),
                "previous_status": row["status"],
                "interrupted_at": interrupted_at,
            }

            conn.execute(
                """
                UPDATE agent_tasks
                SET status = 'failed',
                    result_data = ?,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
                """,
                (json.dumps(result_data), row["id"]),
            )
            close_waiting_interactions_for_task(conn, row["id"])
            root_task_id = root_task_id_for_agent_task(conn, row["id"])
            if root_task_id:
                impacted_roots.add(root_task_id)

        if interrupted_task_ids:
            cancel_placeholders = ",".join("?" * len(interrupted_task_ids))
            conn.execute(
                f"""
                UPDATE execution_approvals
                SET status = 'canceled',
                    updated_at = ?,
                    resolved_at = ?,
                    revision = revision + 1
                WHERE status = 'pending' AND agent_task_id IN ({cancel_placeholders})
                """,
                (interrupted_at, interrupted_at, *interrupted_task_ids),
            )

        # Pending approvals only have live waiters inside the process that created them, so after a restart any approval owned by a terminal or paused task can never be answered.
        orphan_cursor = conn.execute(
            """
            UPDATE execution_approvals
            SET status = 'canceled',
                updated_at = ?,
                resolved_at = ?,
                revision = revision + 1
            WHERE status = 'pending'
              AND agent_task_id IN (
                  SELECT id FROM agent_tasks WHERE status IN ('completed', 'failed', 'canceled', 'awaiting_user_input', 'paused')
              )
            """,
            (interrupted_at, interrupted_at),
        )
        if orphan_cursor.rowcount:
            logger.info("Canceled %s orphaned pending execution approval(s) on startup", orphan_cursor.rowcount)

        for root_task_id in impacted_roots:
            recompute_root_summary(conn, root_task_id)

        if rows:
            logger.info("Marked %s active agent_task(s) as interrupted on startup", len(rows))
        return len(rows)

    return await run_write_transaction_async(
        db_path,
        "mark_interrupted_active_agent_tasks",
        _body,
    )


def _settle_pending_verification_in_result_data(result_data: dict) -> bool:
    """Resolve any orphaned verification_status='pending' flags inside result_data. Returns True if anything changed."""
    changed = False

    def _settle_payload(payload: object) -> None:
        nonlocal changed
        if isinstance(payload, dict) and str(payload.get("verification_status") or "").strip().lower() == "pending":
            payload["verification_status"] = "resolved"
            changed = True

    def _settle_envelope(envelope: object) -> None:
        if not isinstance(envelope, dict):
            return
        _settle_payload(envelope.get("result_payload"))

    for key in ("finalizer_result", "final_envelope"):
        _settle_envelope(result_data.get(key))
    _settle_payload(result_data.get("result_payload"))

    nested = result_data.get("data")
    if isinstance(nested, dict):
        for key in ("finalizer_result", "final_envelope"):
            _settle_envelope(nested.get(key))
        _settle_payload(nested.get("result_payload"))

    return changed


def find_orphaned_pending_verifications(conn: sqlite3.Connection) -> list[tuple[str, str, str]]:
    """Find finished tasks whose stored result_data still carries verification_status='pending' with no in-flight verifier."""
    from api.services.agent_processing.lifecycle.execution_graph.async_finalizer import (
        is_verification_in_flight,
    )

    rows = conn.execute(
        """
        SELECT id, result_data
        FROM agent_tasks
        WHERE status IN ('completed', 'failed', 'canceled')
          AND result_data LIKE '%verification_status%'
          AND result_data LIKE '%pending%'
        """
    ).fetchall()
    changes: list[tuple[str, str, str]] = []
    for row in rows:
        task_id = row["id"]
        if is_verification_in_flight(task_id):
            continue
        original = row["result_data"] or ""
        try:
            parsed = json.loads(original)
        except Exception:
            continue
        if not isinstance(parsed, dict):
            continue
        if _settle_pending_verification_in_result_data(parsed):
            changes.append((task_id, original, json.dumps(parsed)))
    return changes


def apply_orphaned_pending_verification_changes(
    conn: sqlite3.Connection,
    changes: list[tuple[str, str, str]],
) -> int:
    """Write settled result_data rows, skipping any row modified since it was scanned."""
    settled_total = 0
    for task_id, original, updated in changes:
        cursor = conn.execute(
            """
            UPDATE agent_tasks
            SET result_data = ?
            WHERE id = ?
              AND result_data = ?
              AND status IN ('completed', 'failed', 'canceled')
            """,
            (updated, task_id, original),
        )
        if cursor.rowcount:
            settled_total += 1
    return settled_total


async def settle_orphaned_pending_verifications(db_path: str) -> int:
    """Settle orphaned verification_status='pending' flags left behind by prior server runs without holding the write lock during the scan."""
    changes = await asyncio.to_thread(run_read_transaction, db_path, find_orphaned_pending_verifications)
    settled_total = 0
    for start in range(0, len(changes), STALE_INTERACTION_WRITE_BATCH_SIZE):
        batch = changes[start : start + STALE_INTERACTION_WRITE_BATCH_SIZE]
        settled_total += await run_write_transaction_async(
            db_path,
            "settle_orphaned_pending_verifications",
            lambda conn, batch=batch: apply_orphaned_pending_verification_changes(conn, batch),
        )
    return settled_total
