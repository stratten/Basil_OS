"""Tell connected UIs that Agent Tasks were archived, unarchived or deleted by something other than the UI itself, such as an agent."""

from __future__ import annotations

import logging
from typing import Iterable, Sequence

logger = logging.getLogger(__name__)

AGENT_TASKS_CHANGED_EVENT = "agent_tasks_changed"
CHANGE_ACTIONS: Sequence[str] = ("archive", "unarchive", "delete")


def _distinct(values: Iterable[str]) -> list[str]:
    return sorted({str(item).strip() for item in values if str(item or "").strip()})


async def notify_agent_tasks_changed(action: str, root_task_ids: Iterable[str], task_ids: Iterable[str]) -> None:
    """Broadcast one ``agent_tasks_changed`` event naming the chains and every task in them.

    The event carries no ``agent_task_id``, so the Agent Task store ignores it, and the sidebar only removes or moves the named rows and reloads its list. Never raises.
    """
    if action not in CHANGE_ACTIONS:
        logger.warning("Ignoring an unknown task list change %r", action)
        return
    roots = _distinct(root_task_ids)
    tasks = _distinct(task_ids)
    if not roots and not tasks:
        return
    try:
        from api.services.websocket_connection_manager import broadcast_json_text

        await broadcast_json_text(
            {"event_type": AGENT_TASKS_CHANGED_EVENT, "action": action, "root_task_ids": roots, "task_ids": tasks},
            log=logger,
        )
    except Exception:
        logger.exception("Could not announce %s of %d task chain(s)", action, len(roots))
