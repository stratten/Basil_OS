"""Tell connected UIs that a running Agent Task is waiting before it checks again, and when that wait ends."""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from typing import Dict, List, Optional

logger = logging.getLogger(__name__)

WAIT_STARTED_EVENT = "agent_wait_started"
WAIT_FINISHED_EVENT = "agent_wait_finished"

# A wait whose finish was never reported (the process was torn down mid-wait) is dropped from the registry once its resume time is this far in the past.
STALE_WAIT_GRACE_SECONDS = 120.0


@dataclass(frozen=True)
class ActiveWait:
    """One Agent Task that is waiting inside its running turn before it checks again."""

    agent_task_id: str
    resume_at_epoch_ms: int
    reason: str


_active_waits: Dict[str, ActiveWait] = {}


def active_waits() -> List[ActiveWait]:
    """The waits in progress right now, soonest first, for a client that connected after the start event was sent.

    Events reach only the sockets open at the time, so a window opened or reconnected mid-wait asks for this list instead of waiting for an event that already went by.
    """
    cutoff_ms = (time.time() - STALE_WAIT_GRACE_SECONDS) * 1000
    for task_id, wait in list(_active_waits.items()):
        if wait.resume_at_epoch_ms < cutoff_ms:
            _active_waits.pop(task_id, None)
    return sorted(_active_waits.values(), key=lambda wait: wait.resume_at_epoch_ms)


async def notify_wait_started(agent_task_id: Optional[str], *, resume_at_epoch_ms: int, reason: str = "") -> None:
    """Broadcast ``agent_wait_started`` with the absolute resume time so every client counts down to the same instant.

    The event carries ``wait_task_id`` instead of ``agent_task_id`` so the Agent Task store ignores it; the wait notice store listens for it directly. Never raises.
    """
    if agent_task_id:
        _active_waits[agent_task_id] = ActiveWait(agent_task_id, int(resume_at_epoch_ms), reason or "")
    await _broadcast({"event_type": WAIT_STARTED_EVENT, "wait_task_id": agent_task_id, "resume_at_epoch_ms": int(resume_at_epoch_ms), "reason": reason or ""}, agent_task_id)


async def notify_wait_finished(agent_task_id: Optional[str]) -> None:
    """Broadcast ``agent_wait_finished`` so clients drop the countdown, whether the wait elapsed or was interrupted. Never raises."""
    if agent_task_id:
        _active_waits.pop(agent_task_id, None)
    await _broadcast({"event_type": WAIT_FINISHED_EVENT, "wait_task_id": agent_task_id}, agent_task_id)


async def _broadcast(payload: dict, agent_task_id: Optional[str]) -> None:
    if not agent_task_id:
        return
    try:
        from api.services.websocket_connection_manager import broadcast_json_text

        await broadcast_json_text(payload, log=logger)
    except Exception:
        logger.debug("Could not broadcast wait event", exc_info=True)
