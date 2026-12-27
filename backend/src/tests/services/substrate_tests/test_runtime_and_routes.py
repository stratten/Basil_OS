"""The runtime builds the service from preferences, and the routes drive it. Host-only access is enforced by the real dependency."""

import asyncio
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from api.core.models.preference_models.substrate import SubstrateSettings
from api.core.preferences import preferences_io
from api.core.security.backend_request_guard import require_host_credential
from api.routes.substrate_routes import router
from api.services.substrate.runtime import SubstrateRuntime

from .test_executor_and_service import FakeTasks, snapshot
from .test_store_and_identity import FakeVault
from api.services.substrate.loopback_adapter import LoopbackClient


class NoBackend(LoopbackClient):
    """The runtime talks to Basil's routes through this; these tests have no task backend."""

    def __init__(self) -> None:
        pass

    async def call(self, method, path, *, json=None, params=None):
        return 404, {"detail": "no backend in this test"}

    async def close(self) -> None:
        return None


class FakeCredentials:
    def __init__(self) -> None:
        self.items = {}

    def read(self, key):
        return self.items.get(key)

    def save(self, key, value):
        self.items[key] = value

    def delete(self, key):
        self.items.pop(key, None)


def make_runtime(tmp_path: Path, settings: SubstrateSettings, credentials=None) -> SubstrateRuntime:
    return SubstrateRuntime(
        tmp_path / "substrate.sqlite3", lambda: settings, vault=FakeVault(), credential_store=credentials or FakeCredentials(), loopback=NoBackend(),
    )


@pytest.mark.asyncio
async def test_off_by_default_builds_nothing(tmp_path):
    runtime = make_runtime(tmp_path, SubstrateSettings())
    await runtime.configure()
    assert runtime.service is None and runtime.state == "off"


@pytest.mark.asyncio
async def test_enabled_local_folder_publishes_and_disabling_stops_it(tmp_path):
    folder = tmp_path / "shared"
    folder.mkdir()
    settings = SubstrateSettings(enabled=True, transport="local_folder", local_folder_path=str(folder))
    runtime = make_runtime(tmp_path, settings)
    await runtime.configure()
    assert runtime.state == "running" and runtime.service is not None
    await runtime.service.run_once()
    published = sorted(path.name for path in folder.rglob("*.json"))
    assert "manifest.json" in published and any(name.endswith(".json") for name in published)
    settings.enabled = False
    await runtime.configure()
    assert runtime.service is None and runtime.state == "off"
    await runtime.shutdown()


@pytest.mark.asyncio
async def test_missing_folder_or_unknown_transport_is_a_diagnostic_not_a_crash(tmp_path):
    runtime = make_runtime(tmp_path, SubstrateSettings(enabled=True, transport="local_folder", local_folder_path=""))
    await runtime.configure()
    assert runtime.state == "error" and runtime.detail == "No shared folder is chosen yet. Choose a folder below."
    runtime = make_runtime(tmp_path, SubstrateSettings(enabled=True, transport="dropbox"))
    await runtime.configure()
    assert runtime.state == "error" and runtime.detail.startswith("Dropbox is chosen but not signed in yet.")
    runtime = make_runtime(tmp_path, SubstrateSettings(enabled=True, transport="onedrive"))
    await runtime.configure()
    assert runtime.state == "error" and "not available" in runtime.detail


@pytest.mark.asyncio
async def test_folder_access_setting_keeps_a_standing_offer_and_clearing_it_withdraws_it(tmp_path):
    folder = tmp_path / "shared"
    folder.mkdir()
    settings = SubstrateSettings(enabled=True, transport="local_folder", local_folder_path=str(folder), trust_folder_access=True)
    runtime = make_runtime(tmp_path, settings)
    await runtime.configure()
    await runtime.service.run_once()
    assert runtime.service.pairing.active_session().trust_level == "folder_access"
    assert any(path.parent.name == "offers" for path in folder.rglob("*.json"))
    settings.trust_folder_access = False
    await runtime.service.run_once()
    assert runtime.service.pairing.active_session() is None
    assert not any(path.parent.name == "offers" for path in folder.rglob("*.json"))
    await runtime.shutdown()


@pytest.mark.asyncio
async def test_encrypt_setting_turns_encryption_on_and_off(tmp_path):
    folder = tmp_path / "shared"
    folder.mkdir()
    settings = SubstrateSettings(enabled=True, transport="local_folder", local_folder_path=str(folder), encrypt_documents=True)
    runtime = make_runtime(tmp_path, settings)
    await runtime.configure()
    assert runtime.service.keyring.current() is not None
    settings.encrypt_documents = False
    await runtime.configure()
    assert runtime.service.keyring.current() is None
    await runtime.shutdown()


def app_with(runtime, *, as_host: bool) -> FastAPI:
    app = FastAPI()
    app.include_router(router)
    app.state.substrate_runtime = runtime
    if as_host:
        app.dependency_overrides[require_host_credential] = lambda: None
    return app


@pytest.mark.asyncio
async def test_routes_refuse_everyone_but_the_host(tmp_path):
    runtime = make_runtime(tmp_path, SubstrateSettings())
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_with(runtime, as_host=False)), base_url="http://test") as client:
        for method, path in (("GET", "/api/v1/substrate/status"), ("PUT", "/api/v1/substrate/settings"), ("POST", "/api/v1/substrate/pairing/start"),
                             ("POST", "/api/v1/substrate/peers/x/revoke")):
            response = await client.request(method, path, json={})
            assert response.status_code == 403, (method, path)


