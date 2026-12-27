"""Google Drive in the product (Companion 18): the desktop sign-in, the runtime's sign-in state, the client secret's custody and the settings routes."""

import asyncio
import json
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from api.core.models.preference_models.substrate import SubstrateSettings
from api.services.substrate.runtime import GOOGLE_SECRET_KEY, GOOGLE_TOKENS_KEY, build_registry
from api.services.substrate.transport import google_oauth
from api.services.substrate.transport.base import AuthRequired
from api.services.substrate.transport.dropbox_oauth import DropboxTokens, LoopbackError, MemoryTokenStore
from api.services.substrate.transport.google_drive import GoogleDriveTransport
from api.services.substrate.transport.google_oauth import GoogleAuth, build_authorize_url, connect_interactively

from .test_runtime_and_routes import FakeCredentials, app_with, make_runtime


def token_endpoint(requests: list):
    def handler(request: httpx.Request) -> httpx.Response:
        form = parse_qs(request.content.decode())
        requests.append((str(request.url), {key: values[0] for key, values in form.items()}))
        if str(request.url).startswith(google_oauth.REVOKE_URL):
            return httpx.Response(200)
        if form.get("grant_type") == ["authorization_code"] and form.get("code") != ["bad"]:
            return httpx.Response(200, json={"access_token": "access-1", "refresh_token": "refresh-1", "expires_in": 3600})
        return httpx.Response(400, json={"error": "invalid_grant"})

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def test_the_authorize_url_asks_for_only_the_two_drive_scopes_with_pkce_and_offline_access():
    url = build_authorize_url("client-id", "http://127.0.0.1:53682/callback", "challenge", "state-1", login_hint="me@example.com")
    query = {key: values[0] for key, values in parse_qs(urlsplit(url).query).items()}
    assert query["scope"].split(" ") == ["https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/drive.appdata"]
    assert query["code_challenge_method"] == "S256" and query["access_type"] == "offline" and query["login_hint"] == "me@example.com"
    assert query["redirect_uri"] == "http://127.0.0.1:53682/callback" and query["state"] == "state-1"


@pytest.mark.asyncio
async def test_the_desktop_sign_in_runs_through_the_loopback_and_stores_the_tokens():
    requests: list = []
    client = token_endpoint(requests)
    store = MemoryTokenStore(None)
    pages: list = []

    async def approve(url: str) -> None:
        pages.append(url)
        query = {key: values[0] for key, values in parse_qs(urlsplit(url).query).items()}
        async with httpx.AsyncClient() as browser:
            reply = await browser.get(f"{query['redirect_uri']}?code=the-code&state={query['state']}")
            assert reply.status_code == 200 and "Google Drive" in reply.text

    tasks: list = []
    tokens = await connect_interactively("cid", "secret", store, client, lambda url: tasks.append(asyncio.ensure_future(approve(url))), ports=(0,), timeout_s=5)
    await asyncio.gather(*tasks)
    assert tokens.refresh_token == "refresh-1" and store.load().access_token == "access-1"
    exchange = requests[0][1]
    assert exchange["code"] == "the-code" and exchange["client_secret"] == "secret" and exchange["client_id"] == "cid" and exchange["code_verifier"]
    assert pages and pages[0].startswith("https://accounts.google.com/")


@pytest.mark.asyncio
async def test_revoke_tells_google_and_clears_the_tokens_even_when_google_is_unreachable():
    requests: list = []
    store = MemoryTokenStore(DropboxTokens("a", "refresh-1", 9e12))
    await GoogleAuth("cid", "secret", store, token_endpoint(requests)).revoke()
    assert requests and requests[0][0].startswith(google_oauth.REVOKE_URL) and requests[0][1]["token"] == "refresh-1"
    assert store.load() is None

    def offline(_request):
        raise httpx.ConnectError("down")

    store = MemoryTokenStore(DropboxTokens("a", "refresh-1", 9e12))
    await GoogleAuth("cid", "secret", store, httpx.AsyncClient(transport=httpx.MockTransport(offline))).revoke()
    assert store.load() is None


@pytest.mark.asyncio
async def test_a_bad_authorization_code_needs_reauthorization():
    client = token_endpoint([])
    with pytest.raises(AuthRequired):
        await google_oauth.exchange_code(client, "cid", "secret", "bad", "v", "http://127.0.0.1:1/callback")


def test_the_registry_builds_a_drive_transport_only_with_an_id_and_a_secret():
    credentials = FakeCredentials()
    registry = build_registry(credentials)
    settings = SubstrateSettings(enabled=True, transport="google_drive", oauth_client_id_overrides={"google_drive": "cid"})
    transport, diagnostic = registry.create("google_drive", settings)
    assert transport is None and diagnostic == "Google Drive is chosen but not signed in yet. Choose Sign in with Google below."
    credentials.save(GOOGLE_SECRET_KEY, "secret")
    transport, diagnostic = registry.create("google_drive", settings)
    assert isinstance(transport, GoogleDriveTransport) and diagnostic == ""
    assert transport.capabilities.conditional_put is False


