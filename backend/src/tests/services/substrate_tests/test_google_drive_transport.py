"""The Google Drive transport against an in-memory imitation of Drive v3 (Companion 18). These tests prove the mapping from Drive's answers to the transport contract, never Drive's own atomicity, which is why the shipped conditional_put flag is False."""

import pytest

from api.services.substrate.transport.base import (
    AuthRequired,
    PermanentTransportError,
    PreconditionFailed,
    TransientTransportError,
    TransportState,
)
from api.services.substrate.transport.conformance import ConformanceHooks, run_suite
from api.services.substrate.transport.dropbox_oauth import DropboxTokens, MemoryTokenStore
from api.services.substrate.transport.google_drive import ROOT_DIRECTORY_NAME, GoogleDriveTransport, register
from api.services.substrate.transport.google_oauth import GoogleAuth
from api.services.substrate.transport.registry import TransportRegistry

from .drive_fake import APPDATA_REAL_ID, FOLDER, FakeDrive


async def _no_sleep(_seconds: float) -> None:
    return None


def make_transport(fake: FakeDrive, *, space: str = "drive", store=None, expires_at: float = 10_000_000_000.0) -> GoogleDriveTransport:
    client = fake.make_client()
    store = store or MemoryTokenStore(DropboxTokens(fake.issue_token(), fake.refresh_token, expires_at))
    auth = GoogleAuth("client-id", "client-secret", store, client)
    return GoogleDriveTransport(auth, client, space=space, sleep=_no_sleep)


@pytest.mark.parametrize("space", ["drive", "appDataFolder"])
@pytest.mark.asyncio
async def test_basic_conformance_group_passes_in_both_spaces(space):
    fake = FakeDrive()
    helper = make_transport(fake, space=space)

    async def conflicted(path: str) -> None:
        directory, _, name = path.rpartition("/")
        stem, _, extension = name.rpartition(".")
        await helper.put(f"{directory}/{stem} (conflicted copy).{extension}", b"another machine", expect_etag=None)

    async def duplicate(path: str) -> None:
        parent, _files = await helper._lookup(path, create_parent=False)
        await helper._create_file(str(parent), helper._split(path)[1], b"second")

    async def factory():
        return make_transport(fake, space=space)

    hooks = ConformanceHooks(inject_conflicted_copy=conflicted, inject_duplicate=duplicate)
    report = await run_suite(factory, atomic=False, hooks=hooks)
    assert "conflicted_copy_is_ignored" in report.passed and "duplicate_name_is_never_chosen" in report.passed
    assert not report.earns_conditional_put
    assert GoogleDriveTransport.capabilities.conditional_put is False


@pytest.mark.asyncio
async def test_the_root_folder_is_created_under_my_drive_and_paths_nest_as_folders():
    fake = FakeDrive()
    transport = make_transport(fake)
    await transport.put("tasks/a/state.json", b"one", expect_etag=None)
    folders = {item["name"]: item for item in fake.files.values() if item["mimeType"] == FOLDER}
    assert set(folders) == {ROOT_DIRECTORY_NAME, "tasks", "a"}
    assert folders[ROOT_DIRECTORY_NAME]["parents"] == ["root"]
    assert folders["tasks"]["parents"] == [folders[ROOT_DIRECTORY_NAME]["id"]]


@pytest.mark.asyncio
async def test_appdata_space_uses_the_app_data_folder_as_its_root():
    fake = FakeDrive()
    transport = make_transport(fake, space="appDataFolder")
    await transport.put("manifest.json", b"m", expect_etag=None)
    assert [item["parents"] for item in fake.files.values()] == [[APPDATA_REAL_ID]]
    assert all(r.url.params.get("spaces") in (None, "appDataFolder") for r in fake.requests if r.url.path == "/drive/v3/files")


@pytest.mark.asyncio
async def test_a_stale_etag_is_a_precondition_failure_for_replace_and_delete():
    fake = FakeDrive()
    transport = make_transport(fake)
    etag = await transport.put("tasks/a/state.json", b"one", expect_etag=None)
    newer = await transport.put("tasks/a/state.json", b"two", expect_etag=etag)
    assert newer != etag
    with pytest.raises(PreconditionFailed):
        await transport.put("tasks/a/state.json", b"three", expect_etag=etag)
    with pytest.raises(PreconditionFailed):
        await transport.delete("tasks/a/state.json", expect_etag=etag)
    assert (await transport.get("tasks/a/state.json")) is not None
    await transport.delete("tasks/a/state.json", expect_etag=newer)
    assert await transport.get("tasks/a/state.json") is None


@pytest.mark.asyncio
async def test_the_etag_survives_drives_late_version_bump_that_the_content_did_not_cause():
    fake = FakeDrive()
    transport = make_transport(fake)
    etag = await transport.put("tasks/a/state.json", b"one", expect_etag=None)
    fake.drift_versions()
    assert (await transport.get("tasks/a/state.json")).etag == etag
    assert [e.etag for e in await transport.list("tasks/a")] == [etag]
    await transport.put("tasks/a/state.json", b"two", expect_etag=etag)


@pytest.mark.asyncio
async def test_two_files_with_one_name_are_never_chosen_between():
    fake = FakeDrive()
    transport = make_transport(fake)
    await transport.put("tasks/a/state.json", b"one", expect_etag=None)
    parent, _ = await transport._lookup("tasks/a/state.json", create_parent=False)
    await transport._create_file(str(parent), "state.json", b"two")
    with pytest.raises(PermanentTransportError):
        await transport.get("tasks/a/state.json")
    with pytest.raises(PermanentTransportError):
        await transport.delete("tasks/a/state.json", expect_etag=None)
    assert await transport.list("tasks/a") == []


