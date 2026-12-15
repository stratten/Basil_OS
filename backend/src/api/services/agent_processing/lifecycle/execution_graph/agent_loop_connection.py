"""Ride out a lost network connection mid-run, and pause the run with its progress saved when it does not come back.

A run that already made model calls has real progress in its conversation. When the model cannot be reached,
failing the whole run throws that progress away. Instead the model call waits for connectivity (the wait is
excluded from the run's time budget, and extends after the Mac slept), and if the connection stays down the run
pauses like a user pause so the user can resume it, with the same model or a different one they choose.
"""

from __future__ import annotations

import asyncio
import time
from typing import Any, Awaitable, Callable, Literal, Optional
from uuid import uuid4

from api.core.logging.api_logger import api_logger

from ...shared.workflow_budget_pause import current_pausable_deadline
from ...tools.internal_basil_tools.checkpoint_tool import CheckpointRequest
from ..runtime.connection_status_events import (
    ActiveConnectionState,
    ConnectionControl,
    notify_connection_state_cleared,
    notify_connection_state_updated,
)

logger = api_logger.getChild("agent_loop_connection")

CONNECTION_WAIT_SECONDS = 180.0
# First model call of a turn rides out a short blip before switching to a local fallback or pausing.
FIRST_CALL_CONNECTION_WAIT_SECONDS = 30.0
# After the Mac slept, the network usually needs a while to rejoin Wi-Fi, renew DNS, and re-establish VPNs.
CONNECTION_WAIT_AFTER_SLEEP_SECONDS = 600.0
CONNECTION_BACKOFF_BASE_SECONDS = 2.0
CONNECTION_BACKOFF_CAP_SECONDS = 30.0
# Wall-clock time minus monotonic time grows only while the machine sleeps (monotonic time stops during sleep on macOS).
SLEEP_DRIFT_THRESHOLD_SECONDS = 30.0
CONNECTION_BUDGET_PAUSE_REASON = "model_connection_wait"
# Set in the run context when the user resumes an interrupted run with a different model.
RESUME_MODEL_SWITCH_KEY = "resume_model_switch"

ConnectionWaitOutcome = Literal["retry", "exhausted", "pause", "switch_fallback"]

CONNECTION_LOST_PROMPT = (
    "Basil lost its connection to the model, so it paused the run. Your progress so far is saved. "
    "Resume when you are back online, or choose a different model to continue with."
)

_CONNECTIVITY_MARKERS = (
    "connection",
    "network",
    "dns",
    "name resolution",
    "nodename nor servname",
    "temporary failure",
    "socket",
    "broken pipe",
    "timed out",
    "timeout",
    "unreachable",
    "offline",
    "eof occurred",
    "end of file",
)
# The service answered but is busy; a long wait for the network would not help, so these keep the short retry.
_SERVICE_BUSY_MARKERS = ("rate limit", "too many requests", "overloaded", "service unavailable", "bad gateway", "gateway timeout")
_CONNECTIVITY_TYPE_NAMES = frozenset(
    {
        "APIConnectionError",
        "APITimeoutError",
        "ConnectError",
        "ConnectTimeout",
        "ReadTimeout",
        "WriteTimeout",
        "PoolTimeout",
        "RemoteProtocolError",
        "ReadError",
        "WriteError",
        "NetworkError",
        "TimeoutException",
        "ConnectionError",
        "ConnectionResetError",
        "ConnectionRefusedError",
        "ConnectionAbortedError",
        "TimeoutError",
        "gaierror",
        "ProviderStreamIdleTimeout",
    }
)


class ConnectionLostPause(CheckpointRequest):
    """The model could not be reached for long enough that the run pauses, saved like a user pause so it can resume."""

    is_connection_loss = True

    def __init__(self, original_error: BaseException, *, model_label: str = "", waited_seconds: float = 0.0) -> None:
        super().__init__(
            {
                "checkpoint_id": f"connection_lost_{uuid4().hex}",
                "prompt": CONNECTION_LOST_PROMPT,
                "input_type": "text",
                "metadata": {"source": "connection_lost"},
            }
        )
        self.original_error = original_error
        self.model_label = model_label
        self.waited_seconds = waited_seconds
        self.basil_pending_messages: list[Any] = []


def _error_chain(error: BaseException) -> list[BaseException]:
    chain: list[BaseException] = []
    current: Optional[BaseException] = error
    while current is not None and current not in chain and len(chain) < 8:
        chain.append(current)
        current = current.__cause__ or current.__context__
    return chain


