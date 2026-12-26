"""substrate.sqlite3 store, identity bootstrap rules, and the preference group."""

import asyncio
import sqlite3
from typing import Dict, Optional

import pytest

from api.core.models.preference_models.substrate import SubstrateSettings
from api.services.substrate.crypto import SigningKey
from api.services.substrate.identity import (
    VAULT_ENTRY_NAME,
    CredentialStoreVault,
    IdentityKeyCorrupt,
    IdentityKeyMissing,
    IdentityMismatch,
    VaultNotReady,
    load_or_create_identity,
    replace_identity,
)
from api.services.substrate.models import PublishedDoc, TaskOrigin, TrustedPeer
from api.services.substrate.store import IdentityAlreadyExists, SubstrateStore

from .helpers import EXECUTOR_ID, OTHER_ID, PHONE_ID, TS, make_peer


class FakeVault:
    def __init__(self, ready: bool = True, entries: Optional[Dict[str, str]] = None) -> None:
        self.ready = ready
        self.entries = dict(entries or {})
        self.fail_save = False

    async def wait_until_ready(self, timeout: float) -> bool:
        return self.ready

    async def read(self, name: str) -> Optional[str]:
        return self.entries.get(name)

    async def save(self, name: str, value: str) -> None:
        if self.fail_save:
            raise RuntimeError("keychain write failed")
        self.entries[name] = value


@pytest.fixture
def store(tmp_path):
    return SubstrateStore(tmp_path / "substrate.sqlite3")


def trusted(peer_id=PHONE_ID, policy="all", **kw) -> TrustedPeer:
    peer = make_peer(peer_id, 7)
    return TrustedPeer(peer_id, "iPhone", "ios", ("controller",), peer.key.public_key_b64(), ("approve", "deny"), policy, TS, **kw)


