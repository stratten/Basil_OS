"""Builds the history of earlier turns that a follow-up task runs with.

A follow-up no longer stores a copy of every earlier turn in its own ``accumulated_artifacts`` (see ``api.core.agent_task_chain_history`` for why). The history is built here from the chain's rows when the task runs.
"""

from __future__ import annotations

from typing import Any, Dict, Optional

from api.core.agent_task_chain_history import (
    CHAIN_HISTORY_KEY,
    chain_agent_task_artifact,
    chain_agent_task_artifacts,
    turns_before,
)

__all__ = [
    "CHAIN_HISTORY_KEY",
    "chain_agent_task_artifact",
    "chain_agent_task_artifacts",
    "turns_before",
    "with_chain_history",
]


async def with_chain_history(db_service: Any, task: Any, artifacts: Dict[str, Any]) -> Dict[str, Any]:
    """``artifacts`` with the chain history a follow-up needs to run, built from the chain's rows.

    A task that is not a follow-up has no history. A row written before the copy was removed still holds it, and that copy is used as it is, so old and new rows behave the same. The stored dictionary is never changed.
    """
    if CHAIN_HISTORY_KEY in artifacts:
        return artifacts
    if not getattr(task, "previous_task_id", None):
        return artifacts
    root_task_id: Optional[str] = getattr(task, "root_task_id", None) or task.previous_task_id
    # Only each turn's own text and result are used, so the slim read avoids loading and parsing the old stored copies.
    read_chain = getattr(db_service, "get_agent_task_chain_for_detail", None) or db_service.get_agent_task_chain
    chain = await read_chain(root_task_id)
    earlier = turns_before(chain or [], task)
    if not earlier:
        return artifacts
    return {**artifacts, CHAIN_HISTORY_KEY: chain_agent_task_artifacts(earlier)}