@pytest.mark.asyncio
async def test_the_oldest_of_several_same_named_folders_wins_and_is_remembered():
    fake = FakeDrive()
    newer = fake.add(ROOT_DIRECTORY_NAME, ["root"], mime=FOLDER, created="2026-02-01T00:00:00Z")
    older = fake.add(ROOT_DIRECTORY_NAME, ["root"], mime=FOLDER, created="2026-01-01T00:00:00Z")
    transport = make_transport(fake)
    await transport.put("manifest.json", b"m", expect_etag=None)
    stored = next(i for i in fake.files.values() if i["name"] == "manifest.json")
    assert stored["parents"] == [older] and newer != older


@pytest.mark.asyncio
async def test_an_expired_token_is_refreshed_once_and_a_rejected_one_is_replaced_and_retried():
    fake = FakeDrive()
    transport = make_transport(fake, expires_at=0.0)
    await transport.put("tasks/a/state.json", b"x", expect_etag=None)
    assert len([r for r in fake.requests if r.url.host == "oauth2.googleapis.com"]) == 1
    fake.issue_token()  # the server now rejects the cached token
    assert (await transport.get("tasks/a/state.json")).data == b"x"
    assert len([r for r in fake.requests if r.url.host == "oauth2.googleapis.com"]) == 2


@pytest.mark.asyncio
async def test_revoked_access_needs_reauthorization_and_clears_the_stored_tokens():
    fake = FakeDrive()
    store = MemoryTokenStore(DropboxTokens("stale", fake.refresh_token, 0.0))
    transport = make_transport(fake, store=store)
    fake.refresh_ok = False
    with pytest.raises(AuthRequired):
        await transport.get("tasks/a/state.json")
    assert store.load() is None
    assert (await transport.status()).state == TransportState.NEEDS_REAUTH


@pytest.mark.asyncio
async def test_rate_limits_are_transient_and_quota_is_permanent():
    fake = FakeDrive()
    transport = make_transport(fake)
    fake.force_status, fake.force_reason = 403, "userRateLimitExceeded"
    with pytest.raises(TransientTransportError):
        await transport.get("tasks/a/state.json")
    fake.force_status, fake.force_reason = 429, ""
    with pytest.raises(TransientTransportError) as excinfo:
        await transport.get("tasks/a/state.json")
    assert excinfo.value.retry_after_ms == 3000
    fake.force_status, fake.force_reason = 403, "storageQuotaExceeded"
    with pytest.raises(PermanentTransportError):
        await transport.put("tasks/a/state.json", b"x", expect_etag=None)
    fake.force_status, fake.force_reason = 503, ""
    with pytest.raises(TransientTransportError):
        await transport.get("tasks/a/state.json")


@pytest.mark.asyncio
async def test_unsafe_paths_and_oversized_documents_are_refused_before_any_request():
    fake = FakeDrive()
    transport = make_transport(fake)
    for bad in ("", "/abs.json", "a/../b.json", "a//b.json", "a\\b.json"):
        with pytest.raises(PermanentTransportError):
            await transport.get(bad)
    with pytest.raises(PermanentTransportError):
        await transport.put("tasks/a/big.json", b"x" * (5 * 1024 * 1024 + 1), expect_etag=None)
    assert fake.requests == []


@pytest.mark.asyncio
async def test_a_folder_and_file_name_containing_a_quote_are_found_again_instead_of_duplicated():
    fake = FakeDrive()
    transport = make_transport(fake)
    etag = await transport.put("tasks/o'brien/it's.json", b"x", expect_etag=None)
    count = len(fake.files)
    assert (await transport.get("tasks/o'brien/it's.json")).data == b"x"
    await transport.put("tasks/o'brien/it's.json", b"y", expect_etag=etag)
    assert len(fake.files) == count


@pytest.mark.asyncio
async def test_changes_in_the_app_data_folder_are_reported_even_though_children_name_its_real_id():
    fake = FakeDrive()
    watcher = make_transport(fake, space="appDataFolder")
    writer = make_transport(fake, space="appDataFolder")
    first = await watcher.wait_for_changes([""], None)
    await writer.put("manifest.json", b"m", expect_etag=None)
    second = await watcher.wait_for_changes([""], first.cursor)
    assert second.paths == ("manifest.json",)


@pytest.mark.asyncio
async def test_changes_are_reported_by_diffing_the_tree_after_the_change_list_signals():
    fake = FakeDrive()
    watcher = make_transport(fake)
    writer = make_transport(fake)
    await writer.put("tasks/a/state.json", b"one", expect_etag=None)
    first = await watcher.wait_for_changes(["tasks"], None)
    assert first.paths == ()
    await writer.put("tasks/b/state.json", b"two", expect_etag=None)
    second = await watcher.wait_for_changes(["tasks"], first.cursor)
    assert second.paths == ("tasks/b/state.json",)
    quiet_clock = iter([0.0, 0.0, 100.0, 100.0])
    watcher._clock = lambda: next(quiet_clock)
    third = await watcher.wait_for_changes(["tasks"], second.cursor)
    assert third.paths == ()
    await writer.delete("tasks/a/state.json", expect_etag=None)
    fourth = await watcher.wait_for_changes(["tasks/a"], third.cursor)
    assert fourth.paths == ("tasks/a/state.json",)


@pytest.mark.asyncio
async def test_status_is_ok_when_drive_answers_and_register_adds_the_google_drive_kind():
    fake = FakeDrive()
    assert (await make_transport(fake).status()).state == TransportState.OK
    registry = TransportRegistry()
    register(registry)
    assert "google_drive" in registry.names()
    transport, diagnostic = registry.create("google_drive", {"client_id": "only-an-id"})
    assert transport is None and "could not start" in diagnostic
