"""Re-verify a connection's credentials for the agent, with the same check Settings runs.

A connection saved as ``needs_reconnect`` used to refuse every call before anything was tried, and the flag could only be cleared by the person pressing Check Status or Reconnect in Settings. A flag set by a lost token request, not by the service refusing the sign-in, therefore stayed until someone noticed. This module lets the agent's own path run the check, so a flag that is wrong clears itself and the call goes ahead, and so the agent can ask for the check explicitly with ``external_catalog`` action ``check_status``.

The check is the Settings one (``check_connection_status``): it reads the stored credentials, asks the service whether they work, and refreshes them when they do not. Its result is saved onto the connection the same way Settings saves it.
"""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Dict, Optional, Tuple

from api.core.utc_time import utc_now_naive
from api.services.mcp_connectors.connection_status_service import (
    STATUS_HEALTHY,
    STATUS_TOKEN_UNAVAILABLE,
    ConnectionStatusCheckResult,
    apply_status_result_to_record,
    check_connection_status,
)

logger = logging.getLogger(__name__)

RECHECK_TIMEOUT_SECONDS = 45.0
"""How long one check may run. The app can fail to answer a credential request, which would otherwise hold the call for the bridge's full 180 seconds."""

RECHECK_COOLDOWN_SECONDS = 60.0
"""After a check that did not clear a connection, calls made by the agent's path reuse that result for this long instead of checking again, so a burst of calls does not repeat the same failing check."""

_inflight: Dict[str, "asyncio.Future[ConnectionStatusCheckResult]"] = {}
_recent_unhealthy: Dict[str, Tuple[float, ConnectionStatusCheckResult]] = {}


def reset_connection_recheck_state() -> None:
    """Forget running checks and remembered results. Used by tests."""
    _inflight.clear()
    _recent_unhealthy.clear()


def _save_result(connection_id: str, result: ConnectionStatusCheckResult) -> bool:
    """Write the check's result onto the stored connection, as Settings does. Returns False when the connection no longer exists."""
    from api.core.preferences.preferences_io import load_preferences, save_preferences

    prefs = load_preferences()
    for record in prefs.connections.mcp_connections:
        if record.id != connection_id:
            continue
        apply_status_result_to_record(record, result)
        save_preferences(prefs)
        return True
    return False


async def _run_check(connection_id: str) -> Optional[ConnectionStatusCheckResult]:
    """Run one check. Returns None when the connection no longer exists. A check that cannot finish is reported, not saved, because nothing was learned about the credentials."""
    from api.core.preferences.preferences_io import load_preferences

    record = next((item for item in load_preferences().connections.mcp_connections if item.id == connection_id), None)
    if record is None:
        return None
    try:
        result = await asyncio.wait_for(check_connection_status(record), timeout=RECHECK_TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        logger.warning("Connection check for %s did not finish within %.0fs", connection_id, RECHECK_TIMEOUT_SECONDS)
        return ConnectionStatusCheckResult(
            status=STATUS_TOKEN_UNAVAILABLE,
            message="Basil could not finish checking this connection in time, so its stored sign-in could not be read.",
            checked_at=utc_now_naive(),
        )
    except Exception as exc:
        logger.warning("Connection check for %s failed: %s", connection_id, exc)
        return ConnectionStatusCheckResult(
            status=STATUS_TOKEN_UNAVAILABLE,
            message="Basil could not check this connection.",
            checked_at=utc_now_naive(),
        )
    _save_result(connection_id, result)
    return result


async def verify_connection(connection_id: str, *, use_cooldown: bool) -> Optional[ConnectionStatusCheckResult]:
    """Check one connection, once at a time. Callers that arrive while a check is running share its result.

    With ``use_cooldown`` a connection that a check has just failed to clear answers with that result instead of being checked again. Returns None when the connection does not exist.
    """
    running = _inflight.get(connection_id)
    if running is None:
        recent = _recent_unhealthy.get(connection_id)
        if use_cooldown and recent is not None and time.monotonic() - recent[0] < RECHECK_COOLDOWN_SECONDS:
            return recent[1]
        running = asyncio.ensure_future(_run_check(connection_id))
        _inflight[connection_id] = running

        def _forget(finished: "asyncio.Future[Optional[ConnectionStatusCheckResult]]") -> None:
            if _inflight.get(connection_id) is finished:
                del _inflight[connection_id]

        running.add_done_callback(_forget)
    # Shielded so a task that is canceled while it waits does not cancel the check the others share.
    result = await asyncio.shield(running)
    if result is None:
        return None
    if result.status == STATUS_HEALTHY:
        _recent_unhealthy.pop(connection_id, None)
    else:
        _recent_unhealthy[connection_id] = (time.monotonic(), result)
    return result


async def recheck_flagged_connection(connection_id: str) -> bool:
    """True when a connection saved as needing reconnection checks out healthy, which also clears the flag, so the call that found it flagged can go ahead."""
    try:
        result = await verify_connection(connection_id, use_cooldown=True)
    except Exception as exc:
        logger.warning("Could not re-verify flagged connection %s: %s", connection_id, exc)
        return False
    return result is not None and result.status == STATUS_HEALTHY


__all__ = [
    "RECHECK_COOLDOWN_SECONDS",
    "RECHECK_TIMEOUT_SECONDS",
    "recheck_flagged_connection",
    "reset_connection_recheck_state",
    "verify_connection",
]
