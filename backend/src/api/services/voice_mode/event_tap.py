"""Lets one voice session listen to the backend's shared event bus."""

from __future__ import annotations

import json
from typing import Any, Awaitable, Callable

EventHandler = Callable[[dict], Awaitable[None]]


class VoiceEventTap:
    """Quacks like a WebSocket for the broadcast loops: they only call send_json and send_text."""

    def __init__(self, handler: EventHandler) -> None:
        self._handler = handler

    async def send_json(self, data: Any) -> None:
        if isinstance(data, dict):
            await self._handler(data)

    async def send_text(self, data: Any) -> None:
        try:
            parsed = json.loads(data)
        except (TypeError, ValueError):
            return
        if isinstance(parsed, dict):
            await self._handler(parsed)

    def register(self) -> None:
        from api.services.websocket_connection_manager import active_connections

        active_connections.add(self)

    def unregister(self) -> None:
        from api.services.websocket_connection_manager import active_connections

        active_connections.discard(self)
