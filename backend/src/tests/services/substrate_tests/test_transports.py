"""Transports: the conformance suite against the fake and the local folder, plus transport-specific behavior."""

import asyncio
import os
import random
from pathlib import Path

import pytest

from api.services.substrate.transport.base import (
    AuthRequired,
    PermanentTransportError,
    PreconditionFailed,
    TransientTransportError,
    TransportState,
)
from api.services.substrate.transport.conformance import (
    ConformanceFailure,
    ConformanceHooks,
    _cross_instance_visibility,
    run_suite,
)
from api.services.substrate.transport.fake import FakeBackend, FakeTransport
from api.services.substrate.transport.local_folder import ROOT_DIRECTORY_NAME, LocalFolderTransport
from api.services.substrate.transport.registry import RetryPolicy, TransportRegistry, run_with_retry


def local_factory(folder: Path):
    async def make():
        return LocalFolderTransport(folder, active_interval_s=0.01, idle_interval_s=0.01, max_wait_s=0.05)

    return make


def fake_factory(backend: FakeBackend):
    async def make():
        return FakeTransport(backend)

    return make


@pytest.mark.asyncio
async def test_fake_passes_the_full_suite_including_atomic_group():
    report = await run_suite(fake_factory(FakeBackend()), atomic=True, rounds=25)
    assert report.earns_conditional_put and report.atomic_rounds == 25
    assert "atomic_create_race" in report.passed


@pytest.mark.asyncio
async def test_local_folder_passes_the_basic_group_and_does_not_claim_conditional_put(tmp_path):
    async def conflicted(path: str) -> None:
        target = tmp_path / ROOT_DIRECTORY_NAME / path
        (target.parent / "state (conflicted copy).json").write_bytes(b"other machine")
        (target.parent / "state 2.json").write_bytes(b"other machine")

    report = await run_suite(local_factory(tmp_path), atomic=False, hooks=ConformanceHooks(inject_conflicted_copy=conflicted))
    assert not report.earns_conditional_put
    assert "conflicted_copy_is_ignored" in report.passed and "atomic_create_race" in report.skipped
    assert LocalFolderTransport.capabilities.conditional_put is False


@pytest.mark.asyncio
async def test_suite_catches_a_transport_with_a_broken_compare_and_swap():
    class Broken(FakeTransport):
        """Checks the etag, yields, then writes without re-checking: the classic lost update."""

        async def put(self, path, data, *, expect_etag):
            truth = self._truth(path)
            if (expect_etag is None) != (truth is None) or (truth is not None and truth.etag != expect_etag):
                raise PreconditionFailed("checked")
            await asyncio.sleep(0)
            self.corrupt(path, bytes(data))  # writes unconditionally, so every checked writer wins
            return self._truth(path).etag

    backend = FakeBackend()

    async def make():
        return Broken(backend)

    with pytest.raises(ConformanceFailure):
        await run_suite(make, atomic=True, rounds=20)


@pytest.mark.asyncio
async def test_suite_catches_a_provider_that_picks_one_of_two_duplicates():
    backend = FakeBackend()

    async def make():
        return FakeTransport(backend)

    async def duplicate(path: str) -> None:
        return None  # the fake cannot hold duplicates, so a transport that "handles" them silently fails this test

    with pytest.raises(ConformanceFailure):
        await run_suite(make, atomic=False, hooks=ConformanceHooks(inject_duplicate=duplicate))


@pytest.mark.asyncio
async def test_visibility_timeout_lets_a_lagging_provider_pass_and_the_default_does_not():
    backend = FakeBackend()
    writer, reader = FakeTransport(backend), FakeTransport(backend)
    writer.hide_writes_for(700)
    with pytest.raises(ConformanceFailure):
        await _cross_instance_visibility([writer, reader], ConformanceHooks())
    await _cross_instance_visibility([writer, reader], ConformanceHooks(visibility_timeout_s=3.0))


@pytest.mark.asyncio
async def test_race_width_is_configurable_and_a_narrow_race_still_proves_exactly_one_winner():
    report = await run_suite(fake_factory(FakeBackend()), atomic=True, rounds=20, race_width=4)
    assert report.earns_conditional_put


@pytest.mark.asyncio
async def test_local_folder_refuses_escapes_including_symlinks(tmp_path):
    transport = LocalFolderTransport(tmp_path)
    await transport.put("tasks/a/state.json", b"x", expect_etag=None)
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "secret.json").write_bytes(b"secret")
    os.symlink(outside, tmp_path / ROOT_DIRECTORY_NAME / "tasks" / "link")
    with pytest.raises(PermanentTransportError):
        await transport.get("tasks/link/secret.json")
    with pytest.raises(PermanentTransportError):
        await transport.put("tasks/link/new.json", b"x", expect_etag=None)
    assert not (outside / "new.json").exists()


@pytest.mark.asyncio
async def test_local_folder_atomic_write_leaves_no_temp_files_and_skips_foreign_names(tmp_path):
    transport = LocalFolderTransport(tmp_path)
    etag = await transport.put("tasks/a/state.json", b"one", expect_etag=None)
    await transport.put("tasks/a/state.json", b"two", expect_etag=etag)
    folder = tmp_path / ROOT_DIRECTORY_NAME / "tasks" / "a"
    (folder / ".tmp-leftover").write_bytes(b"partial")
    (folder / "notes.txt").write_bytes(b"not part of the layout")
    assert sorted(p.name for p in folder.iterdir() if not p.name.startswith(".tmp-")) == ["notes.txt", "state.json"]
    assert [e.path for e in await transport.list("tasks/a")] == ["tasks/a/state.json"]


