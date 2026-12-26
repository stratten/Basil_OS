"""Dropbox OAuth with PKCE (Companion 14): the RFC 7636 vector, the authorization URL, the loopback receiver and the full desktop sign-in against a fake token endpoint."""

import asyncio
import re
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from api.services.substrate.transport.base import AuthRequired, TransientTransportError
from api.services.substrate.transport.dropbox_oauth import (
    CALLBACK_PATH,
    SCOPES,
    CredentialTokenStore,
    DropboxTokens,
    LoopbackError,
    LoopbackReceiver,
    build_authorize_url,
    code_challenge,
    connect_interactively,
    exchange_code,
    generate_code_verifier,
)

from .dropbox_fake import FakeDropbox, make_client

def test_the_rfc_7636_appendix_b_vector_matches():
    assert code_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"


def test_verifiers_are_in_range_unique_and_use_only_the_allowed_characters():
    verifiers = {generate_code_verifier() for _ in range(200)}
    assert len(verifiers) == 200
    assert all(43 <= len(v) <= 128 and re.fullmatch(r"[0-9a-zA-Z\-._~]+", v) for v in verifiers)


def test_the_authorization_url_carries_pkce_offline_access_state_and_the_least_scopes():
    url = build_authorize_url("my-key", "http://127.0.0.1:53682/callback", "challenge", "state-1")
    parts = urlsplit(url)
    query = {key: values[0] for key, values in parse_qs(parts.query).items()}
    assert (parts.scheme, parts.netloc, parts.path) == ("https", "www.dropbox.com", "/oauth2/authorize")
    assert query == {
        "client_id": "my-key", "response_type": "code", "code_challenge": "challenge", "code_challenge_method": "S256",
        "token_access_type": "offline", "redirect_uri": "http://127.0.0.1:53682/callback", "state": "state-1", "scope": "files.metadata.read files.content.read files.content.write",
    }
    assert "client_secret" not in url and SCOPES == ("files.metadata.read", "files.content.read", "files.content.write")


async def get(url: str) -> httpx.Response:
    async with httpx.AsyncClient() as client:
        return await client.get(url)


@pytest.mark.asyncio
async def test_the_loopback_receiver_accepts_only_the_expected_state_and_path():
    receiver = LoopbackReceiver(ports=(0,))
    redirect = await receiver.start("right-state")
    try:
        assert redirect.startswith("http://127.0.0.1:") and redirect.endswith(CALLBACK_PATH)
        assert (await get(redirect.replace(CALLBACK_PATH, "/other"))).status_code == 404
        assert (await get(f"{redirect}?code=stolen&state=wrong-state")).status_code == 400
        assert (await get(f"{redirect}?state=right-state")).status_code == 400
        assert (await get(f"{redirect}?code=the-code&state=right-state")).status_code == 200
        assert await receiver.wait_for_code(2) == "the-code"
        assert (await get(f"{redirect}?code=second&state=right-state")).status_code == 400
        assert await receiver.wait_for_code(2) == "the-code"
    finally:
        await receiver.close()


@pytest.mark.asyncio
async def test_a_denied_sign_in_raises_and_a_missing_response_times_out():
    receiver = LoopbackReceiver(ports=(0,))
    redirect = await receiver.start("s")
    try:
        await get(f"{redirect}?error=access_denied&state=s")
        with pytest.raises(LoopbackError, match="access_denied"):
            await receiver.wait_for_code(2)
    finally:
        await receiver.close()
    quiet = LoopbackReceiver(ports=(0,))
    await quiet.start("s")
    try:
        with pytest.raises(LoopbackError, match="not completed"):
            await quiet.wait_for_code(0.05)
    finally:
        await quiet.close()


@pytest.mark.asyncio
async def test_the_receiver_moves_to_the_next_port_when_one_is_busy():
    first = LoopbackReceiver(ports=(0,))
    await first.start("a")
    busy_port = int(first.redirect_uri.split(":")[2].split("/")[0])
    second = LoopbackReceiver(ports=(busy_port, 0))
    try:
        await second.start("b")
        assert second.redirect_uri != first.redirect_uri
    finally:
        await first.close()
        await second.close()
    exhausted = LoopbackReceiver(ports=(busy_port,))
    occupant = LoopbackReceiver(ports=(busy_port,))
    await occupant.start("c")
    try:
        with pytest.raises(LoopbackError):
            await exhausted.start("d")
    finally:
        await occupant.close()


@pytest.mark.asyncio
async def test_exchange_code_maps_the_token_endpoint_answers():
    fake = FakeDropbox()
    client = make_client(fake)
    tokens = await exchange_code(client, "key", "good-code", "verifier", "http://127.0.0.1:1/callback", clock=lambda: 100.0)
    assert tokens.refresh_token == "refresh-1" and tokens.expires_at == 100.0 + 14_400
    with pytest.raises(AuthRequired):
        await exchange_code(client, "key", "bad-code", "verifier", "http://127.0.0.1:1/callback")

    def refuse(request):
        raise httpx.ConnectError("offline", request=request)

    with pytest.raises(TransientTransportError):
        await exchange_code(httpx.AsyncClient(transport=httpx.MockTransport(refuse)), "key", "x", "v", "u")


@pytest.mark.asyncio
async def test_the_full_desktop_sign_in_uses_the_pkce_verifier_and_stores_the_tokens():
    fake = FakeDropbox()
    store_calls = []

    class Store:
        def save(self, tokens):
            store_calls.append(tokens)

    async def browser_visit(url: str) -> None:
        query = {key: values[0] for key, values in parse_qs(urlsplit(url).query).items()}
        fake.expected_challenge = query["code_challenge"]
        await get(f"{query['redirect_uri']}?code=good-code&state={query['state']}")

    pending = []

    def open_browser(url: str) -> None:
        pending.append(asyncio.ensure_future(browser_visit(url)))

    tokens = await connect_interactively("key", Store(), make_client(fake), open_browser, ports=(0,), timeout_s=5)
    await asyncio.gather(*pending)
    assert store_calls == [tokens] and tokens.refresh_token == "refresh-1"


@pytest.mark.asyncio
async def test_a_sign_in_with_a_wrong_verifier_is_refused_by_the_token_endpoint():
    fake = FakeDropbox()
    fake.expected_challenge = code_challenge("some-other-verifier-that-is-long-enough-to-be-valid-0000")
    with pytest.raises(AuthRequired):
        await exchange_code(make_client(fake), "key", "good-code", generate_code_verifier(), "http://127.0.0.1:1/callback")


def test_the_credential_token_store_round_trips_and_tolerates_corruption():
    class Backend:
        def __init__(self):
            self.values = {}

        def read(self, key):
            return self.values.get(key)

        def save(self, key, value):
            self.values[key] = value

        def delete(self, key):
            self.values.pop(key, None)

    backend = Backend()
    store = CredentialTokenStore(backend, "k")
    assert store.load() is None
    store.save(DropboxTokens("a", "r", 5.0))
    assert store.load() == DropboxTokens("a", "r", 5.0)
    backend.values["k"] = "{not json"
    assert store.load() is None
    store.clear()
    assert "k" not in backend.values
