"""Which agent task nodes in a graph view are unread.

A chain is unread when its root row changed after the user last viewed it, or when it was never viewed. A run that is still working is not flagged, because the running ring already says so, and the dot appears once it stops. An archived chain is not flagged.
"""

from __future__ import annotations

import sqlite3
from typing import Any, Dict, List, Set

_CHUNK = 400


def load_unread_node_ids(conn: sqlite3.Connection, nodes: List[Dict[str, Any]]) -> Set[str]:
    """The ids of the agent task nodes among ``nodes`` that have an update the user has not viewed."""
    root_to_node: Dict[str, str] = {}
    for node in nodes:
        if node.get("entity_type") != "agent_task" or node.get("source_table") != "agent_tasks" or not node.get("source_record_id"):
            continue
        if node.get("work_state") == "in_progress" and not node.get("paused"):
            continue
        root_to_node[str(node["source_record_id"])] = str(node["id"])
    unread: Set[str] = set()
    root_ids = list(root_to_node)
    for start in range(0, len(root_ids), _CHUNK):
        chunk = root_ids[start:start + _CHUNK]
        marks = ",".join("?" for _ in chunk)
        rows = conn.execute(
            f"""
            SELECT id FROM agent_tasks
            WHERE id IN ({marks})
              AND archived_at IS NULL
              AND COALESCE(datetime(updated_at), '') > COALESCE(datetime(last_viewed_at), '')
            """,
            chunk,
        ).fetchall()
        unread.update(root_to_node[str(row["id"])] for row in rows)
    return unread
