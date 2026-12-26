"""The Dropbox transport against a recorded-behavior fake of the Dropbox HTTP API (Companion 14). These tests prove the mapping from Dropbox's answers to the transport contract.
They do not prove Dropbox's own atomicity: that is the live conformance run in Companion 13, which is recorded beside the conditional_put flag in dropbox.py."""

import asyncio
import json

import httpx
import pytest

from api.services.substrate.transport import dropbox as dropbox_module
from api.services.substrate.transport.base import (
    AuthRequired,
    PermanentTransportError,
    PreconditionFailed,
    TransientTransportError,
    TransportState,
)
from api.services.substrate.transport.conformance import ConformanceHooks, run_suite
from api.services.substrate.transport.dropbox import MAX_SINGLE_UPLOAD_BYTES, DropboxTransport, register
from api.services.substrate.transport.dropbox_oauth import DropboxAuth, DropboxTokens, MemoryTokenStore
from api.services.substrate.transport.registry import TransportRegistry

from .dropbox_fake import FakeDropbox, make_client

def make_transport(fake: FakeDropbox, *, now: float = 1_000.0, store=None, clock=None):
    client = make_client(fake)
    tokens = DropboxTokens(fake.issue_token(), fake.refresh_token, now + 14_400)
    store = store or MemoryTokenStore(tokens)
    auth = DropboxAuth("client-id", store, client, clock=clock or (lambda: now))
    return DropboxTransport(auth, client), store


@pytest.mark.parametrize("style", ["conflict", "not_found"])
@pytest.mark.asyncio
async def test_full_conformance_suite_including_atomic_group_passes_against_the_fake(style):
    fake = FakeDropbox(delete_mismatch_style=style)

    async def conflicted(path: str) -> None:
        directory, _, name = path.rpartition("/")
        stem, _, extension = name.rpartition(".")
        transport, _ = make_transport(fake)
        await transport.put(f"{directory}/{stem} (conflicted copy).{extension}", b"another machine", expect_etag=None)

    async def factory():
        return make_transport(fake)[0]

    report = await run_suite(factory, atomic=True, hooks=ConformanceHooks(inject_conflicted_copy=conflicted), rounds=20, race_width=6)
    assert report.earns_conditional_put
    assert "conflicted_copy_is_ignored" in report.passed
    assert DropboxTransport.capabilities.conditional_put is True, "the flag was earned by the recorded live atomic run (20 rounds, 6 writers) in dropbox.py"


@pytest.mark.asyncio
async def test_put_sends_a_strict_non_renaming_write_in_the_right_mode():
    fake = FakeDropbox()
    transport, _ = make_transport(fake)
    etag = await transport.put("tasks/a/state.json", b"one", expect_etag=None)
    await transport.put("tasks/a/state.json", b"two", expect_etag=etag)
    uploads = [json.loads(r.headers["Dropbox-API-Arg"]) for r in fake.requests if r.url.path == "/2/files/upload"]
    assert uploads[0] == {"path": "/basil-substrate/tasks/a/state.json", "mode": "add", "autorename": False, "mute": True, "strict_conflict": True}
    assert uploads[1]["mode"] == {".tag": "update", "update": etag} and uploads[1]["strict_conflict"] is True and uploads[1]["autorename"] is False
    assert all(r.headers["Authorization"].startswith("Bearer access-") for r in fake.requests if r.url.host != "notify.dropboxapi.com")


@pytest.mark.asyncio
async def test_paths_that_differ_only_by_case_collide_safely_because_dropbox_ignores_case():
    fake = FakeDropbox()
    transport, _ = make_transport(fake)
    await transport.put("tasks/Abc/state.json", b"one", expect_etag=None)
    with pytest.raises(PreconditionFailed):
        await transport.put("tasks/abc/state.json", b"two", expect_etag=None)
    fetched = await transport.get("tasks/ABC/state.json")
    assert fetched is not None and fetched.data == b"one"


@pytest.mark.asyncio
async def test_a_revision_dropbox_never_issued_is_a_precondition_failure_without_a_request():
    fake = FakeDropbox()
    transport, _ = make_transport(fake)
    await transport.put("tasks/a/state.json", b"one", expect_etag=None)
    before = len(fake.requests)
    with pytest.raises(PreconditionFailed):
        await transport.put("tasks/a/state.json", b"two", expect_etag="stale")
    with pytest.raises(PreconditionFailed):
        await transport.delete("tasks/a/state.json", expect_etag="stale")
    assert len(fake.requests) == before