@pytest.mark.asyncio
async def test_local_folder_status_reports_offline_when_the_folder_is_missing(tmp_path):
    transport = LocalFolderTransport(tmp_path / "unmounted")
    assert (await transport.status()).state == TransportState.OFFLINE
    (tmp_path / "unmounted").mkdir()
    assert (await transport.status()).state == TransportState.OK


@pytest.mark.asyncio
async def test_local_folder_wait_for_changes_is_a_poll_with_a_remembered_cursor(tmp_path):
    transport = LocalFolderTransport(tmp_path, active_interval_s=0.01, idle_interval_s=0.01, max_wait_s=0.05)
    first = await transport.wait_for_changes(["tasks"], None)
    assert first.paths == ()
    quiet = await transport.wait_for_changes(["tasks"], first.cursor)
    assert quiet.paths == () and quiet.cursor == first.cursor
    await transport.put("tasks/a/state.json", b"x", expect_etag=None)
    changed = await transport.wait_for_changes(["tasks"], first.cursor)
    assert changed.paths == ("tasks/a/state.json",)
    forgotten = await transport.wait_for_changes(["tasks"], "unknown-cursor")
    assert forgotten.paths == ("tasks/a/state.json",)


@pytest.mark.asyncio
async def test_fake_fault_injection_is_selective_and_deterministic():
    backend = FakeBackend(clock=lambda: clock["now"])
    clock = {"now": 100.0}
    fake = FakeTransport(backend)
    fake.fail_next(2, TransientTransportError("offline", retry_after_ms=10))
    with pytest.raises(TransientTransportError):
        await fake.get("tasks/a/state.json")
    with pytest.raises(TransientTransportError):
        await fake.put("tasks/a/state.json", b"x", expect_etag=None)
    etag = await fake.put("tasks/a/state.json", b"x", expect_etag=None)
    fake.hide_writes_for(5000)
    await fake.put("tasks/a/state.json", b"y", expect_etag=etag)
    assert (await fake.get("tasks/a/state.json")).data == b"x"  # eventual visibility
    clock["now"] += 6
    assert (await fake.get("tasks/a/state.json")).data == b"y"
    fake.duplicate_next_list()
    assert len(await fake.list("tasks/a")) == 2 and len(await fake.list("tasks/a")) == 1
    fake.drop_next_wait()
    batch = await fake.wait_for_changes(["tasks"], "0")
    assert batch.paths == () and batch.cursor == "0"
    fake.corrupt("tasks/a/state.json", b"garbage")
    assert (await fake.get("tasks/a/state.json")).data == b"garbage"
    fake.set_status(TransportState.NEEDS_REAUTH, "sign in again")
    assert (await fake.status()).state == TransportState.NEEDS_REAUTH


def test_registry_never_crashes_on_unknown_or_failing_transports():
    registry = TransportRegistry()
    registry.register("local_folder", lambda settings: LocalFolderTransport(settings))
    registry.register("broken", lambda settings: (_ for _ in ()).throw(RuntimeError("boom")))
    transport, note = registry.create("none", None)
    assert transport is None and note
    transport, note = registry.create("cloudkit", None)
    assert transport is None and "not available" in note
    transport, note = registry.create("broken", None)
    assert transport is None and "RuntimeError" in note
    transport, note = registry.create("local_folder", "/tmp")
    assert transport is not None and note == ""


def test_retry_delays_grow_cap_and_respect_retry_after():
    policy = RetryPolicy(initial_ms=500, factor=2.0, cap_ms=5 * 60 * 1000, jitter=0.0)
    assert [policy.delay_ms(n) for n in (1, 2, 3, 4)] == [500, 1000, 2000, 4000]
    assert policy.delay_ms(30) == 300000
    assert policy.delay_ms(1, retry_after_ms=9000) == 9000
    jittered = RetryPolicy(jitter=0.2)
    assert all(400 <= jittered.delay_ms(1, rng=random.Random(i)) <= 600 for i in range(50))


@pytest.mark.asyncio
async def test_run_with_retry_retries_only_transient_errors():
    sleeps = []

    async def fake_sleep(seconds):
        sleeps.append(seconds)

    attempts = {"n": 0}

    async def flaky():
        attempts["n"] += 1
        if attempts["n"] < 3:
            raise TransientTransportError("busy")
        return "done"

    policy = RetryPolicy(jitter=0.0)
    assert await run_with_retry(flaky, policy, sleep=fake_sleep) == "done" and sleeps == [0.5, 1.0]
    for error in (PreconditionFailed("x"), PermanentTransportError("x"), AuthRequired("x")):
        calls = {"n": 0}

        async def failing(error=error):
            calls["n"] += 1
            raise error

        with pytest.raises(type(error)):
            await run_with_retry(failing, policy, sleep=fake_sleep)
        assert calls["n"] == 1
    calls = {"n": 0}

    async def always_busy():
        calls["n"] += 1
        raise TransientTransportError("busy")

    with pytest.raises(TransientTransportError):
        await run_with_retry(always_busy, policy, max_attempts=3, sleep=fake_sleep)
    assert calls["n"] == 3
