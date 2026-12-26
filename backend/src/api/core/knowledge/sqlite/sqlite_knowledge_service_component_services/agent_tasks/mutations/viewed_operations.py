"""Record that the user has looked at an agent task chain.

The moment is a nullable ``last_viewed_at`` timestamp on the chain's root row only. A chain whose root ``updated_at`` is newer than that moment is unread, which is what the map's blue dot shows. Writing it touches nothing else on the row, so viewing a chain never counts as an update to it.
"""

import logging
import sqlite3
from typing import Literal

from ...infrastructure.connection import run_write_transaction_async
from .root_summary import root_task_id_for_agent_task

logger = logging.getLogger(__name__)

ViewedOutcome = Literal["ok", "not_found"]


def mark_chain_viewed(conn: sqlite3.Connection, agent_task_id: str) -> ViewedOutcome:
    """Stamp the chain containing ``agent_task_id`` as viewed now, on its root row."""
    root_task_id = root_task_id_for_agent_task(conn, agent_task_id)
    if not root_task_id:
        return "not_found"
    cursor = conn.execute("UPDATE agent_tasks SET last_viewed_at = CURRENT_TIMESTAMP WHERE id = ?", (root_task_id,))
    return "ok" if cursor.rowcount else "not_found"


async def mark_chain_viewed_async(db_path: str, agent_task_id: str) -> ViewedOutcome:
    """Run ``mark_chain_viewed`` in its own write transaction."""
    return await run_write_transaction_async(db_path, "mark_agent_task_chain_viewed", lambda conn: mark_chain_viewed(conn, agent_task_id))
