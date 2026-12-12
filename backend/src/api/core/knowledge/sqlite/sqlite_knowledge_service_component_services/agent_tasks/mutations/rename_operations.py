"""Rename an agent task chain.

The title shown in the sidebar and the header lives on the chain's root row. A renamed chain is flagged ``title_is_custom`` so the generated title, which is written a few seconds after a task starts, never replaces what the person typed.
"""

import logging
import sqlite3
from typing import Literal, Optional, Tuple

from ...infrastructure.connection import run_write_transaction_async
from .root_summary import recompute_root_summary, root_task_id_for_agent_task

logger = logging.getLogger(__name__)

RenameOutcome = Literal["ok", "not_found"]

MAX_TASK_TITLE_LENGTH = 120


def normalize_task_title(raw_title: str) -> str:
    """The title with its whitespace collapsed and its length capped, or an empty string when nothing is left."""
    return " ".join(raw_title.split())[:MAX_TASK_TITLE_LENGTH].strip()


async def rename_chain_async(db_path: str, agent_task_id: str, title: str) -> Tuple[RenameOutcome, Optional[str]]:
    """Set the custom title on the root of the chain containing ``agent_task_id``.

    Returns the outcome and the root task id the title was written to, which is what other windows are told about.
    """

    def _body(conn: sqlite3.Connection) -> Tuple[RenameOutcome, Optional[str]]:
        root_task_id = root_task_id_for_agent_task(conn, agent_task_id)
        if not root_task_id:
            return "not_found", None
        cursor = conn.execute(
            "UPDATE agent_tasks SET title = ?, title_is_custom = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (title, root_task_id),
        )
        if cursor.rowcount == 0:
            return "not_found", None
        recompute_root_summary(conn, root_task_id)
        logger.info("Renamed agent task chain %s to '%s'", root_task_id, title)
        return "ok", root_task_id

    return await run_write_transaction_async(db_path, "rename_agent_task_chain", _body)
