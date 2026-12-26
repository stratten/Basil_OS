"""Dropbox OAuth 2 with PKCE for a public client (Companion 14). No client secret exists anywhere in Basil.

The desktop sends the person to dropbox.com in their own browser and receives the authorization code on a loopback address, which is the only non-HTTPS redirect Dropbox accepts for the code flow.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import json
import secrets
import time
from dataclasses import dataclass
from typing import Callable, Optional, Protocol, Sequence
from urllib.parse import parse_qs, urlencode, urlsplit

import httpx

from .base import AuthRequired, PermanentTransportError, TransientTransportError

AUTHORIZE_URL = "https://www.dropbox.com/oauth2/authorize"
TOKEN_URL = "https://api.dropboxapi.com/oauth2/token"
REVOKE_URL = "https://api.dropboxapi.com/2/auth/token/revoke"
SCOPES = ("files.metadata.read", "files.content.read", "files.content.write")
LOOPBACK_PORTS = tuple(range(53682, 53690))
CALLBACK_PATH = "/callback"
ACCESS_TOKEN_MARGIN_S = 60.0
MAX_REQUEST_BYTES = 16 * 1024


@dataclass(frozen=True)
class DropboxTokens:
    access_token: str
    refresh_token: str
    expires_at: float  # epoch seconds


class TokenStore(Protocol):
    def load(self) -> Optional[DropboxTokens]: ...

    def save(self, tokens: DropboxTokens) -> None: ...

    def clear(self) -> None: ...


class MemoryTokenStore:
    def __init__(self, tokens: Optional[DropboxTokens] = None) -> None:
        self._tokens = tokens

    def load(self) -> Optional[DropboxTokens]:
        return self._tokens

    def save(self, tokens: DropboxTokens) -> None:
        self._tokens = tokens

    def clear(self) -> None:
        self._tokens = None


class CredentialTokenStore:
    """Keeps the tokens in the repository's credential store (the OS keychain, or the app's vault when the app hosts credentials)."""

    def __init__(self, credential_store, key: str = "substrate.dropbox.tokens") -> None:
        self._store = credential_store
        self._key = key

    def load(self) -> Optional[DropboxTokens]:
        raw = self._store.read(self._key)
        if not raw:
            return None
        try:
            data = json.loads(raw)
            return DropboxTokens(str(data["access_token"]), str(data["refresh_token"]), float(data["expires_at"]))
        except (ValueError, KeyError, TypeError):
            return None

    def save(self, tokens: DropboxTokens) -> None:
        self._store.save(self._key, json.dumps({"access_token": tokens.access_token, "refresh_token": tokens.refresh_token, "expires_at": tokens.expires_at}))

    def clear(self) -> None:
        self._store.delete(self._key)


# PKCE (RFC 7636)

def generate_code_verifier() -> str:
    """64 random bytes, URL-safe base64, 86 characters: inside the 43 to 128 range and the unreserved alphabet Dropbox requires."""
    return secrets.token_urlsafe(64)


def code_challenge(verifier: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")


def build_authorize_url(client_id: str, redirect_uri: str, challenge: str, state: str, scopes: Sequence[str] = SCOPES) -> str:
    query = {
        "client_id": client_id,
        "response_type": "code",
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "token_access_type": "offline",
        "redirect_uri": redirect_uri,
        "state": state,
        "scope": " ".join(scopes),
    }
    return f"{AUTHORIZE_URL}?{urlencode(query)}"


def _tokens_from_response(payload: dict, now: float, previous_refresh_token: Optional[str] = None) -> DropboxTokens:
    refresh = payload.get("refresh_token") or previous_refresh_token
    if not payload.get("access_token") or not refresh:
        raise PermanentTransportError("the token response did not include the expected tokens")
    return DropboxTokens(str(payload["access_token"]), str(refresh), now + float(payload.get("expires_in", 14400)))


async def _post_token_form(client: httpx.AsyncClient, form: dict) -> httpx.Response:
    try:
        return await client.post(TOKEN_URL, data=form)
    except httpx.HTTPError as exc:
        raise TransientTransportError("offline") from exc


async def exchange_code(client: httpx.AsyncClient, client_id: str, code: str, verifier: str, redirect_uri: str, clock: Callable[[], float] = time.time) -> DropboxTokens:
    response = await _post_token_form(client, {"grant_type": "authorization_code", "code": code, "client_id": client_id, "code_verifier": verifier, "redirect_uri": redirect_uri})
    if response.status_code != 200:
        raise AuthRequired(f"Dropbox refused the authorization code (HTTP {response.status_code})") if response.status_code in (400, 401) else TransientTransportError(f"token endpoint returned HTTP {response.status_code}")
    return _tokens_from_response(response.json(), clock())


class DropboxAuth:
    """Hands out a valid access token and refreshes it when it is about to expire. One refresh at a time, however many requests are waiting."""

    def __init__(self, client_id: str, store: TokenStore, client: httpx.AsyncClient, clock: Callable[[], float] = time.time) -> None:
        self._client_id = client_id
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
        """Returns a usable token. ``stale`` is a token the server just rejected: it forces a refresh unless another request already replaced it."""
        async with self._lock:
            tokens = self._current()
            if tokens is None:
                raise AuthRequired("Dropbox is not connected")
            expired = self._clock() + ACCESS_TOKEN_MARGIN_S >= tokens.expires_at
            rejected = stale is not None and stale == tokens.access_token
            if expired or rejected:
                tokens = await self._refresh(tokens)
            return tokens.access_token

    async def _refresh(self, tokens: DropboxTokens) -> DropboxTokens:
        response = await _post_token_form(self._client, {"grant_type": "refresh_token", "refresh_token": tokens.refresh_token, "client_id": self._client_id})
        if response.status_code == 200:
            refreshed = _tokens_from_response(response.json(), self._clock(), tokens.refresh_token)
            self._store.save(refreshed)
            self._tokens = refreshed
            return refreshed
        if response.status_code in (400, 401):
            # The refresh token was revoked or is no longer valid. Retrying cannot help; the person has to connect again.
            self._store.clear()
            self._tokens = None
            raise AuthRequired("Dropbox access was revoked or expired")
        raise TransientTransportError(f"token endpoint returned HTTP {response.status_code}")

    async def revoke(self) -> None:
        """Best effort: tells Dropbox to invalidate the token, then forgets it locally whatever the answer was."""
        async with self._lock:
            tokens = self._current()
            self._store.clear()
            self._tokens = None
        if tokens is None:
            return
        try:
            await self._client.post(REVOKE_URL, headers={"Authorization": f"Bearer {tokens.access_token}"})
        except httpx.HTTPError:
            pass


class LoopbackError(Exception):
    pass


class LoopbackReceiver:
    """Listens on 127.0.0.1 for the single redirect the provider sends after the person approves. Accepts only the expected path, and only a matching state."""

    def __init__(self, ports: Sequence[int] = LOOPBACK_PORTS, provider: str = "Dropbox") -> None:
        self._ports = tuple(ports)
        self._provider = provider
        self._server: Optional[asyncio.AbstractServer] = None
        self._result: "asyncio.Future[str]" = asyncio.get_running_loop().create_future()
        self._expected_state = ""
        self.redirect_uri = ""

    async def start(self, expected_state: str) -> str:
        self._expected_state = expected_state
        for port in self._ports:
            try:
                self._server = await asyncio.start_server(self._handle, "127.0.0.1", port)
            except OSError:
                continue
            bound = self._server.sockets[0].getsockname()[1]
            self.redirect_uri = f"http://127.0.0.1:{bound}{CALLBACK_PATH}"
            return self.redirect_uri
        raise LoopbackError(f"no loopback port is free for the {self._provider} sign-in")

    async def wait_for_code(self, timeout_s: float = 300.0) -> str:
        try:
            return await asyncio.wait_for(asyncio.shield(self._result), timeout_s)
        except asyncio.TimeoutError as exc:
            raise LoopbackError(f"the {self._provider} sign-in was not completed in time") from exc

    async def close(self) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        status, body = "400 Bad Request", "This request was not expected."
        try:
            head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 10)
            if len(head) <= MAX_REQUEST_BYTES:
                request_line = head.split(b"\r\n", 1)[0].decode("ascii", "replace").split(" ")
                if len(request_line) == 3 and request_line[0] == "GET":
                    target = urlsplit(request_line[1])
                    if target.path != CALLBACK_PATH:
                        status, body = "404 Not Found", "Not found."
                    else:
                        status, body = self._accept(parse_qs(target.query))
        except (asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError):
            pass
        payload = f"<!doctype html><meta charset=utf-8><title>Basil</title><p>{body}</p>".encode()
        writer.write(f"HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {len(payload)}\r\nConnection: close\r\n\r\n".encode() + payload)
        try:
            await writer.drain()
        except ConnectionError:
            pass
        writer.close()

    def _accept(self, query: dict) -> tuple[str, str]:
        if self._result.done():
            return "400 Bad Request", "This sign-in was already completed."
        state = (query.get("state") or [""])[0]
        if not hmac.compare_digest(state.encode(), self._expected_state.encode()):
            return "400 Bad Request", "This sign-in link does not belong to this session. Start again from Basil."
        if "error" in query:
            self._result.set_exception(LoopbackError(f"{self._provider} sign-in was not approved: {(query.get('error') or [''])[0]}"))
            return "200 OK", f"{self._provider} sign-in was not approved. You can close this tab."
        code = (query.get("code") or [""])[0]
        if not code:
            return "400 Bad Request", "The sign-in response had no code."
        self._result.set_result(code)
        return "200 OK", f"Basil is connected to {self._provider}. You can close this tab."


async def connect_interactively(client_id: str, store: TokenStore, client: httpx.AsyncClient, open_browser: Callable[[str], object], *, ports: Sequence[int] = LOOPBACK_PORTS, timeout_s: float = 300.0, clock: Callable[[], float] = time.time) -> DropboxTokens:
    """The desktop sign-in: start the loopback listener, open the authorization page, wait for the code, exchange it, store the tokens."""
    receiver = LoopbackReceiver(ports)
    verifier = generate_code_verifier()
    state = secrets.token_urlsafe(24)
    try:
        redirect_uri = await receiver.start(state)
        open_browser(build_authorize_url(client_id, redirect_uri, code_challenge(verifier), state))
        code = await receiver.wait_for_code(timeout_s)
    finally:
        await receiver.close()
    tokens = await exchange_code(client, client_id, code, verifier, redirect_uri, clock)
    store.save(tokens)
    return tokens
