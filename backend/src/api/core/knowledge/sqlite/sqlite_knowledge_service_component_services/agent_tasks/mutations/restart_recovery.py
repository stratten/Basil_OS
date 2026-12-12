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
            SELECT id, status, result_data
            FROM agent_tasks
            WHERE status IN ({placeholders})
               OR (
                   status IN ('awaiting_user_input', 'paused')
                   AND (updated_at IS NULL OR julianday(updated_at) < julianday('now', ?))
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
                    EXPIRED_AWAITING_USER_INPUT_ERROR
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
