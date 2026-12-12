"""Tests for logging Google's own answer when the Gmail token check refuses a token, without logging a credential."""

from __future__ import annotations

import logging

import httpx
import pytest

from api.services.mcp_connectors.gmail_local_server import connection_probe, gmail_api
from api.services.mcp_connectors.gmail_local_server.gmail_api import GmailApiError

TOKEN = "ya29.probe-access-token-value"
LOGGER_NAME = connection_probe.logger.name


def _use_tokeninfo_response(monkeypatch, response: httpx.Response) -> None:
    monkeypatch.setattr(gmail_api, "new_http_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(lambda request: response)))


def _warnings(caplog):
    return [record.getMessage() for record in caplog.records if record.name == LOGGER_NAME and record.levelno == logging.WARNING]


@pytest.mark.asyncio
async def test_a_refused_token_logs_googles_reason_and_still_raises_the_same_error(monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER_NAME)
    _use_tokeninfo_response(monkeypatch, httpx.Response(400, json={"error": "invalid_token", "error_description": "Invalid Value"}))

    with pytest.raises(GmailApiError) as raised:
        await connection_probe.fetch_granted_scopes(TOKEN)

    assert raised.value.status_code == 401
    assert raised.value.reason == "invalid_token"
    assert raised.value.message == "Google does not recognize this access token."
    [message] = _warnings(caplog)
    assert "status=400" in message
    assert "invalid_token" in message
    assert "Invalid Value" in message


@pytest.mark.asyncio
async def test_a_logged_refusal_never_contains_the_token_that_was_checked_or_one_echoed_back(monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER_NAME)
    _use_tokeninfo_response(monkeypatch, httpx.Response(401, json={"error": "invalid_token", "access_token": TOKEN, "hint": f"Bearer {TOKEN}"}))

    with pytest.raises(GmailApiError):
        await connection_probe.fetch_granted_scopes(TOKEN)

    [message] = _warnings(caplog)
    assert "probe-access-token-value" not in message
    assert "invalid_token" in message


@pytest.mark.asyncio
async def test_a_server_error_from_google_is_logged_and_keeps_its_own_error(monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger=LOGGER_NAME)
    _use_tokeninfo_response(monkeypatch, httpx.Response(503, text="Service Unavailable"))

    with pytest.raises(GmailApiError) as raised:
        await connection_probe.fetch_granted_scopes(TOKEN)

    assert raised.value.status_code == 503
    assert raised.value.reason == "tokeninfo_failed"
    [message] = _warnings(caplog)
    assert "status=503" in message and "Service Unavailable" in message


@pytest.mark.asyncio
async def test_a_token_google_accepts_logs_nothing_and_returns_its_scopes(monkeypatch, caplog):
    caplog.set_level(logging.DEBUG, logger=LOGGER_NAME)
    _use_tokeninfo_response(monkeypatch, httpx.Response(200, json={"scope": "https://www.googleapis.com/auth/gmail.modify openid", "expires_in": "3000"}))

    scopes = await connection_probe.fetch_granted_scopes(TOKEN)

    assert scopes == ["https://www.googleapis.com/auth/gmail.modify", "openid"]
    assert [record for record in caplog.records if record.name == LOGGER_NAME] == []
