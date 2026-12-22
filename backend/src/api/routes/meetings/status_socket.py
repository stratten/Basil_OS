"""Shared lifecycle helper for the meeting progress-status WebSockets."""

import logging

from fastapi import WebSocket
from starlette.websockets import WebSocketState

logger = logging.getLogger(__name__)


async def close_status_socket(websocket: WebSocket) -> None:
    """Send a normal close frame after the final status message, unless either side already closed."""
    if websocket.application_state != WebSocketState.CONNECTED or websocket.client_state != WebSocketState.CONNECTED:
        return
    try:
        await websocket.close()
    except Exception:
        logger.debug("Status WebSocket was already closing", exc_info=True)
