"""The page an OAuth sign-in lands on must load as a page, so the browser tab stops loading."""

from __future__ import annotations

import html
import json
import re
from types import SimpleNamespace

import pytest

from api.core.models.preferences import MCPConnectionRecord
from api.routes.connections import routes as connection_routes
from api.routes.connections.oauth_callback_page import render_oauth_callback_page
from api.services.mcp_connectors.oauth_coordinator import OAuthCoordinatorError


def _link_url(page: str) -> str:
    match = re.search(r'data-basil-url="([^"]*)"', page)
    assert match
    return html.unescape(match.group(1))


def _script_url(page: str) -> str:
    match = re.search(r"window\.location\.href = (.+);", page)
    assert match
    return json.loads(match.group(1).replace("\\u003c", "<"))


def test_the_page_is_a_200_html_response_that_must_not_be_cached() -> None:
    response = render_oauth_callback_page(basil_url="basil://mcp/connection_complete?status=ok", heading="Connected", detail="Done.")

    assert response.status_code == 200
    assert response.media_type == "text/html"
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-store"


def test_the_link_and_the_script_open_the_same_basil_url() -> None:
    url = "basil://mcp/connection_complete?status=error&message=" + "a%20b%26c"
    page = render_oauth_callback_page(basil_url=url, heading="Sign-in did not finish", detail="a b&c").body.decode()

    assert _link_url(page) == url
    assert _script_url(page) == url
    assert ">Open Basil</a>" in page


def test_text_from_the_provider_is_escaped_and_cannot_add_markup() -> None:
    hostile = '<script>alert("x")</script> & "quoted" <img src=x onerror=1>'
    page = render_oauth_callback_page(basil_url="basil://mcp/connection_complete?status=error", heading=hostile, detail=hostile).body.decode()

    assert "<script>alert" not in page
    assert "<img src=x" not in page
    assert html.escape(hostile, quote=True) in page
    assert page.count("<script>") == 1


def test_a_url_with_markup_characters_stays_inside_its_attribute_and_script_string() -> None:
    url = 'basil://mcp/connection_complete?status=ok&connection_id="></a><script>alert(1)</script>'
    page = render_oauth_callback_page(basil_url=url, heading="Connected", detail="Done.").body.decode()

    assert page.count("<script>") == 1
    assert page.count("</script>") == 1
    assert _link_url(page) == url
    assert _script_url(page) == url


@pytest.mark.asyncio
async def test_a_provider_error_returns_the_page_with_the_message_and_the_error_url() -> None:
    response = await connection_routes.oauth_callback(state="s", error="access_denied", error_description="You said <no> & left")

    page = response.body.decode()
    assert response.status_code == 200
    assert "Sign-in did not finish" in page
    assert "You said &lt;no&gt; &amp; left" in page
    assert _link_url(page) == "basil://mcp/connection_complete?status=error&message=You%20said%20%3Cno%3E%20%26%20left"


@pytest.mark.asyncio
async def test_a_missing_code_returns_the_page_with_the_missing_code_url() -> None:
    response = await connection_routes.oauth_callback(state="s")

    assert response.status_code == 200
    assert _link_url(response.body.decode()) == "basil://mcp/connection_complete?status=error&message=missing_code"


@pytest.mark.asyncio
async def test_a_failed_registration_returns_the_page_with_the_coordinator_message(monkeypatch) -> None:
    class FailingCoordinator:
        async def complete_registration(self, *, state, code):
            raise OAuthCoordinatorError("Token exchange failed: <bad> request")

    monkeypatch.setattr(connection_routes, "_oauth_coordinator", FailingCoordinator())

    response = await connection_routes.oauth_callback(state="s", code="c")

    page = response.body.decode()
    assert response.status_code == 200
    assert "Token exchange failed: &lt;bad&gt; request" in page
    assert "status=error" in _link_url(page)


@pytest.mark.asyncio
async def test_a_successful_sign_in_names_the_connection_and_opens_the_success_url(monkeypatch) -> None:
    saved: list[MCPConnectionRecord] = []

    def fake_persist(descriptor, description=None):
        record = MCPConnectionRecord(friendly_name="Gmail <work>", server_url="https://gmail.example/mcp")
        saved.append(record)
        return record

    async def fake_push(**kwargs) -> None:
        return None

    class Coordinator:
        async def complete_registration(self, *, state, code):
            return SimpleNamespace(token=SimpleNamespace(access_token="a", refresh_token="r", expires_in=60))

    monkeypatch.setattr(connection_routes, "_oauth_coordinator", Coordinator())
    monkeypatch.setattr(connection_routes, "_oauth_reconnect_targets", {})
    monkeypatch.setattr(connection_routes, "_oauth_connection_descriptions", {})
    monkeypatch.setattr(connection_routes, "_persist_connection_from_descriptor", fake_persist)
    monkeypatch.setattr(connection_routes, "_push_token_to_swift", fake_push)

    response = await connection_routes.oauth_callback(state="s", code="c")

    page = response.body.decode()
    assert response.status_code == 200
    assert "<h1>Connected</h1>" in page
    assert "Gmail &lt;work&gt; is connected. You can close this tab and return to Basil." in page
    assert _link_url(page) == f"basil://mcp/connection_complete?status=ok&connection_id={saved[0].id}"
