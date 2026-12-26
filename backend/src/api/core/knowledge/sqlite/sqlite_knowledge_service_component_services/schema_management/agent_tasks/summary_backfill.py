"""Agent task summary and search-index backfill helpers."""

import logging
import sqlite3
from typing import List, Optional

from api.core.agent_task_search_text import append_search_value, build_search_document  # noqa: F401
from api.core.json_helpers import json_loads_or_empty as safe_json_loads  # noqa: F401

from ...agent_tasks.mutations.root_summary import (  # noqa: F401
    extract_result_preview,
    get_finalizer_envelope,
    get_finalizer_file_count,
    get_finalizer_preview,
)

logger = logging.getLogger(__name__)

# The result-field precedence, the 160-character preview, and the file count live in root_summary.py, which the write path uses. The backfill uses the very same functions so the two can never disagree about what a task's preview is. The old name stays for the schema manager and the tests that import it.
extract_agent_task_preview = extract_result_preview


def build_agent_task_search_document(rows: List[sqlite3.Row]) -> str:
    return build_search_document(rows)


def agent_task_summary_backfill_needed(conn: sqlite3.Connection) -> bool:
    missing_summary = conn.execute(
        """
        SELECT 1
        FROM agent_tasks
        WHERE COALESCE(root_task_id, id) = id
          AND (last_turn_timestamp IS NULL OR latest_agent_task_id IS NULL)
        LIMIT 1
        """
    ).fetchone()
    if missing_summary:
        return True

    root_count = conn.execute(
        """
        SELECT COUNT(*)
        FROM agent_tasks
        WHERE COALESCE(root_task_id, id) = id
        """
    ).fetchone()[0]
    fts_count = conn.execute(
        "SELECT COUNT(*) FROM agent_task_search_fts"
    ).fetchone()[0]
    return fts_count < root_count


def backfill_agent_task_summaries(conn: sqlite3.Connection) -> None:
    logger.info("Backfilling agent_task root summaries and search index")
    roots = conn.execute(
        """
        SELECT id
        FROM agent_tasks
        WHERE COALESCE(root_task_id, id) = id
        """
    ).fetchall()

    for root in roots:
        root_id = root["id"]
        rows = conn.execute(
            """
            SELECT *
            FROM agent_tasks
            WHERE root_task_id = ? OR (root_task_id IS NULL AND id = ?)
            ORDER BY chain_sequence_number ASC, timestamp ASC, id ASC
            """,
            (root_id, root_id)
        ).fetchall()
        if not rows:
            continue

        latest = rows[-1]
        preview: Optional[str] = None
        file_count = 0
        for row in reversed(rows):
            candidate_preview, candidate_file_count = extract_agent_task_preview(
                safe_json_loads(row["result_data"])
            )
            if preview is None and candidate_preview:
                preview = candidate_preview
            if file_count == 0 and candidate_file_count:
                file_count = candidate_file_count
            if preview is not None and file_count:
                break

        conn.execute(
            """
            UPDATE agent_tasks
            SET last_turn_timestamp = ?,
                turn_count = ?,
                follow_up_count = ?,
                result_preview = ?,
                file_count = ?,
                latest_status = ?,
                latest_agent_task_id = ?
            WHERE id = ?
            """,
            (
                latest["timestamp"],
                len(rows),
                max(len(rows) - 1, 0),
                preview,
                file_count,
                latest["status"],
                latest["id"],
                root_id,
            )
        )

        search_document = build_agent_task_search_document(rows)
        conn.execute(
            "DELETE FROM agent_task_search_fts WHERE root_task_id = ?",
            (root_id,)
        )
        conn.execute(
            "INSERT INTO agent_task_search_fts(root_task_id, content) VALUES (?, ?)",
            (root_id, search_document)
        )
