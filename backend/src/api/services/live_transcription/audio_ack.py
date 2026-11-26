"""Tells a native client how much of its audio the backend has recorded, so the client can drop what is safe and replay the rest after a reconnect.

The count is per socket: it starts at zero on every connection and covers only audio bytes, not the text controls.
A client opts in with ``audio_ack=true`` on the WebSocket URL, because other clients of the same socket would treat an unknown message as a transcript update.
"""

from __future__ import annotations

import logging
import time
from typing import Any, Awaitable, Callable, Dict

logger = logging.getLogger(__name__)

AUDIO_ACK_TYPE = "audio_ack"
AUDIO_ACK_INTERVAL_SECONDS = 1.0

SendJson = Callable[[Dict[str, Any]], Awaitable[None]]


def audio_ack_requested(params: Any) -> bool:
    """True when the connection's query string asks for acknowledgments."""
    return str(params.get("audio_ack") or "").lower() == "true"


class AudioAcknowledger:
    """Sends at most one acknowledgment per interval, and only when the durable count has moved."""

    def __init__(
        self,
        session: Any,
        send_json: SendJson,
        *,
        interval_seconds: float = AUDIO_ACK_INTERVAL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._session = session
        self._send_json = send_json
        self._interval_seconds = interval_seconds
        self._clock = clock
        self._last_sent_at: float | None = None
        self._last_bytes = 0

    async def maybe_send(self) -> bool:
        """Send an acknowledgment if one is due. Returns whether one was sent; a closed socket is not an error here."""
        now = self._clock()
        if self._last_sent_at is not None and now - self._last_sent_at < self._interval_seconds:
            return False
        durable = int(self._session.durable_audio_bytes)
        if durable == self._last_bytes:
            return False
        try:
            await self._send_json({"type": AUDIO_ACK_TYPE, "bytes_received": durable})
        except Exception as error:
            logger.debug("Audio acknowledgment was not delivered: %s", error)
            return False
        self._last_sent_at = now
        self._last_bytes = durable
        return True
