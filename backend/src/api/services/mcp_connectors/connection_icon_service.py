"""A connection's own icon: the one the person chose in Settings, or the one they approved when the agent offered it.

Basil ships no icon for a service it has no official connector for. When a person wants one, they point at an image (or the agent finds one for them) and it is fetched here, on their machine, at their request. The checks are the ones every server-advertised icon goes through in ``server_icon``: https only, public hosts only, no redirects, a hard size cap, and the bytes must really be a PNG, JPEG, GIF, WebP or a script-free SVG. The result is stored on the connection record as ``custom_icon_data_url``, a field a tool refresh never touches.

Nothing here knows any brand. The same code serves a mail service, a chat service or an open-source program the person set up themselves.
"""

from __future__ import annotations

import logging
from typing import Any, Optional

from api.core.models.preferences import MCPConnectionRecord

from .server_icon import MAX_ICON_BYTES, resolve_icon_source

logger = logging.getLogger(__name__)

MAX_ADDRESS_LENGTH = 2048
"""Longest https address accepted."""

MAX_INLINE_IMAGE_LENGTH = 72 * 1024
"""Longest inline ``data:image/...`` text accepted: a 48 KiB image as base64 plus its header."""


class ConnectionIconError(ValueError):
    """The icon could not be used. The message is plain language that can be shown to the person or told to the agent."""


class ConnectionIconNotFoundError(ConnectionIconError):
    """There is no connection with that id."""


def check_icon_source(source: Any) -> str:
    """The icon address with surrounding space removed. Raises ConnectionIconError for anything that is not an https address or an inline image."""
    if not isinstance(source, str) or not source.strip():
        raise ConnectionIconError("An icon address is required: an https address that points at an image.")
    cleaned = source.strip()
    lowered = cleaned.lower()
    if lowered.startswith("data:image/"):
        if len(cleaned) > MAX_INLINE_IMAGE_LENGTH:
            raise ConnectionIconError(f"That inline image is too large. An icon can be at most {MAX_ICON_BYTES // 1024} KiB.")
        return cleaned
    if lowered.startswith("https://"):
        if len(cleaned) > MAX_ADDRESS_LENGTH:
            raise ConnectionIconError(f"That address is longer than {MAX_ADDRESS_LENGTH} characters.")
        return cleaned
    raise ConnectionIconError("An icon must be an https address or an inline data:image URL. Other addresses, including http and file, are not used.")


async def fetch_icon_data_url(source: Any) -> str:
    """Fetch and check one icon address and return it as a stored-ready data URL. Raises ConnectionIconError with the reason."""
    cleaned = check_icon_source(source)
    data_url = await resolve_icon_source(cleaned, refresh=True)
    if data_url is None:
        raise ConnectionIconError(
            f"Basil could not use that icon. It has to be a PNG, JPEG, GIF, WebP or plain SVG image under {MAX_ICON_BYTES // 1024} KiB, "
            "at a public https address that answers directly: Basil does not follow a redirect. Try the address the redirect leads to, or a different image."
        )
    return data_url


def find_connection_record(connection_id: str) -> MCPConnectionRecord:
    """The stored connection with this id. Raises ConnectionIconNotFoundError when there is none."""
    from api.core.preferences.preferences_io import load_preferences

    for record in load_preferences().connections.mcp_connections:
        if record.id == connection_id:
            return record
    raise ConnectionIconNotFoundError("Connection not found")


def store_connection_icon(connection_id: str, data_url: Optional[str]) -> MCPConnectionRecord:
    """Save (or, with None, remove) the connection's own icon. Reloads the preferences first, so a change made while the icon was being fetched is kept."""
    from api.core.preferences.preferences_io import load_preferences, save_preferences

    preferences = load_preferences()
    for record in preferences.connections.mcp_connections:
        if record.id == connection_id:
            record.custom_icon_data_url = data_url
            save_preferences(preferences)
            return record
    raise ConnectionIconNotFoundError("Connection not found")


async def set_connection_icon(connection_id: str, source: Any) -> MCPConnectionRecord:
    """Fetch the icon at ``source`` and make it the connection's own. Raises ConnectionIconError, and ConnectionIconNotFoundError for an unknown id."""
    find_connection_record(connection_id)
    data_url = await fetch_icon_data_url(source)
    return store_connection_icon(connection_id, data_url)


def clear_connection_icon(connection_id: str) -> MCPConnectionRecord:
    """Remove the connection's own icon, so the one its server advertises (or the plug glyph) shows again."""
    return store_connection_icon(connection_id, None)
