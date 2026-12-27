"""Keeps every substrate test independent of the OAuth apps Basil ships with, so a test only has a built-in app when it asks for one."""

import pytest

from api.services.substrate.transport import oauth_clients


@pytest.fixture(autouse=True)
def no_builtin_oauth_apps(monkeypatch):
    monkeypatch.setattr(oauth_clients, "BUILTIN_DROPBOX_APP_KEY", "")
    monkeypatch.setattr(oauth_clients, "BUILTIN_GOOGLE_CLIENT_ID", "")
    monkeypatch.setattr(oauth_clients, "BUILTIN_GOOGLE_CLIENT_SECRET", "")