@pytest.mark.asyncio
async def test_runtime_sign_in_hands_back_the_page_stores_tokens_and_keeps_the_secret_out_of_preferences(tmp_path, monkeypatch):
    credentials = FakeCredentials()
    settings = SubstrateSettings(enabled=False, transport="google_drive", oauth_client_id_overrides={"google_drive": "cid"})
    runtime = make_runtime(tmp_path, settings, credentials)
    with pytest.raises(ValueError, match="client secret of your own"):
        await runtime.begin_google_sign_in()
    await runtime.set_google_client_secret(" s3cret ")
    assert credentials.items[GOOGLE_SECRET_KEY] == "s3cret" and "s3cret" not in settings.model_dump_json()

    approved = asyncio.Event()

    async def fake_connect(client_id, client_secret, store, client, open_browser, **_kwargs):
        assert (client_id, client_secret) == ("cid", "s3cret")
        open_browser("https://accounts.google.com/o/oauth2/v2/auth?client_id=cid")
        await approved.wait()
        store.save(DropboxTokens("access", "refresh", 9e12))

    monkeypatch.setattr(google_oauth, "connect_interactively", fake_connect)
    assert runtime.google_status() == {"signed_in": False, "has_secret": True, "built_in": False, "using_own_app": True, "state": "idle", "detail": ""}
    url = await runtime.begin_google_sign_in()
    assert url.startswith("https://accounts.google.com/")
    assert runtime.google_status()["state"] == "waiting"
    approved.set()
    await asyncio.wait_for(runtime._sign_in_task, 5)
    assert runtime.google_status() == {"signed_in": True, "has_secret": True, "built_in": False, "using_own_app": True, "state": "connected", "detail": ""}
    assert "access" in credentials.items[GOOGLE_TOKENS_KEY]
    await runtime.set_google_client_secret("another")  # a different client invalidates the old grant
    assert runtime.google_status()["signed_in"] is False
    await runtime.shutdown()


@pytest.mark.asyncio
async def test_runtime_reports_a_failed_sign_in_and_sign_out_forgets_the_grant(tmp_path, monkeypatch):
    credentials = FakeCredentials()
    credentials.save(GOOGLE_SECRET_KEY, "s")
    runtime = make_runtime(tmp_path, SubstrateSettings(transport="google_drive", oauth_client_id_overrides={"google_drive": "cid"}), credentials)

    async def denied(*_args, **_kwargs):
        raise LoopbackError("Google Drive sign-in was not approved: access_denied")

    monkeypatch.setattr(google_oauth, "connect_interactively", denied)
    with pytest.raises(ValueError, match="not approved"):
        await runtime.begin_google_sign_in()
    assert runtime.google_status()["state"] == "failed" and "access_denied" in runtime.google_status()["detail"]
    credentials.save(GOOGLE_TOKENS_KEY, json.dumps({"access_token": "a", "refresh_token": "r", "expires_at": 1}))
    assert runtime.google_status()["signed_in"] is True

    async def revoke_without_network(self):
        self._store.clear()

    monkeypatch.setattr(GoogleAuth, "revoke", revoke_without_network)
    await runtime.sign_out_google()
    assert runtime.google_status() == {"signed_in": False, "has_secret": True, "built_in": False, "using_own_app": True, "state": "idle", "detail": ""}
    await runtime.shutdown()


@pytest.mark.asyncio
async def test_the_settings_route_saves_the_id_in_preferences_and_the_secret_in_the_credential_store_and_never_returns_it(tmp_path, monkeypatch):
    holder = SubstrateSettings()

    class Prefs:
        substrate = holder

    monkeypatch.setattr("api.routes.substrate_routes.load_preferences", lambda: Prefs)
    monkeypatch.setattr("api.routes.substrate_routes.update_preferences", lambda mutate: mutate(Prefs))
    credentials = FakeCredentials()
    runtime = make_runtime(tmp_path, holder, credentials)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_with(runtime, as_host=True)), base_url="http://test") as client:
        reply = await client.put("/api/v1/substrate/settings", json={"google_client_id": " cid ", "google_client_secret": "the-secret"})
        assert reply.status_code == 200
        body = reply.json()
        assert body["settings"]["google_client_id"] == "cid" and body["google_drive"]["has_secret"] is True
        assert "the-secret" not in reply.text and credentials.items[GOOGLE_SECRET_KEY] == "the-secret"
        assert holder.oauth_client_id_overrides["google_drive"] == "cid"
        cleared = await client.put("/api/v1/substrate/settings", json={"google_client_secret": ""})
        assert cleared.json()["google_drive"]["has_secret"] is False and GOOGLE_SECRET_KEY not in credentials.items
        missing = await client.post("/api/v1/substrate/google-drive/connect")
        assert missing.status_code == 422
        assert (await client.post("/api/v1/substrate/google-drive/disconnect")).status_code == 200
    await runtime.shutdown()
