"""The ``check_status`` action of ``external_catalog``: the agent re-verifies one connection."""

from __future__ import annotations

from typing import Any, Dict, Optional

from api.services.mcp_connectors.connection_status_service import (
    STATUS_ERROR,
    STATUS_HEALTHY,
    STATUS_NEEDS_RECONNECT,
    STATUS_TOKEN_UNAVAILABLE,
)

from .auth import find_external_catalog_connection, load_external_catalog_preferences
from .connection_recheck import verify_connection
from .envelopes import make_external_catalog_invalid_arguments, make_external_catalog_not_found


def _next_step(status: str, friendly_name: str) -> str:
    if status == STATUS_HEALTHY:
        return "The connection works. Retry the call that failed; do not tell the user it needs reconnecting."
    if status == STATUS_NEEDS_RECONNECT:
        return f"The service rejected the sign-in and it could not be refreshed. Tell the user to reconnect {friendly_name} in Settings → Connections."
    if status == STATUS_TOKEN_UNAVAILABLE:
        return "Basil could not read the stored sign-in this time, which is not the same as the service rejecting it. Call check_status once more, and only if it fails again tell the user."
    if status == STATUS_ERROR:
        return "The check ran into a problem that is not an expired sign-in. Report the message as it is."
    return "Report the message as it is."


async def check_connection_status_action(connection_id: Optional[str]) -> Dict[str, Any]:
    """Run the check Settings runs for one connection, which also refreshes a stale sign-in, save its result on the connection, and report it. Nothing secret is returned."""
    if not connection_id:
        return make_external_catalog_invalid_arguments("check_status requires connection_id")
    record = find_external_catalog_connection(load_external_catalog_preferences(), connection_id)
    if record is None:
        return make_external_catalog_not_found(f"No connection with id '{connection_id}'")
    result = await verify_connection(connection_id, use_cooldown=False)
    if result is None:
        return make_external_catalog_not_found(f"No connection with id '{connection_id}'")
    return {
        "ok": True,
        "result": {
            "connection_id": connection_id,
            "friendly_name": record.friendly_name,
            "status": result.status,
            "message": result.message,
            "refreshed_credentials": result.refreshed_credentials,
            "user_action_required": result.user_action_required,
            "next_step": _next_step(result.status, record.friendly_name),
        },
    }


__all__ = ["check_connection_status_action"]
