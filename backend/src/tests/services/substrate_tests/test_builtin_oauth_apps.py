"""Sign in with one button: the shared-storage sign-ins use Basil's own registered apps unless the person supplies theirs (Companion 18)."""

import asyncio
import sys
import types

import pytest

from api.core.models.preference_models.substrate import SubstrateSettings
from api.services.substrate.runtime import GOOGLE_SECRET_KEY, build_registry
from api.services.substrate.transport import dropbox_oauth, google_oauth, oauth_clients
from api.services.substrate.transport.dropbox_oauth import DropboxTokens
from api.services.substrate.transport.google_drive import GoogleDriveTransport

from .test_runtime_and_routes import FakeCredentials, make_runtime


@pytest.fixture
def builtin_apps(monkeypatch):
    monkeypatch.setattr(oauth_clients, "BUILTIN_DROPBOX_APP_KEY", "basil-dropbox-key")
    monkeypatch.setattr(oauth_clients, "BUILTIN_GOOGLE_CLIENT_ID", "basil-google-id")
    monkeypatch.setattr(oauth_clients, "BUILTIN_GOOGLE_CLIENT_SECRET", "basil-google-secret")


def test_the_resolvers_prefer_the_persons_own_app_and_never_mix_an_id_with_another_apps_secret(builtin_apps):
    assert oauth_clients.dropbox_client_id("") == ("basil-dropbox-key", False)
    assert oauth_clients.dropbox_client_id("  mine  ") == ("mine", True)
    assert oauth_clients.google_client("", lambda: "stored-secret") == ("basil-google-id", "basil-google-secret", False)
    assert oauth_clients.google_client(" mine ", lambda: " stored ") == ("mine", "stored", True)
    assert oauth_clients.google_client("mine", lambda: None) == ("mine", "", True)


def test_the_registry_builds_a_drive_transport_with_no_setup_when_basil_ships_an_app(builtin_apps):
    transport, diagnostic = build_registry(FakeCredentials()).create("google_drive", SubstrateSettings(enabled=True, transport="google_drive"))
    assert isinstance(transport, GoogleDriveTransport) and diagnostic == ""


def test_an_own_google_id_without_its_own_secret_does_not_fall_back_to_basils_secret(builtin_apps):
    settings = SubstrateSettings(enabled=True, transport="google_drive", oauth_client_id_overrides={"google_drive": "mine"})
    transport, diagnostic = build_registry(FakeCredentials()).create("google_drive", settings)
    assert transport is None and diagnostic == "Google Drive is chosen but not signed in yet. Choose Sign in with Google below."


@pytest.mark.asyncio
async def test_google_sign_in_with_no_typed_settings_uses_basils_app(tmp_path, monkeypatch, builtin_apps):
    runtime = make_runtime(tmp_path, SubstrateSettings(enabled=False, transport="google_drive"), FakeCredentials())
    seen = {}
    approved = asyncio.Event()

    async def fake_connect(client_id, client_secret, store, client, open_browser, **_kwargs):
        seen["pair"] = (client_id, client_secret)
        open_browser("https://accounts.google.com/o/oauth2/v2/auth")
        await approved.wait()
        store.save(DropboxTokens("access", "refresh", 9e12))

    monkeypatch.setattr(google_oauth, "connect_interactively", fake_connect)
    status = runtime.google_status()
    assert status["built_in"] is True and status["using_own_app"] is False and status["signed_in"] is False
    await runtime.begin_google_sign_in()
    approved.set()
    await asyncio.wait_for(runtime._sign_in_task, 5)
    assert seen["pair"] == ("basil-google-id", "basil-google-secret")
    assert runtime.google_status()["signed_in"] is True
    await runtime.shutdown()


@pytest.mark.asyncio
async def test_dropbox_sign_in_with_no_typed_settings_uses_basils_app_key(tmp_path, monkeypatch, builtin_apps):
    runtime = make_runtime(tmp_path, SubstrateSettings(enabled=False, transport="dropbox"))
    seen = {}

    async def fake_connect(client_id, store, client, open_browser, **_kwargs):
        seen["key"] = client_id
        open_browser("https://www.dropbox.com/oauth2/authorize")
        store.save(DropboxTokens("access", "refresh", 9e12))

    monkeypatch.setattr(dropbox_oauth, "connect_interactively", fake_connect)
    assert runtime.dropbox_status()["built_in"] is True and runtime.dropbox_status()["using_own_app"] is False
    await runtime.begin_dropbox_sign_in()
    await asyncio.wait_for(runtime._sign_in_task, 5)
    assert seen["key"] == "basil-dropbox-key" and runtime.dropbox_status()["signed_in"] is True
    await runtime.shutdown()


def _reload_oauth_clients():
    import importlib

    return importlib.reload(oauth_clients)


def test_the_two_public_values_are_in_source_and_the_secret_is_not(monkeypatch):
    monkeypatch.delenv("BASIL_GOOGLE_CLIENT_SECRET", raising=False)
    monkeypatch.delitem(sys.modules, "api.services.substrate.transport._release_oauth_secrets", raising=False)
    fresh = _reload_oauth_clients()
    assert fresh.BUILTIN_DROPBOX_APP_KEY and fresh.BUILTIN_GOOGLE_CLIENT_ID.endswith(".apps.googleusercontent.com")
    assert fresh.BUILTIN_GOOGLE_CLIENT_SECRET == ""
    assert GOOGLE_SECRET_KEY


def test_the_environment_supplies_the_secret_for_a_source_build(monkeypatch):
    monkeypatch.setenv("BASIL_GOOGLE_CLIENT_SECRET", "  from-environment  ")
    assert _reload_oauth_clients().BUILTIN_GOOGLE_CLIENT_SECRET == "from-environment"


def test_the_release_build_file_supplies_the_secret_and_the_environment_still_wins(monkeypatch):
    monkeypatch.delenv("BASIL_GOOGLE_CLIENT_SECRET", raising=False)
    release_module = types.ModuleType("api.services.substrate.transport._release_oauth_secrets")
    release_module.GOOGLE_CLIENT_SECRET = "from-release-file"
    monkeypatch.setitem(sys.modules, "api.services.substrate.transport._release_oauth_secrets", release_module)
    assert _reload_oauth_clients().BUILTIN_GOOGLE_CLIENT_SECRET == "from-release-file"
    monkeypatch.setenv("BASIL_GOOGLE_CLIENT_SECRET", "from-environment")
    assert _reload_oauth_clients().BUILTIN_GOOGLE_CLIENT_SECRET == "from-environment"


def test_a_build_without_the_secret_reports_no_built_in_google_app(tmp_path):
    runtime = make_runtime(tmp_path, SubstrateSettings(enabled=False, transport="google_drive"), FakeCredentials())
    status = runtime.google_status()
    assert status["built_in"] is False and status["using_own_app"] is False
    with pytest.raises(ValueError, match="no Google app"):
        asyncio.run(runtime.begin_google_sign_in())
