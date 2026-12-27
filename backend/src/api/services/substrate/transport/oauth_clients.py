"""Basil's own OAuth app registrations for the shared-storage sign-ins (Companion 18).

A person signs in with one button. The Dropbox app key and the Google client ID identify Basil to the provider and are public, so they live in this file. Google issues even a desktop-type client a secret and requires it in the token exchange. Google's guidance for installed apps is that this secret cannot be kept confidential, but it is still a credential, so it stays out of version control: an official release build writes it into the bundle at packaging time (`build/scripts/inject_release_oauth_secrets.sh`), and a developer can export `BASIL_GOOGLE_CLIENT_SECRET`. A build without it has no built-in Google app, and the person uses "Use my own Google app". A fork must register its own apps and replace the two public values, as TRADEMARK.md requires for the update feed and signing key.

A client ID typed into Work from Anywhere under "Use my own app" always wins, and then only the secret saved with it is used, so an ID is never paired with a secret from a different app.
"""

from __future__ import annotations

import os
from typing import Callable, Optional, Tuple

BUILTIN_DROPBOX_APP_KEY = "yfrnhb5urwtbi6s"
BUILTIN_GOOGLE_CLIENT_ID = "34858138073-6eo1t0rmfq3m5u7v0e2dde4j62t283eo.apps.googleusercontent.com"


def _release_google_client_secret() -> str:
    """The environment wins so a developer can test a source build. Otherwise the module the release build wrote into the bundle, which does not exist in a source tree."""
    from_environment = os.environ.get("BASIL_GOOGLE_CLIENT_SECRET", "").strip()
    if from_environment:
        return from_environment
    try:
        from ._release_oauth_secrets import GOOGLE_CLIENT_SECRET
    except ImportError:
        return ""
    return str(GOOGLE_CLIENT_SECRET).strip()


BUILTIN_GOOGLE_CLIENT_SECRET = _release_google_client_secret()


def dropbox_client_id(override: str) -> Tuple[str, bool]:
    """Returns (app key, True when it is the person's own app). An empty key means no Dropbox app is configured."""
    own = override.strip()
    return (own, True) if own else (BUILTIN_DROPBOX_APP_KEY, False)


def google_client(override_id: str, read_own_secret: Callable[[], Optional[str]]) -> Tuple[str, str, bool]:
    """Returns (client ID, client secret, True when it is the person's own app). Either value is empty when that app is not fully configured."""
    own = override_id.strip()
    if own:
        return own, (read_own_secret() or "").strip(), True
    return BUILTIN_GOOGLE_CLIENT_ID, BUILTIN_GOOGLE_CLIENT_SECRET, False
