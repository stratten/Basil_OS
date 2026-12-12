"""Tests for logging the reason a server gives when it refuses an MCP request, without logging a credential."""

from __future__ import annotations

import logging

import httpx
import pytest

from api.services.mcp_connectors import mcp_client_service as client_service

GOOGLE_401_BODY = '{"error": {"code": 401, "message": "Request had invalid authentication credentials. Expected OAuth 2 access token, login cookie or other valid authentication credential.", "status": "UNAUTHENTICATED"}}'
LOGGER_NAME = client_service.logger.name


async def _send(handler, caplog, level=logging.DEBUG):
    """Make one streamed request through a client that carries the refusal log, as the MCP SDK does, and return the response."""
    caplog.set_level(level, logger=LOGGER_NAME)
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler), event_hooks={"response": [client_service._log_rejected_http_response]})
    async with client:
        async with client.stream("POST", "https://gmailmcp.example.test/mcp/v1?alt=secret-query", json={"jsonrpc": "2.0"}) as response:
            return response, await response.aread()


def _messages(caplog, level):
    return [record.getMessage() for record in caplog.records if record.name == LOGGER_NAME and record.levelno == level]


def test_redaction_removes_every_credential_shape_and_keeps_the_error_status():
    text = (
        'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789 token=ya29.a0AfH6SMBxxxxxxxxxxxxxxxx refresh=1//0gAbCdEfGhIjKlMnOp '
        'jwt=eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJl {"access_token": "plain-secret", "refresh_token":"another", "client_secret": "shh", "code": 401}'
    )

    redacted = client_service.redact_http_failure_text(text, limit=2000)

    for secret in ("abcdefghijklmnopqrstuvwxyz0123456789", "ya29.a0AfH6SMB", "1//0gAbCdEfGhIjKlMnOp", "eyJhbGciOiJSUzI1NiJ9", "plain-secret", "another", "shh"):
        assert secret not in redacted
    assert '"code": 401' in redacted


def test_redaction_keeps_the_scheme_and_error_of_a_www_authenticate_challenge():
    challenge = 'Bearer realm="OAuth", resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource", error="invalid_token", scope="read write"'

    assert client_service.redact_http_failure_text(challenge) == challenge


def test_redaction_puts_the_text_on_one_line_and_cuts_it_to_the_limit():
    redacted = client_service.redact_http_failure_text("line one\nline two\r\n" + "x" * 1000, limit=40)

    assert "\n" not in redacted and "\r" not in redacted
    assert len(redacted) == 40


def test_redaction_cuts_after_replacing_so_a_token_at_the_limit_is_not_left_half_showing():
    redacted = client_service.redact_http_failure_text("pad " + "ya29." + "A" * 60, limit=20)

    assert "ya29" not in redacted and "AAAA" not in redacted


def test_redaction_of_empty_or_missing_text_is_empty():
    assert client_service.redact_http_failure_text("") == ""
    assert client_service.redact_http_failure_text(None) == ""


@pytest.mark.asyncio
async def test_a_401_logs_the_status_the_challenge_and_googles_reason_at_warning_level(caplog):
    def handler(request):
        return httpx.Response(401, headers={"www-authenticate": 'Bearer error="invalid_token"', "set-cookie": "session=hidden"}, content=GOOGLE_401_BODY)

    response, body = await _send(handler, caplog)

    assert response.status_code == 401
    assert body.decode() == GOOGLE_401_BODY
    [message] = _messages(caplog, logging.WARNING)
    assert "status=401" in message
    assert "UNAUTHENTICATED" in message
    assert "invalid authentication credentials" in message
    assert "invalid_token" in message
    assert "https://gmailmcp.example.test/mcp/v1" in message
    assert "secret-query" not in message
    assert "session=hidden" not in message


@pytest.mark.asyncio
async def test_a_logged_refusal_never_contains_a_token_the_server_echoed_back(caplog):
    def handler(request):
        return httpx.Response(401, content='{"error": "invalid_token", "access_token": "ya29.leaked-token-value", "detail": "Bearer abcdefghijklmnopqrstuvwxyz0123456789"}')

    await _send(handler, caplog)

    [message] = _messages(caplog, logging.WARNING)
    assert "leaked-token-value" not in message
    assert "abcdefghijklmnopqrstuvwxyz0123456789" not in message
    assert "invalid_token" in message


@pytest.mark.asyncio
async def test_403_and_server_errors_log_at_warning_level(caplog):
    for status in (403, 502):
        caplog.clear()
        await _send(lambda request, status=status: httpx.Response(status, content='{"error": "refused"}'), caplog)
        assert len(_messages(caplog, logging.WARNING)) == 1


@pytest.mark.asyncio
async def test_an_expected_405_is_logged_at_debug_level_only(caplog):
    await _send(lambda request: httpx.Response(405, content="Method Not Allowed"), caplog)

    assert _messages(caplog, logging.WARNING) == []
    assert any("status=405" in message for message in _messages(caplog, logging.DEBUG))


@pytest.mark.asyncio
async def test_a_successful_response_logs_nothing(caplog):
    response, body = await _send(lambda request: httpx.Response(200, content='{"ok": true}'), caplog)

    assert response.status_code == 200 and body == b'{"ok": true}'
    assert [record for record in caplog.records if record.name == LOGGER_NAME] == []


@pytest.mark.asyncio
async def test_an_unreadable_body_is_noted_and_does_not_replace_the_refusal(caplog):
    class BrokenBody(httpx.AsyncByteStream):
        async def __aiter__(self):
            raise httpx.ReadError("connection dropped")
            yield b""

    caplog.set_level(logging.DEBUG, logger=LOGGER_NAME)
    client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: httpx.Response(401, stream=BrokenBody())),
        event_hooks={"response": [client_service._log_rejected_http_response]},
    )
    async with client:
        async with client.stream("POST", "https://gmailmcp.example.test/mcp/v1") as response:
            assert response.status_code == 401

    [message] = _messages(caplog, logging.WARNING)
    assert "body unreadable" in message and "ReadError" in message


def test_the_factory_hands_the_sdk_a_client_that_carries_the_refusal_log():
    client = client_service._logging_http_client_factory(headers={"Authorization": "Bearer x"})

    assert client_service._log_rejected_http_response in client.event_hooks["response"]
    assert client.headers["Authorization"] == "Bearer x"