def is_connectivity_error(error: BaseException) -> bool:
    """True when the failure means the network or DNS is down (not that a reachable service is busy or rejected the call)."""
    for item in _error_chain(error):
        if type(item).__name__ in _CONNECTIVITY_TYPE_NAMES:
            return True
        text = str(item).lower()
        if any(marker in text for marker in _SERVICE_BUSY_MARKERS):
            return False
        if any(marker in text for marker in _CONNECTIVITY_MARKERS):
            return True
    return False


ConnectionNotice = Callable[[str, str], Awaitable[None]]


class ConnectionWait:
    """One run's wait for the network, shared by every model call so a long outage is judged as one outage."""

    def __init__(
        self,
        *,
        notify: Optional[ConnectionNotice] = None,
        agent_task_id: Optional[str] = None,
        model_label: str = "",
        control: Optional[ConnectionControl] = None,
        status_update: Optional[Callable[[ActiveConnectionState], Awaitable[None]]] = None,
        status_clear: Optional[Callable[[Optional[str]], Awaitable[None]]] = None,
        monotonic: Callable[[], float] = time.monotonic,
        wall_clock: Callable[[], float] = time.time,
        sleep: Callable[[float], Awaitable[Any]] = asyncio.sleep,
    ) -> None:
        self._notify = notify
        self._agent_task_id = agent_task_id
        self._model_label = model_label
        self._control = control
        self._status_update = status_update or (notify_connection_state_updated if agent_task_id else None)
        self._status_clear = status_clear or (notify_connection_state_cleared if agent_task_id else None)
        self._monotonic = monotonic
        self._wall_clock = wall_clock
        self._sleep = sleep
        self._alive_mark = (self._wall_clock(), self._monotonic())
        self._started_at: Optional[float] = None
        self._started_wall_ms: int = 0
        self._attempts = 0
        self._deadline: Optional[Any] = None

    @property
    def waiting(self) -> bool:
        return self._started_at is not None

    @property
    def control(self) -> Optional[ConnectionControl]:
        return self._control

    def waited_seconds(self) -> float:
        return 0.0 if self._started_at is None else max(0.0, self._monotonic() - self._started_at)

    def slept_since_last_success(self) -> bool:
        wall_start, monotonic_start = self._alive_mark
        drift = (self._wall_clock() - wall_start) - (self._monotonic() - monotonic_start)
        return drift > SLEEP_DRIFT_THRESHOLD_SECONDS

    def _budget_seconds(self) -> float:
        return CONNECTION_WAIT_AFTER_SLEEP_SECONDS if self.slept_since_last_success() else CONNECTION_WAIT_SECONDS

    async def _announce(self, lifecycle_state: str, title: str) -> None:
        if self._notify is None:
            return
        try:
            await self._notify(lifecycle_state, title)
        except Exception:
            logger.debug("Could not announce the connection wait", exc_info=True)

    async def _publish_status(self, state: ActiveConnectionState) -> None:
        if self._status_update is None:
            return
        try:
            await self._status_update(state)
        except Exception:
            logger.debug("Could not publish connection status", exc_info=True)

    async def publish_waiting_for_model(self, started_at_epoch_ms: int) -> None:
        if not self._agent_task_id:
            return
        await self._publish_status(
            ActiveConnectionState(
                agent_task_id=self._agent_task_id,
                state="waiting_for_model",
                model_label=self._model_label,
                started_at_epoch_ms=int(started_at_epoch_ms),
            )
        )

    async def clear_live_state(self) -> None:
        if self._control is not None:
            self._control.set_interruptible(False)
        if self._status_clear is None or not self._agent_task_id:
            return
        try:
            await self._status_clear(self._agent_task_id)
        except Exception:
            logger.debug("Could not clear connection status", exc_info=True)

    def _begin_budget_pause(self) -> None:
        deadline = current_pausable_deadline()
        if deadline is not None:
            deadline.begin_pause(CONNECTION_BUDGET_PAUSE_REASON)
            self._deadline = deadline

    def _end_budget_pause(self) -> None:
        deadline, self._deadline = self._deadline, None
        if deadline is not None:
            deadline.end_pause(CONNECTION_BUDGET_PAUSE_REASON)

    async def wait_before_retry_decision(
        self,
        error: BaseException,
        *,
        budget_override: Optional[float] = None,
        fallback_model_label: Optional[str] = None,
    ) -> ConnectionWaitOutcome:
        """Wait before the next retry, honoring user intervention actions, and return the next action."""
        now = self._monotonic()
        wall_now = self._wall_clock()
        budget = float(budget_override) if budget_override is not None else self._budget_seconds()
        if self._started_at is None:
            self._started_at = now
            self._started_wall_ms = int(round(wall_now * 1000))
            self._begin_budget_pause()
            logger.warning("📡 Lost the model connection: %s", str(error)[:200])
            if fallback_model_label:
                await self._announce(
                    "in_progress",
                    f"Connection lost; retrying for {int(round(budget))}s before switching to {fallback_model_label}",
                )
            else:
                await self._announce("in_progress", "Waiting for the network to come back")
        if self._control is not None:
            pending = self._control.consume_action()
            if pending == "switch_fallback_now":
                return "switch_fallback"
            if pending in ("pause_now", "dont_switch_pause"):
                return "pause"
        remaining = budget - (now - self._started_at)
        if remaining <= 0:
            logger.error("📡 The model connection did not return within %.0fs", budget)
            return "exhausted"
        delay = min(
            CONNECTION_BACKOFF_CAP_SECONDS,
            CONNECTION_BACKOFF_BASE_SECONDS * (2 ** self._attempts),
            remaining,
        )
        self._attempts += 1
        deadline_ms = int(round((wall_now + remaining) * 1000))
        next_retry_ms = int(round((wall_now + delay) * 1000))
        if self._agent_task_id:
            await self._publish_status(
                ActiveConnectionState(
                    agent_task_id=self._agent_task_id,
                    state="reconnecting",
                    model_label=self._model_label,
                    started_at_epoch_ms=self._started_wall_ms,
                    attempt=self._attempts,
                    next_retry_at_epoch_ms=next_retry_ms,
                    deadline_at_epoch_ms=deadline_ms,
                    fallback_model_label=fallback_model_label or None,
                    reason=str(error)[:200],
                )
            )
        logger.info("📡 Retrying the model in %.1fs (waited %.0fs of %.0fs)", delay, now - self._started_at, budget)
        if self._control is not None and self._sleep is asyncio.sleep:
            self._control.set_interruptible(True)
            action = await self._control.wait_for_action(delay)
            if action == "switch_fallback_now":
                return "switch_fallback"
            if action in ("pause_now", "dont_switch_pause"):
                return "pause"
            if action == "retry_now":
                logger.info("📡 User requested an immediate connection retry")
        else:
            await self._sleep(delay)
            if self._control is not None:
                action = self._control.consume_action()
                if action == "switch_fallback_now":
                    return "switch_fallback"
                if action in ("pause_now", "dont_switch_pause"):
                    return "pause"
        if self._agent_task_id:
            await self._publish_status(
                ActiveConnectionState(
                    agent_task_id=self._agent_task_id,
                    state="reconnecting",
                    model_label=self._model_label,
                    started_at_epoch_ms=self._started_wall_ms,
                    attempt=self._attempts,
                    next_retry_at_epoch_ms=None,
                    deadline_at_epoch_ms=deadline_ms,
                    fallback_model_label=fallback_model_label or None,
                    reason=str(error)[:200],
                )
            )
        return "retry"

    async def wait_before_retry(self, error: BaseException) -> bool:
        """Sleep before the next attempt and return True, or return False once waiting longer is pointless."""
        return (await self.wait_before_retry_decision(error)) == "retry"

    async def restored(self) -> None:
        """A model call succeeded: end any outage and remember when the machine was last known to be working."""
        was_waiting = self.waiting
        waited = self.waited_seconds()
        self.close()
        await self.clear_live_state()
        self._alive_mark = (self._wall_clock(), self._monotonic())
        if was_waiting:
            logger.info("📡 The model connection returned after %.0fs", waited)
            await self._announce("completed", "Network connection restored")

    async def gave_up(self, *, title: Optional[str] = None) -> None:
        self.close()
        await self.clear_live_state()
        await self._announce("failed", title or "Network connection lost; the run is paused")

    def close(self) -> None:
        """End the outage bookkeeping and the budget pause. Safe to call repeatedly, including on cancellation."""
        self._started_at = None
        self._started_wall_ms = 0
        self._attempts = 0
        if self._control is not None:
            self._control.set_interruptible(False)
        self._end_budget_pause()
