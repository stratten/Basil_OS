"""The agent's path re-verifies a connection flagged needs_reconnect, and the agent can ask for the check itself."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest

from api.core.models.preferences import MCPConnectionRecord, Preferences
from api.core.utc_time import utc_now_naive
from api.services.agent_processing.tools.external_services import external_catalog_tool
from api.services.agent_processing.tools.external_services.external_catalog import check_status, connection_recheck
from api.services.mcp_connectors.connection_status_service import (
    STATUS_HEALTHY,
    STATUS_NEEDS_RECONNECT,
    ConnectionStatusCheckResult,
)


def _result(status: str, message: str = "") -> ConnectionStatusCheckResult:
    return ConnectionStatusCheckResult(
        status=status,
        message=message or status,
        checked_at=utc_now_naive(),
        refreshed_credentials=status == STATUS_HEALTHY,
        user_action_required="Reconnect Gmail in Settings -> Connections." if status == STATUS_NEEDS_RECONNECT else None,
    )


@pytest.fixture
def world(monkeypatch):
    """One flagged Gmail connection in an in-memory preferences store, and a scripted version of the Settings check."""
    prefs = Preferences()
    record = MCPConnectionRecord(id="gmail-1", friendly_name="Gmail", server_url="https://gmailmcp.googleapis.com/mcp/v1")
    record.last_connection_status = STATUS_NEEDS_RECONNECT
    record.last_connection_status_message = "Rejected earlier."
    prefs.connections.mcp_connections.append(record)
    writes: list = []
    state = {"calls": 0, "result": _result(STATUS_HEALTHY), "delay": 0.0, "raises": None}

    async def scripted_check(checked_record):
        state["calls"] += 1
        if state["delay"]:
            await asyncio.sleep(state["delay"])
        if state["raises"]:
            raise state["raises"]
        return state["result"]

    monkeypatch.setattr("api.core.preferences.preferences_io.load_preferences", lambda: prefs)
    monkeypatch.setattr("api.core.preferences.preferences_io.save_preferences", lambda value: writes.append(value))
    monkeypatch.setattr(connection_recheck, "check_connection_status", scripted_check)
    monkeypatch.setattr(check_status, "load_external_catalog_preferences", lambda: prefs)
    connection_recheck.reset_connection_recheck_state()
    yield SimpleNamespace(record=record, writes=writes, state=state)
    connection_recheck.reset_connection_recheck_state()


@pytest.mark.asyncio
async def test_a_connection_that_checks_out_healthy_has_its_flag_cleared(world):
    assert await connection_recheck.recheck_flagged_connection("gmail-1") is True
    assert world.record.last_connection_status == STATUS_HEALTHY
    assert len(world.writes) == 1


@pytest.mark.asyncio
async def test_a_connection_the_service_still_rejects_stays_flagged_with_the_new_message(world):
    world.state["result"] = _result(STATUS_NEEDS_RECONNECT, "Google rejected the refreshed sign-in.")
    assert await connection_recheck.recheck_flagged_connection("gmail-1") is False
    assert world.record.last_connection_status == STATUS_NEEDS_RECONNECT
    assert world.record.last_connection_status_message == "Google rejected the refreshed sign-in."


@pytest.mark.asyncio
async def test_a_burst_of_calls_shares_one_check(world):
    world.state["delay"] = 0.05
    outcomes = await asyncio.gather(*(connection_recheck.recheck_flagged_connection("gmail-1") for _ in range(8)))
    assert outcomes == [True] * 8
    assert world.state["calls"] == 1


@pytest.mark.asyncio
async def test_a_failed_check_is_reused_for_the_cooldown_instead_of_repeating(world):
    world.state["result"] = _result(STATUS_NEEDS_RECONNECT)
    assert await connection_recheck.recheck_flagged_connection("gmail-1") is False
    assert await connection_recheck.recheck_flagged_connection("gmail-1") is False
    assert world.state["calls"] == 1


@pytest.mark.asyncio
async def test_the_connection_is_checked_again_once_the_cooldown_has_passed(world, monkeypatch):
    world.state["result"] = _result(STATUS_NEEDS_RECONNECT)
    assert await connection_recheck.recheck_flagged_connection("gmail-1") is False
    monkeypatch.setattr(connection_recheck, "RECHECK_COOLDOWN_SECONDS", 0.0)
    world.state["result"] = _result(STATUS_HEALTHY)
    assert await connection_recheck.recheck_flagged_connection("gmail-1") is True
    assert world.state["calls"] == 2


@pytest.mark.asyncio
async def test_an_explicit_check_ignores_the_cooldown(world):
    world.state["result"] = _result(STATUS_NEEDS_RECONNECT)
    await connection_recheck.verify_connection("gmail-1", use_cooldown=True)
    result = await connection_recheck.verify_connection("gmail-1", use_cooldown=False)
    assert result is not None and result.status == STATUS_NEEDS_RECONNECT
    assert world.state["calls"] == 2


@pytest.mark.asyncio
async def test_a_check_that_cannot_finish_is_reported_but_not_saved(world, monkeypatch):
    monkeypatch.setattr(connection_recheck, "RECHECK_TIMEOUT_SECONDS", 0.01)
    world.state["delay"] = 1.0
    result = await connection_recheck.verify_connection("gmail-1", use_cooldown=True)
    assert result is not None and result.status == "token_unavailable"
    assert world.record.last_connection_status == STATUS_NEEDS_RECONNECT
    assert world.writes == []
    assert await connection_recheck.recheck_flagged_connection("gmail-1") is False


@pytest.mark.asyncio
async def test_a_check_that_raises_is_reported_but_not_saved(world):
    world.state["raises"] = RuntimeError("keychain exploded")
    result = await connection_recheck.verify_connection("gmail-1", use_cooldown=True)
    assert result is not None and result.status == "token_unavailable"
    assert world.writes == []


@pytest.mark.asyncio
async def test_a_connection_that_no_longer_exists_is_not_checked(world):
    assert await connection_recheck.verify_connection("deleted", use_cooldown=False) is None
    assert await connection_recheck.recheck_flagged_connection("deleted") is False
    assert world.state["calls"] == 0


@pytest.mark.asyncio
async def test_a_caller_that_is_canceled_does_not_cancel_the_check_the_others_share(world):
    world.state["delay"] = 0.05
    first = asyncio.ensure_future(connection_recheck.recheck_flagged_connection("gmail-1"))
    second = asyncio.ensure_future(connection_recheck.recheck_flagged_connection("gmail-1"))
    await asyncio.sleep(0.01)
    first.cancel()
    assert await second is True
    assert world.state["calls"] == 1


# --- the explicit check_status action ----------------------------------------------------------


@pytest.mark.asyncio
async def test_check_status_reports_a_healthy_connection_and_clears_its_flag(world):
    envelope = await check_status.check_connection_status_action("gmail-1")
    assert envelope["ok"] is True
    assert envelope["result"]["status"] == STATUS_HEALTHY
    assert "Retry the call" in envelope["result"]["next_step"]
    assert world.record.last_connection_status == STATUS_HEALTHY


@pytest.mark.asyncio
async def test_check_status_tells_the_agent_to_involve_the_user_only_when_the_service_rejects_the_sign_in(world):
    world.state["result"] = _result(STATUS_NEEDS_RECONNECT, "Google rejected the sign-in.")
    envelope = await check_status.check_connection_status_action("gmail-1")
    assert envelope["ok"] is True
    assert envelope["result"]["status"] == STATUS_NEEDS_RECONNECT
    assert "reconnect Gmail in Settings → Connections" in envelope["result"]["next_step"]


@pytest.mark.asyncio
async def test_check_status_says_an_unreadable_sign_in_is_not_a_rejected_one(world):
    world.state["raises"] = RuntimeError("no answer")
    envelope = await check_status.check_connection_status_action("gmail-1")
    assert envelope["result"]["status"] == "token_unavailable"
    assert "not the same as the service rejecting it" in envelope["result"]["next_step"]


@pytest.mark.asyncio
async def test_check_status_returns_nothing_secret(world):
    envelope = await check_status.check_connection_status_action("gmail-1")
    assert set(envelope["result"]) == {
        "connection_id", "friendly_name", "status", "message", "refreshed_credentials", "user_action_required", "next_step",
    }


@pytest.mark.asyncio
async def test_check_status_needs_a_connection_id_and_a_real_connection(world):
    assert (await check_status.check_connection_status_action(None))["error"]["kind"] == "invalid_arguments"
    assert (await check_status.check_connection_status_action("deleted"))["error"]["kind"] == "not_found"


@pytest.mark.asyncio
async def test_the_catalog_tool_offers_and_dispatches_check_status(world):
    properties = external_catalog_tool.ExternalCatalogInput.model_json_schema()["properties"]
    assert "check_status" in properties["action"]["enum"]
    assert "check_status" in properties["action"]["description"]
    raw = await external_catalog_tool._external_catalog_impl(action="check_status", connection_id="gmail-1")
    assert json.loads(raw)["result"]["status"] == STATUS_HEALTHY