def test_schema_is_idempotent_and_versioned(store, tmp_path):
    store.ensure_schema()
    store.ensure_schema()
    names = {r[0] for r in sqlite3.connect(store.path).execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert {"substrate_peer_identity", "substrate_trusted_peers", "substrate_command_ledger", "substrate_published_docs",
            "substrate_seen_docs", "substrate_task_origin", "substrate_task_settings"} <= names
    assert sqlite3.connect(store.path).execute("PRAGMA user_version").fetchone()[0] == 1
    assert not (tmp_path / "knowledge_base.db").exists()


def test_trusted_peers_revocation_and_key_directory(store):
    assert store.public_key_b64(PHONE_ID) is None
    store.upsert_trusted_peer(trusted())
    assert store.public_key_b64(PHONE_ID) == make_peer(PHONE_ID, 7).key.public_key_b64()
    assert store.revoke_peer(PHONE_ID, TS) is True
    assert store.revoke_peer(PHONE_ID, TS) is False
    assert store.get_trusted_peer(PHONE_ID).is_revoked
    assert store.public_key_b64(PHONE_ID) is not None  # old documents stay verifiable
    assert store.list_trusted_peers() == []
    assert len(store.list_trusted_peers(include_revoked=True)) == 1
    with pytest.raises(ValueError):
        store.upsert_trusted_peer(trusted(policy="everything"))
    with pytest.raises(sqlite3.IntegrityError):
        c = sqlite3.connect(store.path)
        c.execute("UPDATE substrate_trusted_peers SET approval_policy = 'x'")


def test_command_ledger_is_exactly_once_and_forward_only(store):
    assert store.ledger_begin("c1", PHONE_ID, "t1", "approve", TS) is True
    assert store.ledger_begin("c1", PHONE_ID, "t1", "approve", TS) is False
    store.ledger_set_status("c1", "applying")
    store.ledger_set_status("c1", "applied", result={"ok": True})
    store.ledger_set_status("c1", "applying")  # a final row never goes back
    row = store.ledger_get("c1")
    assert row.status == "applied" and row.result_json == '{"ok": true}'
    assert [r.cmd_id for r in store.ledger_unpublished_receipts()] == ["c1"]
    store.ledger_mark_receipt_published("c1")
    assert store.ledger_unpublished_receipts() == []
    store.ledger_begin("c2", PHONE_ID, None, "start_task", TS)
    store.ledger_set_status("c2", "applying")
    assert [r.cmd_id for r in store.ledger_in_status("applying")] == ["c2"]
    assert store.ledger_purge_before("2099-01-01T00:00:00.000Z") == 1  # only the published final row
    assert store.ledger_get("c2") is not None
    with pytest.raises(ValueError):
        store.ledger_set_status("c2", "bogus")


def test_seen_ledger_only_moves_up_and_published_docs_do_not_regress(store):
    store.record_seen("p", PHONE_ID, 3, "h3")
    store.record_seen("p", PHONE_ID, 2, "h2")
    assert store.get_seen("p") == (3, "h3")
    store.record_seen("p", PHONE_ID, 4, "h4")
    assert store.get_seen("p") == (4, "h4")
    store.record_published(PublishedDoc("tasks/a/state.json", 2, "x", "e2", TS))
    store.record_published(PublishedDoc("tasks/a/state.json", 1, "old", "e1", TS))
    assert store.get_published("tasks/a/state.json").revision == 2


def test_task_origin_never_changes_and_sync_defaults_on(store):
    first = store.ensure_task_origin(TaskOrigin("t1", EXECUTOR_ID, "macos", None, TS))
    second = store.ensure_task_origin(TaskOrigin("t1", PHONE_ID, "ios", "c9", TS))
    assert first == second and second.origin_peer_id == EXECUTOR_ID
    assert store.is_task_sync_enabled("t1") is True
    store.set_task_sync_enabled("t1", False)
    assert store.is_task_sync_enabled("t1") is False


@pytest.mark.asyncio
async def test_identity_is_created_once_and_stable(store):
    vault = FakeVault()
    first = await load_or_create_identity(store, vault, platform="macos", display_name="Mac mini", roles=["executor", "controller"])
    second = await load_or_create_identity(store, vault, platform="macos", display_name="Other", roles=["controller"])
    assert first.identity == second.identity and first.signing_key.seed() == second.signing_key.seed()
    assert VAULT_ENTRY_NAME in vault.entries and "sign_seed_b64" in vault.entries[VAULT_ENTRY_NAME]
    assert store.public_key_b64(first.identity.peer_id) == first.signing_key.public_key_b64()


@pytest.mark.asyncio
async def test_concurrent_first_start_creates_one_identity(store):
    vault = FakeVault()
    results = await asyncio.gather(*[
        load_or_create_identity(store, vault, platform="linux", display_name="Box", roles=["executor"]) for _ in range(8)
    ])
    assert len({r.identity.peer_id for r in results}) == 1


@pytest.mark.asyncio
async def test_vault_not_ready_never_creates_an_identity(store):
    vault = FakeVault(ready=False)
    with pytest.raises(VaultNotReady):
        await load_or_create_identity(store, vault, platform="macos", display_name="Mac", roles=["executor"], ready_timeout=0.01)
    assert store.get_identity() is None and vault.entries == {}


@pytest.mark.asyncio
async def test_vault_write_failure_leaves_no_identity_row(store):
    vault = FakeVault()
    vault.fail_save = True
    with pytest.raises(RuntimeError):
        await load_or_create_identity(store, vault, platform="macos", display_name="Mac", roles=["executor"])
    assert store.get_identity() is None


@pytest.mark.asyncio
async def test_database_loss_rebuilds_the_same_identity_from_the_vault(store, tmp_path):
    vault = FakeVault()
    first = await load_or_create_identity(store, vault, platform="macos", display_name="Mac", roles=["executor"])
    again = SubstrateStore(tmp_path / "fresh.sqlite3")
    rebuilt = await load_or_create_identity(again, vault, platform="macos", display_name="Mac", roles=["executor"])
    assert rebuilt.identity.peer_id == first.identity.peer_id


@pytest.mark.asyncio
async def test_missing_vault_key_is_an_error_not_a_new_identity(store):
    vault = FakeVault()
    first = await load_or_create_identity(store, vault, platform="macos", display_name="Mac", roles=["executor"])
    vault.entries.clear()
    with pytest.raises(IdentityKeyMissing):
        await load_or_create_identity(store, vault, platform="macos", display_name="Mac", roles=["executor"])
    assert store.get_identity().peer_id == first.identity.peer_id and vault.entries == {}


@pytest.mark.asyncio
async def test_corrupt_or_mismatched_vault_entry_is_never_overwritten(store):
    vault = FakeVault(entries={VAULT_ENTRY_NAME: "not json"})
    with pytest.raises(IdentityKeyCorrupt):
        await load_or_create_identity(store, vault, platform="macos", display_name="Mac", roles=["executor"])
    assert vault.entries[VAULT_ENTRY_NAME] == "not json"
    good = FakeVault()
    await load_or_create_identity(store, good, platform="macos", display_name="Mac", roles=["executor"])
    other = FakeVault()
    await load_or_create_identity(SubstrateStore(store.path.parent / "o.sqlite3"), other, platform="macos", display_name="Mac", roles=["executor"])
    with pytest.raises(IdentityMismatch):
        await load_or_create_identity(store, other, platform="macos", display_name="Mac", roles=["executor"])


@pytest.mark.asyncio
async def test_replace_identity_requires_confirmation(store):
    vault = FakeVault()
    first = await load_or_create_identity(store, vault, platform="macos", display_name="Mac", roles=["executor"])
    with pytest.raises(ValueError):
        await replace_identity(store, vault, platform="macos", display_name="Mac", roles=["executor"], confirm_new_identity=False)
    replaced = await replace_identity(store, vault, platform="macos", display_name="Mac", roles=["executor"], confirm_new_identity=True)
    assert replaced.identity.peer_id != first.identity.peer_id and store.get_identity().peer_id == replaced.identity.peer_id
    with pytest.raises(IdentityAlreadyExists):
        store.insert_identity(first.identity)


@pytest.mark.asyncio
async def test_invalid_profiles_are_rejected(store):
    for platform, roles in (("beos", ["executor"]), ("macos", []), ("macos", ["root"]), ("macos", ["executor", "executor"])):
        with pytest.raises(ValueError):
            await load_or_create_identity(store, FakeVault(), platform=platform, display_name="x", roles=roles)


@pytest.mark.asyncio
async def test_credential_store_vault_adapter_uses_the_real_store_contract():
    class Store:
        def __init__(self):
            self.data, self.ready, self.reason = {}, True, None

        async def await_ready(self, timeout):
            return self.ready

        def is_ready(self):
            return self.ready

        def unavailable_reason(self):
            return self.reason

        def read(self, key):
            return self.data.get(key)

        async def asave(self, key, value):
            self.data[key] = value

    s = Store()
    vault = CredentialStoreVault(s)
    assert await vault.wait_until_ready(1) is True
    await vault.save("n", "v")
    assert await vault.read("n") == "v"
    s.reason = "vault unreadable"
    assert await vault.wait_until_ready(1) is False
    s.reason, s.ready = None, False
    assert await vault.wait_until_ready(1) is False


def test_substrate_settings_defaults_and_tolerance():
    defaults = SubstrateSettings()
    assert defaults.enabled is False and defaults.transport == "none" and defaults.default_approval_policy == "all"
    assert defaults.snapshots.min_interval_hours == 24 and defaults.snapshots.require_ac_power is True
    future = SubstrateSettings(transport=" CloudKit ", default_approval_policy="paranoid")
    assert future.transport == "cloudkit" and future.transport_is_known is False
    assert future.default_approval_policy == "none"
    assert SubstrateSettings(transport=None).transport == "none"
    assert SubstrateSettings.model_validate({"enabled": True, "unknown_future_key": 1}).enabled is True