@pytest.mark.asyncio
async def test_unsafe_paths_and_oversized_documents_are_permanent_errors_without_a_request():
    fake = FakeDropbox()
    transport, _ = make_transport(fake)
    with pytest.raises(PermanentTransportError):
        await transport.get("../x.json")
    with pytest.raises(PermanentTransportError):
        await transport.put("tasks/a/big.json", b"x" * (MAX_SINGLE_UPLOAD_BYTES + 1), expect_etag=None)
    assert fake.requests == []


@pytest.mark.asyncio
async def test_get_returns_the_revision_as_the_etag_and_none_for_a_missing_file():
    fake = FakeDropbox()
    transport, _ = make_transport(fake)
    assert await transport.get("tasks/a/state.json") is None
    etag = await transport.put("tasks/a/state.json", "héllo".encode(), expect_etag=None)
    fetched = await transport.get("tasks/a/state.json")
    assert fetched.data == "héllo".encode() and fetched.etag == etag


@pytest.mark.asyncio
async def test_list_pages_filters_foreign_names_and_ignores_folders():
    fake = FakeDropbox(page_size=2)
    transport, _ = make_transport(fake)
    for number in range(1, 6):
        await transport.put(f"tasks/a/turns/{number:04d}.json", b"x" * number, expect_etag=None)
    await transport.put("tasks/a/turns/0001 (conflicted copy).json", b"other", expect_etag=None)
    await transport.put("tasks/a/turns/sub/0009.json", b"nested", expect_etag=None)
    entries = await transport.list("tasks/a/turns")
    assert [e.path for e in entries] == [f"tasks/a/turns/{n:04d}.json" for n in range(1, 6)]
    assert [e.size_bytes for e in entries] == [1, 2, 3, 4, 5]
    assert await transport.list("tasks/none") == []


@pytest.mark.asyncio
async def test_http_failures_map_to_the_transport_error_classes():
    fake = FakeDropbox()
    transport, _ = make_transport(fake)
    fake.fail_next(httpx.Response(429, headers={"Retry-After": "3"}, json={"error": {".tag": "too_many_requests"}}))
    with pytest.raises(TransientTransportError) as rate:
        await transport.get("tasks/a/state.json")
    assert rate.value.retry_after_ms == 3000
    fake.fail_next(httpx.Response(503, text="busy"))
    with pytest.raises(TransientTransportError):
        await transport.get("tasks/a/state.json")
    fake.fail_next(httpx.Response(409, json={"error": {".tag": "path", "path": {".tag": "too_many_write_operations"}}}))
    with pytest.raises(TransientTransportError):
        await transport.put("tasks/a/state.json", b"x", expect_etag=None)
    fake.fail_next(httpx.Response(409, json={"error": {".tag": "path", "reason": {".tag": "insufficient_space"}}}))
    with pytest.raises(PermanentTransportError):
        await transport.put("tasks/a/state.json", b"x", expect_etag=None)
    fake.fail_next(httpx.Response(403, json={"error": {".tag": "missing_scope", "required_scope": "files.content.write"}}))
    with pytest.raises(AuthRequired):
        await transport.put("tasks/a/state.json", b"x", expect_etag=None)
    fake.fail_next(httpx.Response(400, text="bad request"))
    with pytest.raises(PermanentTransportError):
        await transport.get("tasks/a/state.json")


@pytest.mark.asyncio
async def test_a_network_failure_is_transient_and_status_reports_offline():
    def refuse(request: httpx.Request):
        raise httpx.ConnectError("no route", request=request)

    client = httpx.AsyncClient(transport=httpx.MockTransport(refuse))
    auth = DropboxAuth("client-id", MemoryTokenStore(DropboxTokens("t", "r", 10**12)), client, clock=lambda: 0.0)
    transport = DropboxTransport(auth, client)
    with pytest.raises(TransientTransportError):
        await transport.get("tasks/a/state.json")
    status = await transport.status()
    assert status.state == TransportState.OFFLINE


@pytest.mark.asyncio
async def test_an_expiring_token_is_refreshed_once_even_with_concurrent_requests():
    fake = FakeDropbox()
    transport, store = make_transport(fake, now=1_000.0, clock=lambda: 1_000.0 + 14_400 - 30)  # inside the 60 second margin
    await asyncio.gather(*[transport.put(f"tasks/a/turns/{n:04d}.json", b"x", expect_etag=None) for n in range(1, 9)])
    assert fake.refresh_calls == 1
    assert store.load().access_token.startswith("access-") and store.load().refresh_token == "refresh-1"


@pytest.mark.asyncio
async def test_a_token_rejected_mid_flight_is_refreshed_and_the_request_retried_once():
    fake = FakeDropbox()
    transport, _ = make_transport(fake)
    fake.valid_access_tokens.clear()  # the server forgot the token before its stated expiry
    etag = await transport.put("tasks/a/state.json", b"x", expect_etag=None)
    assert etag and fake.refresh_calls == 1


