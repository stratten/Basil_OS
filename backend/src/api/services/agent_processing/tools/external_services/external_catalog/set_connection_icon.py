"""The `set_connection_icon` action: lets the agent give a connection an icon, after the user approves the exact address.

Basil ships no icon for a service it has no official connector for. When a connection has none, the agent can look for one (in the project's own repository, or on the service's own site), and the user decides whether Basil fetches it. The approval card shows the address and cannot be skipped by "always approve", read-only auto-approval, or a remembered pattern. Nothing is fetched before the user approves.

The fetch itself is the one every server-advertised icon goes through (``mcp_connectors.server_icon``): https only, public hosts only, no redirects, a size cap, and a check that the bytes are really a small image. The action knows no brand; it works the same for any connection.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, Optional

from api.services.agent_processing.tools.safety.denial_guidance import append_denial_guidance
from api.services.mcp_connectors.connection_icon_service import (
    ConnectionIconError,
    ConnectionIconNotFoundError,
    check_icon_source,
    find_connection_record,
    set_connection_icon,
)

from .envelopes import (
    make_external_catalog_invalid_arguments,
    make_external_catalog_not_found,
    make_external_catalog_permission_denied,
)
from .local_server_recipe_actions import ask_user_approval

logger = logging.getLogger(__name__)

SET_ICON_APPROVAL_SOURCE = "external_catalog_set_connection_icon"
# The execution-approvals table only accepts a fixed list of execution types, so this card reuses the connection-setup type and is told apart by its source.
SET_ICON_EXECUTION_TYPE = "mcp_connection_setup"

MAX_SHOWN_ADDRESS = 300

USAGE = (
    "set_connection_icon needs connection_id (from list_servers) and icon_source: an https address that points straight at a PNG, JPEG, GIF, WebP or plain SVG image under 48 KiB, "
    "or an inline data:image URL. Basil does not follow redirects, so give the final address. Take the address from the project's own repository or the service's own site, and never guess one. "
    "The user approves the exact address before anything is fetched."
)


def _shown_address(source: str) -> str:
    """The address as the approval card and the result show it. An inline image is described rather than printed."""
    if source.lower().startswith("data:"):
        return f"an image supplied inline ({len(source):,} characters)"
    if len(source) <= MAX_SHOWN_ADDRESS:
        return source
    return f"{source[:MAX_SHOWN_ADDRESS]}…"


def describe_icon_approval(name: str, shown_address: str) -> str:
    """The paragraph on the approval card: what will be fetched, what it is checked for, and where it appears."""
    return (
        f"Give {name} an icon. Basil will fetch the image from {shown_address}, check that it is a small, safe image, and show it beside {name} in Settings, in scheduled tasks and in task results. "
        "Nothing else about the connection changes, and you can remove the icon again in Settings → Connections. Nothing is fetched until you approve."
    )


async def request_icon_approval(name: str, shown_address: str) -> bool:
    """Ask the user to approve this icon address; any failure to ask counts as a denial."""
    return await ask_user_approval(
        f'set-connection-icon "{name}"\naddress: {shown_address}',
        {
            "source": SET_ICON_APPROVAL_SOURCE,
            "execution_type": SET_ICON_EXECUTION_TYPE,
            "purpose": describe_icon_approval(name, shown_address),
            "description": "Setting a connection's icon needs your approval every time",
            "friendly_name": name,
        },
    )


async def set_connection_icon_action(connection_id: Optional[str], icon_source: Optional[str]) -> Dict[str, Any]:
    """Validate the request, get the user's approval for the address, then fetch, check and save the icon."""
    connection_id = (connection_id or "").strip()
    if not connection_id:
        return make_external_catalog_invalid_arguments("set_connection_icon requires connection_id. " + USAGE)
    try:
        cleaned = check_icon_source(icon_source)
    except ConnectionIconError as exc:
        return make_external_catalog_invalid_arguments(f"{exc} {USAGE}")
    try:
        record = find_connection_record(connection_id)
    except ConnectionIconNotFoundError:
        return make_external_catalog_not_found("No connection has that connection_id. Use action='list_servers' to find it.")

    shown = _shown_address(cleaned)
    if not await request_icon_approval(record.friendly_name, shown):
        return make_external_catalog_permission_denied(
            "set_connection_icon",
            append_denial_guidance("the user did not approve this icon for the connection"),
        )

    try:
        updated = await set_connection_icon(connection_id, cleaned)
    except ConnectionIconNotFoundError:
        return make_external_catalog_not_found("That connection was removed before its icon could be saved.")
    except ConnectionIconError as exc:
        return make_external_catalog_invalid_arguments(f"{exc} Nothing was changed. {USAGE}")
    return {
        "ok": True,
        "result": {
            "status": "icon_set",
            "connection_id": updated.id,
            "service": updated.friendly_name,
            "message": f"{updated.friendly_name} now has the icon from {shown}. The user can remove it in Settings → Connections.",
        },
    }
