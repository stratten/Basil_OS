"""Watches every agent task's status changes and reports the ones Voice Mode should speak about."""

from __future__ import annotations

import logging
from typing import Any, Awaitable, Callable, Optional

from .task_directory import ATTENTION_STATUSES, TaskDirectory

logger = logging.getLogger(__name__)

SPOKEN_ORIGINS = frozenset({None, "conversation"})
HANDLED_EVENT_TYPES = frozenset({"created", "status_changed", "clarification_added", "updated"})
MAX_TRACKED_TASKS = 500


class TaskObserver:
    def __init__(
        self,
        knowledge_service: Any,
        directory: TaskDirectory,
        *,
        on_terminal: Callable[[str, str], Awaitable[None]],
        on_attention: Callable[[str], Awaitable[None]],
        on_attention_cleared: Callable[[str], Awaitable[None]],
        on_status: Optional[Callable[[str, str], Awaitable[None]]] = None,
    ) -> None:
        self._knowledge = knowledge_service
        self._directory = directory
        self._on_terminal = on_terminal
        self._on_attention = on_attention
        self._on_attention_cleared = on_attention_cleared
        self._on_status = on_status
        self._last_status: dict[str, str] = {}
        self._callback = self.handle_event

    def start(self) -> None:
        self._knowledge.register_agent_task_callback(self._callback)

    def stop(self) -> None:
        self._knowledge.unregister_agent_task_callback(self._callback)

    async def handle_event(self, event: Any) -> None:
        try:
            await self._handle(event)
        except Exception:
            logger.warning("Voice task observer failed on an event", exc_info=True)

    async def _handle(self, event: Any) -> None:
        if getattr(event, "event_type", None) not in HANDLED_EVENT_TYPES:
            return
        task_id = getattr(event, "agent_task_id", None)
        data = getattr(event, "agent_task_data", None)
        status = getattr(event, "new_status", None)
        if (not isinstance(status, str) or not status.strip()) and isinstance(data, dict):
            status = data.get("status")
        if not isinstance(task_id, str) or not task_id.strip() or not isinstance(status, str) or not status.strip():
            return
        status = status.strip().lower()
        prior = self._last_status.get(task_id)
        if status == prior:
            return
        self._last_status[task_id] = status
        if self._on_status is not None:
            await self._on_status(task_id, status)
        if len(self._last_status) > MAX_TRACKED_TASKS:
            for stale in list(self._last_status)[: len(self._last_status) - MAX_TRACKED_TASKS]:
                self._last_status.pop(stale, None)
        if prior in ATTENTION_STATUSES and status not in ATTENTION_STATUSES and status != "canceled":
            await self._on_attention_cleared(task_id)
        if status == "canceled":
            await self._on_attention_cleared(task_id)
            return
        if status in ATTENTION_STATUSES or status in ("completed", "failed"):
            origin = data.get("origin_type") if isinstance(data, dict) and "origin_type" in data else await self._origin_of(task_id)
            if origin not in SPOKEN_ORIGINS:
                return
            if status in ATTENTION_STATUSES:
                await self._on_attention(task_id)
            else:
                await self._on_terminal(task_id, status)

    async def _origin_of(self, task_id: str) -> Any:
        task = await self._directory.get(task_id)
        return getattr(task, "origin_type", None) if task is not None else "unknown"
