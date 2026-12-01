"""The events the live Voice pane receives on the shared /ws bus.

Session events (phase, line, action, question, approval, session_ended) all carry a revision from one process-wide clock, so a client can drop a stale event and notice a gap. `/voice-mode/live` returns the current state with the revision it was built at, which is how a client that connects late, reconnects or sees a gap catches up. `voice_mode_status_changed` carries no state and no revision: it only tells a client that the settings, download, enrollment or session claim changed, so it re-reads `/voice-mode/status`.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Awaitable, Callable, Optional

import anyio.from_thread

from api.services.websocket_connection_manager import broadcast_json_text

logger = logging.getLogger(__name__)

PHASES = ("idle", "hearing", "transcribing", "checking", "thinking", "working", "speaking", "error")

EVENT_PHASE = "voice_mode_phase"
EVENT_LINE = "voice_mode_line"
EVENT_ACTION = "voice_mode_action"
EVENT_QUESTION = "voice_mode_question"
EVENT_APPROVAL = "voice_mode_approval"
EVENT_SESSION_ENDED = "voice_mode_session_ended"
EVENT_STATUS_CHANGED = "voice_mode_status_changed"


class RevisionClock:
    """A counter that only goes up. One instance serves the whole process, so a new session continues where the last one stopped and a client never sees the number go backwards."""

    def __init__(self) -> None:
        self.current = 0

    def next(self) -> int:
        self.current += 1
        return self.current


REVISIONS = RevisionClock()


def phase_event(revision: int, phase: str) -> dict[str, Any]:
    return {"event_type": EVENT_PHASE, "revision": revision, "phase": phase}


def line_event(revision: int, line: dict[str, Any]) -> dict[str, Any]:
    return {"event_type": EVENT_LINE, "revision": revision, "line": dict(line)}


def action_event(revision: int, action: dict[str, Any], created: bool) -> dict[str, Any]:
    return {"event_type": EVENT_ACTION, "revision": revision, "created": created, "action": dict(action)}


def question_event(revision: int, question: Optional[str]) -> dict[str, Any]:
    return {"event_type": EVENT_QUESTION, "revision": revision, "question": question}


def approval_event(revision: int, approval: dict[str, Any], resolved: bool) -> dict[str, Any]:
    return {"event_type": EVENT_APPROVAL, "revision": revision, "resolved": resolved, "approval": dict(approval)}


def session_ended_event(revision: int, reason: str) -> dict[str, Any]:
    return {"event_type": EVENT_SESSION_ENDED, "revision": revision, "reason": reason}


def status_changed_event() -> dict[str, Any]:
    return {"event_type": EVENT_STATUS_CHANGED}


class FeedBroadcaster:
    """Sends session events to every client on the shared bus in the order they were published. A session owns one: `publish` is synchronous so the activity log can call it from anywhere, and a single task drains the queue so two events never overtake each other."""

    def __init__(self, send: Callable[[dict[str, Any]], Awaitable[Any]] = broadcast_json_text) -> None:
        self._send = send
        self._queue: Optional["asyncio.Queue[Optional[dict[str, Any]]]"] = None
        self._task: Optional[asyncio.Task] = None

    def start(self) -> None:
        if self._task is not None:
            return
        self._queue = asyncio.Queue()
        self._task = asyncio.get_running_loop().create_task(self._drain())

    def publish(self, event: dict[str, Any]) -> None:
        if self._queue is None:
            logger.debug("Voice feed event dropped before the broadcaster started: %s", event.get("event_type"))
            return
        self._queue.put_nowait(event)

    async def close(self) -> None:
        """Send everything already published, then stop."""
        if self._task is None or self._queue is None:
            return
        self._queue.put_nowait(None)
        task, self._task = self._task, None
        try:
            await asyncio.wait_for(task, timeout=2.0)
        except (asyncio.TimeoutError, asyncio.CancelledError):
            task.cancel()
        self._queue = None

    async def _drain(self) -> None:
        assert self._queue is not None
        while True:
            event = await self._queue.get()
            if event is None:
                return
            try:
                await self._send(event)
            except Exception:
                logger.warning("Voice feed event could not be broadcast", exc_info=True)


def publish_status_changed(loop: Optional[asyncio.AbstractEventLoop] = None) -> None:
    """Tell every client that something `/voice-mode/status` reports has changed. It works from the event loop, from a request handler that FastAPI runs in a worker thread, and from any other thread when the caller passes the loop. With none of those, such as in a synchronous test, there is nobody to tell."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        if loop is not None:
            loop.call_soon_threadsafe(_schedule_status_changed)
            return
        try:
            anyio.from_thread.run_sync(_schedule_status_changed)
        except Exception:
            logger.debug("Voice status change has no event loop to be sent on")
        return
    _schedule_status_changed()


def _schedule_status_changed() -> None:
    task = asyncio.get_running_loop().create_task(_send_status_changed())
    _pending_status_tasks.add(task)
    task.add_done_callback(_pending_status_tasks.discard)


_pending_status_tasks: set[asyncio.Task] = set()


async def _send_status_changed() -> None:
    try:
        await broadcast_json_text(status_changed_event(), log=logger)
    except Exception:
        logger.warning("Voice status change could not be broadcast", exc_info=True)
