"""Archives voice-originated ad-hoc task chains once they are finished and a day old."""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from .settings_store import VoiceStateStore

logger = logging.getLogger(__name__)

EPHEMERAL_ARCHIVE_AFTER = timedelta(hours=24)
TERMINAL_STATUSES = frozenset({"completed", "failed", "canceled"})


async def sweep_ephemeral_tasks(state_store: VoiceStateStore, knowledge_service: Any, now: datetime | None = None) -> int:
    """Archive every recorded ephemeral chain that is terminal and older than 24 hours. Returns the number archived.

    Ids whose task no longer exists, or that archived successfully, are forgotten. A chain that is still running ("active") is kept for the next sweep.
    """
    current = now or datetime.now(timezone.utc)
    state = state_store.load()
    forget: list[str] = []
    archived = 0
    for task_id, recorded in list(state.ephemeral_task_ids.items()):
        try:
            recorded_at = datetime.fromisoformat(recorded)
        except ValueError:
            forget.append(task_id)
            continue
        if current - recorded_at < EPHEMERAL_ARCHIVE_AFTER:
            continue
        task = await knowledge_service.get_agent_task(task_id)
        if task is None:
            forget.append(task_id)
            continue
        if str(getattr(task, "status", "")).lower() not in TERMINAL_STATUSES:
            continue
        outcome = await knowledge_service.agent_task_service.archive_agent_task_chain(task_id)
        if outcome == "ok":
            archived += 1
            forget.append(task_id)
        elif outcome == "not_found":
            forget.append(task_id)
        else:
            logger.info("Ephemeral voice task %s is still active; keeping it for the next sweep", task_id)
    if forget:
        state_store.forget_ephemeral(forget)
    return archived