@pytest.mark.asyncio
async def test_a_revoked_grant_clears_the_stored_tokens_and_reports_reauthorization():
    fake = FakeDropbox()
    transport, store = make_transport(fake)
    fake.valid_access_tokens.clear()
    fake.refresh_revoked = True
    with pytest.raises(AuthRequired):
        await transport.get("tasks/a/state.json")
    assert store.load() is None
    status = await transport.status()
    assert status.state == TransportState.NEEDS_REAUTH
    with pytest.raises(AuthRequired):
        await transport.get("tasks/a/state.json")


@pytest.mark.asyncio
async def test_wait_for_changes_reports_paths_under_the_prefixes_and_drops_the_rest():
    fake = FakeDropbox()
    transport, _ = make_transport(fake)
    first = await transport.wait_for_changes(["tasks"], None)
    assert first.paths == ()
    quiet = await transport.wait_for_changes(["tasks"], first.cursor)
    assert quiet.paths == () and quiet.cursor == first.cursor
    await transport.put("tasks/a/state.json", b"x", expect_etag=None)
    await transport.put("peers/p.json", b"x", expect_etag=None)
    changed = await transport.wait_for_changes(["tasks"], first.cursor)
    assert changed.paths == ("tasks/a/state.json",)
    again = await transport.wait_for_changes(["tasks"], changed.cursor)
    assert again.paths == ()
    await transport.delete("tasks/a/state.json", expect_etag=None)
    deleted = await transport.wait_for_changes(["tasks"], again.cursor)
    assert deleted.paths == ("tasks/a/state.json",)


@pytest.mark.asyncio
async def test_an_invalidated_cursor_resynchronizes_with_every_current_document():
    fake = FakeDropbox()
    transport, _ = make_transport(fake)
    first = await transport.wait_for_changes(["tasks"], None)
    await transport.put("tasks/a/state.json", b"x", expect_etag=None)
    await transport.put("tasks/b/state.json", b"y", expect_etag=None)
    fake.invalid_cursors.add(first.cursor)
    batch = await transport.wait_for_changes(["tasks"], first.cursor)
    assert batch.paths == ("tasks/a/state.json", "tasks/b/state.json")
    assert batch.cursor and batch.cursor != first.cursor


@pytest.mark.asyncio
async def test_the_longpoll_backoff_is_honored_before_the_next_poll(monkeypatch):
    fake = FakeDropbox(longpoll_wait_s=0.0)
    now = {"t": 100.0}
    client = make_client(fake)
    auth = DropboxAuth("client-id", MemoryTokenStore(DropboxTokens(fake.issue_token(), fake.refresh_token, 10**12)), client, clock=lambda: 0.0)
    transport = DropboxTransport(auth, client, clock=lambda: now["t"])
    slept = []

    async def record(seconds):
        slept.append(seconds)

    monkeypatch.setattr(dropbox_module.asyncio, "sleep", record)
    first = await transport.wait_for_changes(["tasks"], None)
    fake.longpoll_backoff = 30
    await transport.wait_for_changes(["tasks"], first.cursor)
    assert slept == []
    await transport.wait_for_changes(["tasks"], first.cursor)
    assert len(slept) == 1 and 29 <= slept[0] <= 30
    now["t"] += 31
    await transport.wait_for_changes(["tasks"], first.cursor)
    assert len(slept) == 1


@pytest.mark.asyncio
async def test_longpoll_is_unauthenticated_and_uses_the_activity_dependent_timeout():
    fake = FakeDropbox(longpoll_wait_s=0.0)
    transport, _ = make_transport(fake)
    first = await transport.wait_for_changes(["tasks"], None)
    await transport.wait_for_changes(["tasks"], first.cursor)
    transport.set_activity(True)
    await transport.wait_for_changes(["tasks"], first.cursor)
    polls = [r for r in fake.requests if r.url.host == "notify.dropboxapi.com"]
    assert "Authorization" not in polls[0].headers
    assert [json.loads(p.content)["timeout"] for p in polls] == [120, 30]


@pytest.mark.asyncio
async def test_status_is_ok_with_a_good_grant():
    transport, _ = make_transport(FakeDropbox())
    assert (await transport.status()).state == TransportState.OK


@pytest.mark.asyncio
async def test_the_registry_builds_the_transport_and_rejects_settings_without_a_client_id():
    registry = TransportRegistry()
    register(registry)
    transport, note = registry.create("dropbox", {})
    assert transport is None and "ValueError" in note
    transport, note = registry.create("dropbox", {"client_id": "abc123", "credential_key": "substrate.dropbox.test"})
    assert isinstance(transport, DropboxTransport) and note == ""
    assert transport.capabilities.long_poll is True
