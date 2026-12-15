"""Tell connected UIs when a running Agent Task is waiting on a silent model or reconnecting, and let the user intervene."""

from __future__ import annotations

import asyncio
import logging
import threading
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Literal, Optional

logger = logging.getLogger(__name__)

CONNECTION_STATE_UPDATED_EVENT = "agent_connection_state_updated"
CONNECTION_STATE_CLEARED_EVENT = "agent_connection_state_cleared"

ConnectionStateKind = Literal["waiting_for_model", "reconnecting"]
ConnectionAction = Literal["retry_now", "pause_now", "switch_fallback_now", "dont_switch_pause"]
VALID_CONNECTION_ACTIONS = frozenset({"retry_now", "pause_now", "switch_fallback_now", "dont_switch_pause"})

# Drop a state whose process was torn down before clearing it once it has gone untouched for this long past its deadline.
STALE_STATE_GRACE_SECONDS = 300.0


@dataclass(frozen=True)
class ActiveConnectionState:
    """Live model-silence or reconnection status for one running Agent Task."""

    agent_task_id: str
    state: ConnectionStateKind
    model_label: str
    started_at_epoch_ms: int
    attempt: int = 0
    next_retry_at_epoch_ms: Optional[int] = None
    deadline_at_epoch_ms: Optional[int] = None
    fallback_model_label: Optional[str] = None
    reason: str = ""

    def to_payload(self) -> Dict[str, Any]:
        return {
            "agent_task_id": self.agent_task_id,
            "state": self.state,
            "model_label": self.model_label,
            "started_at_epoch_ms": self.started_at_epoch_ms,
            "attempt": self.attempt,
            "next_retry_at_epoch_ms": self.next_retry_at_epoch_ms,
            "deadline_at_epoch_ms": self.deadline_at_epoch_ms,
            "fallback_model_label": self.fallback_model_label,
            "reason": self.reason,
        }


class ConnectionControl:
    """Cooperative wake-up channel letting a user retry, pause, or switch models while a run is stalled or reconnecting."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._event: Optional[asyncio.Event] = None
        self._action: Optional[ConnectionAction] = None
        self._interruptible = False

    def _ensure_event(self) -> asyncio.Event:
        loop = asyncio.get_running_loop()
        with self._lock:
            if self._event is None or self._loop is not loop:
                self._loop = loop
                self._event = asyncio.Event()
                if self._action is not None:
                    self._event.set()
            return self._event

    def set_interruptible(self, interruptible: bool) -> None:
        with self._lock:
            self._interruptible = interruptible
            if not interruptible:
                self._action = None
                if self._event is not None:
                    self._event.clear()

    def is_interruptible(self) -> bool:
        with self._lock:
            return self._interruptible

    def trigger(self, action: ConnectionAction) -> bool:
        with self._lock:
            if not self._interruptible:
                return False
            self._action = action
            loop = self._loop
            event = self._event
        if event is not None:
            if loop is not None and loop.is_running():
                loop.call_soon_threadsafe(event.set)
            else:
                event.set()
        return True

    def peek_action(self) -> Optional[ConnectionAction]:
        with self._lock:
            return self._action

    def consume_action(self) -> Optional[ConnectionAction]:
        with self._lock:
            action = self._action
            self._action = None
            if self._event is not None:
                self._event.clear()
            return action

    async def wait_for_action(self, timeout_seconds: float) -> Optional[ConnectionAction]:
        """Sleep up to ``timeout_seconds`` or return early as soon as the user triggers an action."""
        existing = self.consume_action()
        if existing is not None:
            return existing
        event = self._ensure_event()
        if timeout_seconds <= 0:
            return self.consume_action()
        try:
            await asyncio.wait_for(event.wait(), timeout=timeout_seconds)
        except asyncio.TimeoutError:
            return None
        return self.consume_action()


_registry_lock = threading.Lock()
_active_states: Dict[str, ActiveConnectionState] = {}
_controls: Dict[str, ConnectionControl] = {}


def register_connection_control(agent_task_id: str, control: Optional[ConnectionControl] = None) -> ConnectionControl:
    ctrl = control or ConnectionControl()
    with _registry_lock:
        _controls[agent_task_id] = ctrl
    return ctrl


def unregister_connection_control(agent_task_id: str, control: Optional[ConnectionControl] = None) -> None:
    with _registry_lock:
        existing = _controls.get(agent_task_id)
        if existing is None:
            return
        if control is None or existing is control:
            del _controls[agent_task_id]


def trigger_connection_action(agent_task_id: str, action: ConnectionAction) -> bool:
    with _registry_lock:
        control = _controls.get(agent_task_id)
    if control is None:
        return False
    return control.trigger(action)


def active_connection_states() -> List[ActiveConnectionState]:
    """Current model-silence and reconnection states for clients that opened or reconnected mid-stall."""
    now_ms = time.time() * 1000.0
    grace_ms = STALE_STATE_GRACE_SECONDS * 1000.0
    with _registry_lock:
        for task_id, state in list(_active_states.items()):
            anchor_ms = float(state.deadline_at_epoch_ms or state.started_at_epoch_ms)
            if now_ms - anchor_ms > grace_ms:
                _active_states.pop(task_id, None)
        return sorted(_active_states.values(), key=lambda item: item.started_at_epoch_ms)


async def notify_connection_state_updated(state: ActiveConnectionState) -> None:
    """Record and broadcast a live model-silence or reconnection update. Never raises."""
    if not state.agent_task_id:
        return
    with _registry_lock:
        _active_states[state.agent_task_id] = state
    payload = {
        "event_type": CONNECTION_STATE_UPDATED_EVENT,
        "connection_task_id": state.agent_task_id,
        **state.to_payload(),
    }
    await _broadcast(payload, state.agent_task_id)


async def notify_connection_state_cleared(agent_task_id: Optional[str]) -> None:
    """Clear the recorded connection state and notify connected UIs. Never raises."""
    if not agent_task_id:
        return
    with _registry_lock:
        existed = _active_states.pop(agent_task_id, None) is not None
    if not existed:
        return
    await _broadcast(
        {
            "event_type": CONNECTION_STATE_CLEARED_EVENT,
            "connection_task_id": agent_task_id,
        },
        agent_task_id,
    )


async def _broadcast(payload: Dict[str, Any], agent_task_id: str) -> None:
    if not agent_task_id:
        return
    try:
        from api.services.websocket_connection_manager import broadcast_json_text

        await broadcast_json_text(payload, log=logger)
    except Exception:
        logger.debug("Could not broadcast connection state event", exc_info=True)
