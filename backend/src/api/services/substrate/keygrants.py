"""Encrypted-mode key grants and the content keyring (Companion 19).

A key grant carries one 32-byte content key to one controller. The writer generates a fresh ephemeral X25519 key per grant and wraps the
content key with AES-256-GCM under HKDF-SHA256 of the shared secret with the recipient's agreement public key. The grant travels inside a
signed envelope, so a storage provider cannot substitute it.
"""

from __future__ import annotations

import json
import os
from typing import Dict, Optional

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from .crypto import AES_KEY_BYTES, NONCE_BYTES, CryptoError, b64decode, b64encode
from .envelope import ContentKey
from .identity import KeyVault

KEYWRAP_INFO = b"basil-substrate-v1-keywrap"
KEYRING_VAULT_NAME = "substrateContentKeys"
AGREEMENT_KEY_BYTES = 32


def wrap_aad(key_id: str, writer_peer_id: str, recipient_peer_id: str) -> bytes:
    return b"\x00".join(part.encode("utf-8") for part in (key_id, writer_peer_id, recipient_peer_id))


def _wrapping_key(private: X25519PrivateKey, public: X25519PublicKey) -> bytes:
    try:
        shared = private.exchange(public)
    except ValueError as exc:  # a low-order public key
        raise CryptoError("the agreement key is not usable") from exc
    return HKDF(algorithm=hashes.SHA256(), length=AES_KEY_BYTES, salt=None, info=KEYWRAP_INFO).derive(shared)


def _public_from_b64(text: str) -> X25519PublicKey:
    return X25519PublicKey.from_public_bytes(b64decode(text, expected_length=AGREEMENT_KEY_BYTES))


def generate_agreement_key() -> tuple[X25519PrivateKey, str]:
    private = X25519PrivateKey.generate()
    public = private.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return private, b64encode(public)


def build_key_grant_body(
    content_key: ContentKey, writer_peer_id: str, recipient_peer_id: str, recipient_agree_public_key_b64: str
) -> Dict[str, str]:
    if len(content_key.key) != AES_KEY_BYTES:
        raise CryptoError("a content key is exactly 32 bytes")
    ephemeral, ephemeral_public = generate_agreement_key()
    wrapping = _wrapping_key(ephemeral, _public_from_b64(recipient_agree_public_key_b64))
    nonce = os.urandom(NONCE_BYTES)
    wrapped = AESGCM(wrapping).encrypt(nonce, content_key.key, wrap_aad(content_key.key_id, writer_peer_id, recipient_peer_id))
    return {
        "writer_peer_id": writer_peer_id,
        "recipient_peer_id": recipient_peer_id,
        "key_id": content_key.key_id,
        "ephemeral_public_key_b64": ephemeral_public,
        "nonce_b64": b64encode(nonce),
        "wrapped_key_b64": b64encode(wrapped),
    }


def open_key_grant_body(body: Dict[str, str], recipient_private: X25519PrivateKey) -> ContentKey:
    """Recipient side. Raises CryptoError for any tampered or misaddressed grant."""
    wrapping = _wrapping_key(recipient_private, _public_from_b64(body["ephemeral_public_key_b64"]))
    nonce = b64decode(body["nonce_b64"], expected_length=NONCE_BYTES)
    wrapped = b64decode(body["wrapped_key_b64"])
    try:
        key = AESGCM(wrapping).decrypt(nonce, wrapped, wrap_aad(body["key_id"], body["writer_peer_id"], body["recipient_peer_id"]))
    except InvalidTag as exc:
        raise CryptoError("the key grant could not be opened") from exc
    if len(key) != AES_KEY_BYTES:
        raise CryptoError("the granted key has the wrong length")
    return ContentKey(body["key_id"], key)


class ContentKeyring:
    """Content keys held by this peer. ``key_for`` is synchronous, so keys are loaded into memory first; the vault is the durable copy."""

    def __init__(self, vault: KeyVault) -> None:
        self._vault = vault
        self._keys: Dict[str, bytes] = {}
        self._current_id: Optional[str] = None

    async def load(self) -> None:
        raw = await self._vault.read(KEYRING_VAULT_NAME)
        if not raw:
            return
        try:
            entry = json.loads(raw)
            self._keys = {kid: b64decode(value, expected_length=AES_KEY_BYTES) for kid, value in entry["keys"].items()}
            current = entry.get("current")
            self._current_id = current if current in self._keys else None
        except (KeyError, TypeError, ValueError, CryptoError):
            self._keys, self._current_id = {}, None

    async def _persist(self) -> None:
        payload = {"keys": {kid: b64encode(value) for kid, value in self._keys.items()}, "current": self._current_id}
        await self._vault.save(KEYRING_VAULT_NAME, json.dumps(payload, sort_keys=True))

    def key_for(self, key_id: str) -> Optional[bytes]:
        return self._keys.get(key_id)

    def current(self) -> Optional[ContentKey]:
        if self._current_id is None:
            return None
        return ContentKey(self._current_id, self._keys[self._current_id])

    async def create_current(self) -> ContentKey:
        """Creates a fresh key and makes it current. Older keys stay readable so documents written before a rotation still open."""
        key_id = b64encode(os.urandom(12)).replace("+", "-").replace("/", "_")
        self._keys[key_id] = os.urandom(AES_KEY_BYTES)
        self._current_id = key_id
        await self._persist()
        return ContentKey(key_id, self._keys[key_id])

    async def adopt(self, content_key: ContentKey, *, make_current: bool = True) -> None:
        self._keys[content_key.key_id] = content_key.key
        if make_current:
            self._current_id = content_key.key_id
        await self._persist()

    async def disable(self) -> None:
        """Stops encrypting new documents. Keys stay so old encrypted documents remain readable."""
        self._current_id = None
        await self._persist()
