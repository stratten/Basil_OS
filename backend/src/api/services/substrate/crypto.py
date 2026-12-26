"""Ed25519 signing and AES-256-GCM body encryption for substrate protocol v1 (Companion 2)."""

from __future__ import annotations

import base64
import binascii
import os
from dataclasses import dataclass

from cryptography.exceptions import InvalidSignature, InvalidTag
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

SEED_BYTES = 32
PUBLIC_KEY_BYTES = 32
SIGNATURE_BYTES = 64
AES_KEY_BYTES = 32
NONCE_BYTES = 12
ENC_ALGORITHM = "AES-256-GCM"


class CryptoError(ValueError):
    """Raised for malformed keys, signatures or ciphertext."""


def b64encode(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def b64decode(text: str, *, expected_length: int | None = None) -> bytes:
    if not isinstance(text, str):
        raise CryptoError("base64 value must be a string")
    try:
        data = base64.b64decode(text.encode("ascii"), validate=True)
    except (binascii.Error, UnicodeEncodeError) as exc:
        raise CryptoError("invalid base64") from exc
    if expected_length is not None and len(data) != expected_length:
        raise CryptoError(f"expected {expected_length} bytes, got {len(data)}")
    return data


@dataclass(frozen=True)
class SigningKey:
    """An Ed25519 key pair. The seed is the only secret and must never be logged."""

    _private: Ed25519PrivateKey

    @classmethod
    def generate(cls) -> "SigningKey":
        return cls(Ed25519PrivateKey.generate())

    @classmethod
    def from_seed(cls, seed: bytes) -> "SigningKey":
        if len(seed) != SEED_BYTES:
            raise CryptoError("an Ed25519 seed is exactly 32 bytes")
        return cls(Ed25519PrivateKey.from_private_bytes(seed))

    def seed(self) -> bytes:
        return self._private.private_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PrivateFormat.Raw,
            encryption_algorithm=serialization.NoEncryption(),
        )

    def public_key_b64(self) -> str:
        raw = self._private.public_key().public_bytes(
            encoding=serialization.Encoding.Raw, format=serialization.PublicFormat.Raw
        )
        return b64encode(raw)

    def sign(self, message: bytes) -> bytes:
        return self._private.sign(message)

    def __repr__(self) -> str:
        return "SigningKey(<redacted>)"


def verify_signature(public_key_b64: str, message: bytes, signature_b64: str) -> bool:
    """True only for a valid Ed25519 signature. Any malformed input is simply not valid."""
    try:
        public = Ed25519PublicKey.from_public_bytes(b64decode(public_key_b64, expected_length=PUBLIC_KEY_BYTES))
        public.verify(b64decode(signature_b64, expected_length=SIGNATURE_BYTES), message)
    except (CryptoError, InvalidSignature, ValueError):
        return False
    return True


def encrypt_body(key: bytes, key_id: str, plaintext: bytes, aad: bytes) -> dict:
    """Returns the envelope ``enc`` object. The nonce is random, 12 bytes."""
    if len(key) != AES_KEY_BYTES:
        raise CryptoError("an AES-256-GCM key is exactly 32 bytes")
    nonce = os.urandom(NONCE_BYTES)
    ciphertext = AESGCM(key).encrypt(nonce, plaintext, aad)
    return {"alg": ENC_ALGORITHM, "kid": key_id, "nonce": b64encode(nonce), "ciphertext": b64encode(ciphertext)}


def decrypt_body(key: bytes, enc: dict, aad: bytes) -> bytes:
    if len(key) != AES_KEY_BYTES:
        raise CryptoError("an AES-256-GCM key is exactly 32 bytes")
    if not isinstance(enc, dict) or enc.get("alg") != ENC_ALGORITHM:
        raise CryptoError("unsupported encryption algorithm")
    nonce = b64decode(enc.get("nonce"), expected_length=NONCE_BYTES)
    ciphertext = b64decode(enc.get("ciphertext"))
    try:
        return AESGCM(key).decrypt(nonce, ciphertext, aad)
    except InvalidTag as exc:
        raise CryptoError("decryption failed") from exc
