"""Agent task delete mutation operations."""

import logging
import sqlite3
from typing import Callable

from ...infrastructure.connection import run_write_transaction_async
from .root_summary import recompute_root_summary

logger = logging.getLogger(__name__)


def _remove_graph_entities_of_chain(conn: sqlite3.Connection, agent_task_ids: list, owned_sessions_sql: str) -> int:
    """Remove the Pensieve nodes that mirror a deleted chain: its task node and the nodes of its checklist items.

    Deleting only the task rows left those nodes on the map, pointing at records that no longer exist. This runs inside the delete transaction, before the checklist items are removed, so the item ids can still be read. A database without the graph tables has nothing to remove.
    """
    has_graph = conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'graph_entities'").fetchone()
    if has_graph is None:
        return 0
    placeholders = ",".join("?" * len(agent_task_ids))
    entity_ids = {
        row[0]
        for row in conn.execute(
            f"SELECT id FROM graph_entities WHERE source_table = 'agent_tasks' AND source_record_id IN ({placeholders})",
            agent_task_ids,
        ).fetchall()
    }
    if owned_sessions_sql:
        entity_ids.update(
            row[0]
            for row in conn.execute(
                f"""
                SELECT id FROM graph_entities
                WHERE source_table = 'agent_checklist_items'
                  AND source_record_id IN (SELECT id FROM agent_checklist_items WHERE session_id IN ({owned_sessions_sql}))
                """,
                agent_task_ids,
            ).fetchall()
        )
    if not entity_ids:
        return 0
    ids = sorted(entity_ids)
    marks = ",".join("?" * len(ids))
    for table, column in (
        ("graph_edges", "from_entity_id"),
        ("graph_edges", "to_entity_id"),
        ("entity_aliases", "entity_id"),
        ("entity_attributes", "entity_id"),
        ("entity_work_state", "entity_id"),
    ):
        exists = conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)).fetchone()
        if exists is not None:
            conn.execute(f"DELETE FROM {table} WHERE {column} IN ({marks})", ids)
    conn.execute(f"DELETE FROM graph_entities WHERE id IN ({marks})", ids)
    return len(ids)


async def delete_agent_task(
    db_path: str,
    agent_task_id: str,
    cascade: bool = True,
) -> bool:
    """Delete a agent_task by ID."""

    def _body(conn: sqlite3.Connection) -> bool:
        if cascade:
            cursor = conn.execute(
                """
                SELECT id
                FROM agent_tasks
                WHERE id = ?
                   OR root_task_id = (
                        SELECT COALESCE(root_task_id, id)
                        FROM agent_tasks
                        WHERE id = ?
                   )
                """,
                (agent_task_id, agent_task_id),
            )
            agent_task_ids = [row["id"] for row in cursor.fetchall()]
        else:
            cursor = conn.execute(
                "SELECT id FROM agent_tasks WHERE id = ?",
                (agent_task_id,),
            )
            agent_task_ids = [row["id"] for row in cursor.fetchall()]

        if not agent_task_ids:
            return False

        placeholders = ",".join("?" * len(agent_task_ids))
        impacted_roots = set()
        root_cursor = conn.execute(
            f"""
            SELECT DISTINCT COALESCE(root_task_id, id) AS root_id
            FROM agent_tasks
            WHERE id IN ({placeholders})
            """,
            agent_task_ids,
        )
        impacted_roots.update(row["root_id"] for row in root_cursor.fetchall() if row["root_id"])

        def table_exists(table_name: str) -> bool:
            table_cursor = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
                (table_name,),
            )
            return table_cursor.fetchone() is not None

        if table_exists("mcp_call_log"):
            conn.execute(
                f"DELETE FROM mcp_call_log WHERE agent_task_id IN ({placeholders})",
                agent_task_ids,
            )

        if table_exists("scheduled_agent_task_runs"):
            conn.execute(
                f"DELETE FROM scheduled_agent_task_runs WHERE agent_task_id IN ({placeholders})",
                agent_task_ids,
            )

        if table_exists("agent_conversation_threads"):
            conn.execute(
                f"DELETE FROM agent_conversation_threads WHERE agent_task_id IN ({placeholders})",
                agent_task_ids,
            )

        owned_sessions_sql = ""
        if table_exists("agent_checklists") and table_exists("agent_work_sessions"):
            owned_sessions_sql = f"SELECT id FROM agent_work_sessions WHERE root_task_id IN ({placeholders})"
        graph_nodes_removed = _remove_graph_entities_of_chain(conn, agent_task_ids, owned_sessions_sql)

        if table_exists("agent_checklists") and table_exists("agent_work_sessions"):
            # Checklist items, references, step logs, and notes can hold email content, so they leave with the chain they belong to. Captured work evidence is deliberately left alone.
            owned_sessions = f"SELECT id FROM agent_work_sessions WHERE root_task_id IN ({placeholders})"
            conn.execute(f"DELETE FROM agent_checklist_items WHERE session_id IN ({owned_sessions})", agent_task_ids)
            conn.execute(f"DELETE FROM agent_checklists WHERE session_id IN ({owned_sessions})", agent_task_ids)

        conn.execute(
            f"DELETE FROM agent_tasks WHERE id IN ({placeholders})",
            agent_task_ids,
        )

        for root_task_id in impacted_roots:
            recompute_root_summary(conn, root_task_id)

        logger.info(
            "Deleted agent_task %s and %s related task(s) (cascade=%s) and %s graph node(s)",
            agent_task_id,
            len(agent_task_ids) - 1,
            cascade,
            graph_nodes_removed,
        )
        return True

    return await run_write_transaction_async(db_path, "delete_agent_task", _body)