@pytest.mark.asyncio
async def test_settings_route_validates_saves_and_applies(tmp_path, monkeypatch):
    saved = {}
    holder = SubstrateSettings()

    class Prefs:
        substrate = holder

    monkeypatch.setattr("api.routes.substrate_routes.load_preferences", lambda: Prefs)
    monkeypatch.setattr("api.routes.substrate_routes.update_preferences", lambda mutate: mutate(Prefs))
    runtime = make_runtime(tmp_path, holder)
    folder = tmp_path / "shared"
    folder.mkdir()
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app_with(runtime, as_host=True)), base_url="http://test") as client:
        bad = await client.put("/api/v1/substrate/settings", json={"transport": "carrier-pigeon"})
        assert bad.status_code == 422
        extra = await client.put("/api/v1/substrate/settings", json={"surprise": True})
        assert extra.status_code == 422
        ok = await client.put("/api/v1/substrate/settings", json={"enabled": True, "transport": "local_folder", "local_folder_path": str(folder),
                                                                  "dropbox_app_key": " abc "})
        assert ok.status_code == 200
        body = ok.json()
        assert body["state"] == "running" and body["settings"]["enabled"] is True and body["settings"]["dropbox_app_key"] == "abc"
        await runtime.service.run_once()
        started = await client.post("/api/v1/substrate/pairing/start", json={"trust_level": "confirm"})
        code = started.json()["pairing"]["code"]
        assert len(code) == 6
        assert (await client.post("/api/v1/substrate/pairing/start", json={"trust_level": "anyone"})).status_code == 422
        assert (await client.post("/api/v1/substrate/pairing/confirm", json={"request_id": "nope"})).status_code == 404
        assert (await client.post("/api/v1/substrate/peers/unknown/revoke")).status_code == 404
        stopped = await client.post("/api/v1/substrate/pairing/stop")
        assert stopped.json()["pairing"] is None
    await runtime.shutdown()


@pytest.mark.asyncio
async def test_dropbox_sign_in_hands_back_the_page_then_stores_tokens_and_rebuilds(tmp_path, monkeypatch):
    from api.services.substrate.transport import dropbox_oauth

    approved = asyncio.Event()

    async def fake_connect(client_id, store, client, open_browser, **kwargs):
        assert client_id == "app-key"
        open_browser("https://www.dropbox.com/oauth2/authorize?client_id=app-key")
        await approved.wait()
        store.save(dropbox_oauth.DropboxTokens("access", "refresh", 9e12))

    monkeypatch.setattr(dropbox_oauth, "connect_interactively", fake_connect)
    credentials = FakeCredentials()
    settings = SubstrateSettings(enabled=False, transport="dropbox", oauth_client_id_overrides={"dropbox": "app-key"})
    runtime = make_runtime(tmp_path, settings, credentials)
    assert runtime.dropbox_status() == {"signed_in": False, "built_in": False, "using_own_app": True, "state": "idle", "detail": ""}
    url = await runtime.begin_dropbox_sign_in()
    assert url.startswith("https://www.dropbox.com/oauth2/authorize")
    assert runtime.dropbox_status()["state"] == "waiting" and runtime.dropbox_status()["signed_in"] is False
    approved.set()
    await runtime._sign_in_task
    assert runtime.dropbox_status() == {"signed_in": True, "built_in": False, "using_own_app": True, "state": "connected", "detail": ""}
    assert "access" in credentials.items["substrate.dropbox.tokens"]
    await runtime.shutdown()


@pytest.mark.asyncio
async def test_dropbox_sign_in_needs_an_app_key_and_reports_failures(tmp_path, monkeypatch):
    from api.services.substrate.transport import dropbox_oauth

    runtime = make_runtime(tmp_path, SubstrateSettings(transport="dropbox"))
    with pytest.raises(ValueError, match="app key"):
        await runtime.begin_dropbox_sign_in()

    async def broken(client_id, store, client, open_browser, **kwargs):
        raise dropbox_oauth.LoopbackError("Dropbox sign-in was not approved: access_denied")

    monkeypatch.setattr(dropbox_oauth, "connect_interactively", broken)
    runtime = make_runtime(tmp_path, SubstrateSettings(transport="dropbox", oauth_client_id_overrides={"dropbox": "k"}))
    with pytest.raises(ValueError, match="not approved"):
        await runtime.begin_dropbox_sign_in()
    assert runtime.dropbox_status()["state"] == "failed" and "not approved" in runtime.dropbox_status()["detail"]


@pytest.mark.asyncio
async def test_sign_out_forgets_the_tokens_and_a_second_attempt_cancels_the_first(tmp_path, monkeypatch):
    from api.services.substrate.transport import dropbox_oauth

    async def waits_forever(client_id, store, client, open_browser, **kwargs):
        open_browser("https://www.dropbox.com/oauth2/authorize?x=1")
        await asyncio.sleep(3600)

    monkeypatch.setattr(dropbox_oauth, "connect_interactively", waits_forever)
    credentials = FakeCredentials()
    credentials.save("substrate.dropbox.tokens", '{"access_token": "a", "refresh_token": "r", "expires_at": 1}')
    runtime = make_runtime(tmp_path, SubstrateSettings(transport="dropbox", oauth_client_id_overrides={"dropbox": "k"}), credentials)
    assert runtime.dropbox_status()["signed_in"] is True
    await runtime.begin_dropbox_sign_in()
    first = runtime._sign_in_task
    await runtime.begin_dropbox_sign_in()
    assert first.cancelled() or first.done() and runtime._sign_in_task is not first

    async def revoke_without_network(self):
        self._store.clear()

    monkeypatch.setattr(dropbox_oauth.DropboxAuth, "revoke", revoke_without_network)
    await runtime.sign_out_dropbox()
    assert runtime.dropbox_status() == {"signed_in": False, "built_in": False, "using_own_app": True, "state": "idle", "detail": ""}
    await runtime.shutdown()
