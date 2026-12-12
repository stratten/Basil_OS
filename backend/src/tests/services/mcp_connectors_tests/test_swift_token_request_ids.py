"""Parallel token requests for one connection each get their own waiting slot.

Two requests for the same connection in the same millisecond used to share a correlation id, so the second replaced the first one's waiter, the app's two answers resolved only that waiter, and the first request waited out the whole timeout.
"""

from __future__ import annotations

import asyncio
from datetime import datetime

import pytest

from api.services.mcp_connectors import swift_token_bridge

SAME_INSTANT = datetime(2026, 12, 1, 18, 57, 2, 828000)


@pytest.fixture
def frozen_clock_and_wire(monkeypatch):
    """The clock stands still, so every request is made in the same millisecond, and the websocket is a list of sent payloads."""
    sent: list[dict] = []

    async def fake_broadcast(payload):
        if payload.get("type") == "mcp_token_request":
            sent.append(payload)
        return 1

    monkeypatch.setattr(swift_token_bridge, "utc_now_naive", lambda: SAME_INSTANT)
    monkeypatch.setattr(swift_token_bridge, "_broadcast_to_active_connections", fake_broadcast)
    swift_token_bridge._token_response_waiters.clear()
    swift_token_bridge._token_request_contexts.clear()
    yield sent
    swift_token_bridge._token_response_waiters.clear()
    swift_token_bridge._token_request_contexts.clear()


def test_ids_made_in_the_same_millisecond_are_all_different(frozen_clock_and_wire):
    ids = {swift_token_bridge._new_token_request_correlation_id("gmail-1") for _ in range(2000)}
    assert len(ids) == 2000


def test_the_id_still_names_the_connection_it_is_for(frozen_clock_and_wire):
    assert swift_token_bridge._new_token_request_correlation_id("gmail-1").startswith("mcp-token-req-gmail-1-")


@pytest.mark.asyncio
async def test_two_parallel_requests_in_one_millisecond_both_receive_their_answer(frozen_clock_and_wire):
    sent = frozen_clock_and_wire
    first = asyncio.ensure_future(swift_token_bridge._request_access_token_from_swift("gmail-1", timeout_s=2.0))
    second = asyncio.ensure_future(swift_token_bridge._request_access_token_from_swift("gmail-1", timeout_s=2.0))
    for _ in range(100):
        if len(sent) == 2:
            break
        await asyncio.sleep(0.005)
    assert len(sent) == 2
    assert sent[0]["correlation_id"] != sent[1]["correlation_id"]

    assert swift_token_bridge.resolve_pending_token_response(sent[0]["correlation_id"], "token-one") is True
    assert swift_token_bridge.resolve_pending_token_response(sent[1]["correlation_id"], "token-two") is True

    outcomes = await asyncio.wait_for(asyncio.gather(first, second), timeout=1.0)
    assert sorted(outcome.access_token for outcome in outcomes) == ["token-one", "token-two"]
    assert swift_token_bridge._token_response_waiters == {}
