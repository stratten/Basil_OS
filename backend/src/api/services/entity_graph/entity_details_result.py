"""The latest result of an agent task, in full, for the inspector.

The list rows and the graph node carry only a 160-character preview that is flattened to one line. The inspector shows the real text, so this reads it from the task's turns. It uses the same field precedence as the preview (`extract_result_text` in `root_summary.py`), so the two can never disagree about what a turn's result is.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from api.core.json_helpers import json_loads_or_empty
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations.root_summary import (
    extract_result_text,
)

# The longest result text sent to the inspector. A result can be a whole report, and the inspector is a sidebar, so a longer one is cut and says so; the full text stays in the task window.
LATEST_RESULT_MAX_CHARS = 20000


def _iso_or_none(value: Any) -> Optional[str]:
    text = str(value or "").strip()
    return text or None


def latest_task_result(conn: Any, root_task_id: str) -> Optional[Dict[str, Any]]:
    """The newest turn of the chain that has result text, or None when no turn has produced any.

    Only the small columns of every turn are read up front. A turn's `result_data` can be very large, so it is read one turn at a time, newest first, and the walk stops at the first turn that has text.
    """
    turns: List[Any] = conn.execute(
        """
        SELECT id, timestamp, status
        FROM agent_tasks
        WHERE root_task_id = ? OR (root_task_id IS NULL AND id = ?)
        ORDER BY chain_sequence_number ASC, timestamp ASC, id ASC
        """,
        (root_task_id, root_task_id),
    ).fetchall()
    for index in range(len(turns) - 1, -1, -1):
        turn = turns[index]
        row = conn.execute("SELECT result_data FROM agent_tasks WHERE id = ?", (turn["id"],)).fetchone()
        text = extract_result_text(json_loads_or_empty(row["result_data"] if row else None))
        if text is None:
            continue
        text = text.strip()
        truncated = len(text) > LATEST_RESULT_MAX_CHARS
        if truncated:
            text = text[:LATEST_RESULT_MAX_CHARS].rstrip()
        return {
            "text": text,
            "truncated": truncated,
            "turn_id": str(turn["id"]),
            "turn_number": index + 1,
            "turn_count": len(turns),
            "is_latest_turn": index == len(turns) - 1,
            "status": _iso_or_none(turn["status"]),
            "timestamp": _iso_or_none(turn["timestamp"]),
        }
    return None
