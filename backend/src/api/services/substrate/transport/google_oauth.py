"""Google OAuth 2 for the Drive transport (Companion 18). A desktop-type client with PKCE; the client secret Google issues for a desktop client is not confidential, but Basil still keeps it out of the repository and takes it from settings.

Only the two narrow Drive scopes are ever requested: `drive.file` (files the app created) and `drive.appdata` (the app's hidden data folder).
"""

from __future__ import annotations

import asyncio
import secrets
import time
from typing import Callable, Optional, Sequence
from urllib.parse import urlencode

import httpx

from .base import AuthRequired, PermanentTransportError, TransientTransportError
from .dropbox_oauth import LOOPBACK_PORTS, DropboxTokens, LoopbackReceiver, TokenStore, code_challenge, generate_code_verifier

AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
SCOPES = ("https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/drive.appdata")
ACCESS_TOKEN_MARGIN_S = 60.0

__all__ = ["AUTHORIZE_URL", "TOKEN_URL", "REVOKE_URL", "SCOPES", "GoogleAuth", "build_authorize_url", "exchange_code", "connect_interactively", "generate_code_verifier", "code_challenge"]


def build_authorize_url(client_id: str, redirect_uri: str, challenge: str, state: str, scopes: Sequence[str] = SCOPES, login_hint: Optional[str] = None) -> str:
    query = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": " ".join(scopes),
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
    }
    if login_hint:
        query["login_hint"] = login_hint
    return f"{AUTHORIZE_URL}?{urlencode(query)}"


def _tokens(payload: dict, now: float, previous_refresh_token: Optional[str] = None) -> DropboxTokens:
    refresh = payload.get("refresh_token") or previous_refresh_token
    if not payload.get("access_token") or not refresh:
        raise PermanentTransportError("the token response did not include the expected tokens")
    return DropboxTokens(str(payload["access_token"]), str(refresh), now + float(payload.get("expires_in", 3600)))


async def _post(client: httpx.AsyncClient, form: dict) -> httpx.Response:
    try:
        return await client.post(TOKEN_URL, data=form)
    except httpx.HTTPError as exc:
        raise TransientTransportError("offline") from exc


async def exchange_code(client: httpx.AsyncClient, client_id: str, client_secret: str, code: str, verifier: str, redirect_uri: str, clock: Callable[[], float] = time.time) -> DropboxTokens:
    response = await _post(client, {"grant_type": "authorization_code", "code": code, "client_id": client_id, "client_secret": client_secret, "code_verifier": verifier, "redirect_uri": redirect_uri})
    if response.status_code != 200:
        if response.status_code in (400, 401):
            raise AuthRequired(f"Google refused the authorization code (HTTP {response.status_code})")
        raise TransientTransportError(f"token endpoint returned HTTP {response.status_code}")
    return _tokens(response.json(), clock())


class GoogleAuth:
    """Hands out a valid access token and refreshes it before it expires. One refresh at a time, however many requests are waiting."""

    def __init__(self, client_id: str, client_secret: str, store: TokenStore, client: httpx.AsyncClient, clock: Callable[[], float] = time.time) -> None:
        self._client_id = client_id
        self._client_secret = client_secret
        self._store = store
        self._client = client
        self._clock = clock
        self._lock = asyncio.Lock()
        self._tokens: Optional[DropboxTokens] = None

    def _current(self) -> Optional[DropboxTokens]:
        if self._tokens is None:
            self._tokens = self._store.load()
        return self._tokens

    async def access_token(self, *, stale: Optional[str] = None) -> str:
        """``stale`` is a token the server just rejected: it forces a refresh unless another request already replaced it."""
        async with self._lock:
            tokens = self._current()
            if tokens is None:
                raise AuthRequired("Google Drive is not connected")
            expired = self._clock() + ACCESS_TOKEN_MARGIN_S >= tokens.expires_at
            rejected = stale is not None and stale == tokens.access_token
            if expired or rejected:
                tokens = await self._refresh(tokens)
            return tokens.access_token

    async def _refresh(self, tokens: DropboxTokens) -> DropboxTokens:
        response = await _post(self._client, {"grant_type": "refresh_token", "refresh_token": tokens.refresh_token, "client_id": self._client_id, "client_secret": self._client_secret})
        if response.status_code == 200:
            refreshed = _tokens(response.json(), self._clock(), tokens.refresh_token)
            self._store.save(refreshed)
            self._tokens = refreshed
            return refreshed
        if response.status_code in (400, 401):
            self._store.clear()
            self._tokens = None
            raise AuthRequired("Google Drive access was revoked or expired")
        raise TransientTransportError(f"token endpoint returned HTTP {response.status_code}")

    async def revoke(self) -> None:
        """Best effort: tells Google to forget the grant, then clears the stored tokens whatever Google answers."""
        tokens = self._current()
        try:
            if tokens is not None:
                await self._client.post(REVOKE_URL, data={"token": tokens.refresh_token})
        except httpx.HTTPError:
            pass
        finally:
            self._store.clear()
            self._tokens = None


async def connect_interactively(client_id: str, client_secret: str, store: TokenStore, client: httpx.AsyncClient, open_browser: Callable[[str], object], *, ports: Sequence[int] = LOOPBACK_PORTS, timeout_s: float = 300.0, login_hint: Optional[str] = None, clock: Callable[[], float] = time.time) -> DropboxTokens:
    """The desktop sign-in: start the loopback listener, open Google's consent page, wait for the code, exchange it, store the tokens. Google allows any loopback port for a desktop client, so nothing needs registering."""
    receiver = LoopbackReceiver(ports, provider="Google Drive")
    verifier = generate_code_verifier()
    state = secrets.token_urlsafe(24)
    try:
        redirect_uri = await receiver.start(state)
        open_browser(build_authorize_url(client_id, redirect_uri, code_challenge(verifier), state, login_hint=login_hint))
        code = await receiver.wait_for_code(timeout_s)
    finally:
        await receiver.close()
    tokens = await exchange_code(client, client_id, client_secret, code, verifier, redirect_uri, clock)
    store.save(tokens)
    return tokens
