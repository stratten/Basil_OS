"""Peer identity: one persistent Ed25519 key per installation, held in the credential vault (Companion 1).

The rule that matters: this module never creates a new identity because the vault is unavailable. A second identity would fork the peer.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from dataclasses import dataclass
from typing import Optional, Protocol, Sequence

from .canonical import now_timestamp
from .crypto import CryptoError, SigningKey, b64decode, b64encode
from .models import PLATFORM_VALUES, ROLE_VALUES, PeerIdentity
from .store import SubstrateStore

VAULT_ENTRY_NAME = "substratePeerKeys"
VAULT_ENTRY_VERSION = 1
DEFAULT_READY_TIMEOUT_SECONDS = 60.0

_creation_lock = asyncio.Lock()


class VaultNotReady(RuntimeError):
    """The credential vault has not delivered its contents. The service waits and reports "waiting for credential vault"."""


class IdentityKeyMissing(RuntimeError):
    """This installation has an identity row but the vault has no key for it. Needs an explicit, user-confirmed replacement."""


class IdentityKeyCorrupt(RuntimeError):
    """The vault entry exists but cannot be read. Never overwritten automatically."""


class IdentityMismatch(RuntimeError):
    """The vault key and the stored identity row disagree."""


class KeyVault(Protocol):
    async def wait_until_ready(self, timeout: float) -> bool: ...

    async def read(self, name: str) -> Optional[str]: ...

    async def save(self, name: str, value: str) -> None: ...


class CredentialStoreVault:
    """Adapter over Basil's credential store (client-hosted Keychain vault, or the OS keyring when headless)."""

    def __init__(self, store: object | None = None) -> None:
        self._store = store

    def _resolve(self):
        if self._store is None:
            from config.credential_store import get_credential_store

            self._store = get_credential_store()
        return self._store

    async def wait_until_ready(self, timeout: float) -> bool:
        store = self._resolve()
        waiter = getattr(store, "await_ready", None)
        if waiter is not None and not await waiter(timeout):
            return False
        is_ready = getattr(store, "is_ready", None)
        if callable(is_ready) and not is_ready():
            return False
        reason = getattr(store, "unavailable_reason", None)
        return not (callable(reason) and reason())

    async def read(self, name: str) -> Optional[str]:
        return await asyncio.to_thread(self._resolve().read, name)

    async def save(self, name: str, value: str) -> None:
        await self._resolve().asave(name, value)


@dataclass(frozen=True)
class LoadedIdentity:
    identity: PeerIdentity
    signing_key: SigningKey


def _encode_entry(peer_id: str, key: SigningKey) -> str:
    return json.dumps(
        {"version": VAULT_ENTRY_VERSION, "peer_id": peer_id, "sign_seed_b64": b64encode(key.seed()), "agree_seed_b64": None},
        sort_keys=True,
    )


def _decode_entry(text: str) -> tuple[str, SigningKey]:
    try:
        entry = json.loads(text)
        if entry["version"] != VAULT_ENTRY_VERSION:
            raise IdentityKeyCorrupt("the vault entry has an unsupported version")
        peer_id = entry["peer_id"]
        if not isinstance(peer_id, str) or not peer_id:
            raise IdentityKeyCorrupt("the vault entry has no peer id")
        return peer_id, SigningKey.from_seed(b64decode(entry["sign_seed_b64"], expected_length=32))
    except IdentityKeyCorrupt:
        raise
    except (KeyError, TypeError, ValueError, CryptoError) as exc:
        raise IdentityKeyCorrupt("the vault entry could not be read") from exc


def _validate_profile(platform: str, roles: Sequence[str]) -> tuple[str, ...]:
    if platform not in PLATFORM_VALUES:
        raise ValueError(f"unknown platform {platform}")
    if not roles or any(role not in ROLE_VALUES for role in roles) or len(set(roles)) != len(roles):
        raise ValueError("roles must be a non-empty set of known roles")
    return tuple(roles)


async def load_or_create_identity(
    store: SubstrateStore,
    vault: KeyVault,
    *,
    platform: str,
    display_name: str,
    roles: Sequence[str],
    ready_timeout: float = DEFAULT_READY_TIMEOUT_SECONDS,
) -> LoadedIdentity:
    roles_tuple = _validate_profile(platform, roles)
    async with _creation_lock:
        if not await vault.wait_until_ready(ready_timeout):
            raise VaultNotReady("waiting for the credential vault")
        entry_text = await vault.read(VAULT_ENTRY_NAME)
        row = await asyncio.to_thread(store.get_identity)
        if entry_text is not None:
            peer_id, key = _decode_entry(entry_text)
            if row is not None:
                if row.peer_id != peer_id or row.sign_public_key_b64 != key.public_key_b64():
                    raise IdentityMismatch("the stored identity and the vault key differ")
                return LoadedIdentity(row, key)
            rebuilt = PeerIdentity(peer_id, display_name, platform, roles_tuple, key.public_key_b64(), now_timestamp())
            await asyncio.to_thread(store.insert_identity, rebuilt)
            return LoadedIdentity(rebuilt, key)
        if row is not None:
            raise IdentityKeyMissing("an identity exists but the vault has no key for it")
        peer_id = str(uuid.uuid4())
        key = SigningKey.generate()
        await vault.save(VAULT_ENTRY_NAME, _encode_entry(peer_id, key))
        created = PeerIdentity(peer_id, display_name, platform, roles_tuple, key.public_key_b64(), now_timestamp())
        await asyncio.to_thread(store.insert_identity, created)
        return LoadedIdentity(created, key)


async def replace_identity(
    store: SubstrateStore,
    vault: KeyVault,
    *,
    platform: str,
    display_name: str,
    roles: Sequence[str],
    confirm_new_identity: bool,
    ready_timeout: float = DEFAULT_READY_TIMEOUT_SECONDS,
) -> LoadedIdentity:
    """Explicit replacement after IdentityKeyMissing or a cloned disk. Every device must be paired again afterward."""
    if confirm_new_identity is not True:
        raise ValueError("replacing the identity requires explicit confirmation")
    roles_tuple = _validate_profile(platform, roles)
    async with _creation_lock:
        if not await vault.wait_until_ready(ready_timeout):
            raise VaultNotReady("waiting for the credential vault")
        peer_id = str(uuid.uuid4())
        key = SigningKey.generate()
        await vault.save(VAULT_ENTRY_NAME, _encode_entry(peer_id, key))
        await asyncio.to_thread(store.delete_identity)
        created = PeerIdentity(peer_id, display_name, platform, roles_tuple, key.public_key_b64(), now_timestamp())
        await asyncio.to_thread(store.insert_identity, created)
        return LoadedIdentity(created, key)
