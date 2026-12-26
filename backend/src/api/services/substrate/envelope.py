"""Signed document envelopes: build and sign (write protocol) and the ten-step read protocol (Companion 2)."""

from __future__ import annotations

import json
from dataclasses import dataclass
from enum import Enum
from typing import Any, Dict, Mapping, Optional, Protocol, Sequence, Tuple

from .canonical import CanonicalizationError, canonical_json_bytes, loads_strict, now_timestamp, parse_timestamp, sha256_hex
from .crypto import CryptoError, SigningKey, b64encode, decrypt_body, encrypt_body, verify_signature
from .layout import LayoutMatch, match_path
from .schemas import (
    BODY_LIMITS,
    ENVELOPE_OVERHEAD_BYTES,
    IMMUTABLE_DOC_TYPES,
    SchemaError,
    cross_check_writer,
    validate_body,
)

PROTOCOL_VERSION = 1
SIGNATURE_ALGORITHM = "ed25519"
REQUIRED_ENVELOPE_KEYS = frozenset(
    {"protocol", "doc_type", "doc_id", "writer_peer_id", "revision", "published_at", "body", "enc", "sig"}
)


class DocumentTooLarge(ValueError):
    """The canonical body is larger than the limit for its document type."""


class IgnoreReason(str, Enum):
    BAD_PATH = "bad_path"
    RESERVED_OR_RAW = "reserved_or_raw"
    TOO_LARGE = "too_large"
    MALFORMED = "malformed"
    UNSUPPORTED_PROTOCOL = "unsupported_protocol"
    TYPE_MISMATCH = "type_mismatch"
    WRITER_MISMATCH = "writer_mismatch"
    UNKNOWN_KEY = "unknown_key"
    BAD_SIGNATURE = "bad_signature"
    ROLLBACK = "rollback"
    EQUIVOCATION = "equivocation"
    DECRYPT_FAILED = "decrypt_failed"
    SCHEMA_INVALID = "schema_invalid"


class KeyDirectory(Protocol):
    def public_key_b64(self, peer_id: str) -> Optional[str]: ...


class SeenLedger(Protocol):
    def get_seen(self, doc_path: str) -> Optional[Tuple[int, str]]: ...

    def record_seen(self, doc_path: str, writer_peer_id: str, revision: int, envelope_sha256: str) -> None: ...


class ContentKeys(Protocol):
    def key_for(self, key_id: str) -> Optional[bytes]: ...


@dataclass(frozen=True)
class ContentKey:
    key_id: str
    key: bytes


@dataclass(frozen=True)
class SignedDocument:
    data: bytes
    revision: int
    body_sha256: str


@dataclass(frozen=True)
class VerifiedDocument:
    path: str
    doc_type: str
    doc_id: str
    writer_peer_id: str
    revision: int
    published_at: str
    body: Dict[str, Any]
    envelope_sha256: str


@dataclass(frozen=True)
class ReadOutcome:
    document: Optional[VerifiedDocument]
    reason: Optional[IgnoreReason]
    detail: str = ""

    @property
    def ok(self) -> bool:
        return self.document is not None


def max_document_bytes(doc_type: str) -> int:
    """Largest raw file a reader will parse: twice the body limit (encryption and base64 overhead) plus envelope overhead."""
    return BODY_LIMITS[doc_type] * 2 + ENVELOPE_OVERHEAD_BYTES


def encryption_aad(doc_type: str, doc_id: str, writer_peer_id: str, revision: int) -> bytes:
    """Additional authenticated data for encrypted bodies. Binds the ciphertext to its envelope identity."""
    return canonical_json_bytes(
        {"doc_id": doc_id, "doc_type": doc_type, "protocol": PROTOCOL_VERSION, "revision": revision, "writer_peer_id": writer_peer_id}
    )


def build_document(
    *,
    doc_type: str,
    doc_id: str,
    writer_peer_id: str,
    revision: int,
    body: Dict[str, Any],
    signing_key: SigningKey,
    published_at: Optional[str] = None,
    content_key: Optional[ContentKey] = None,
) -> SignedDocument:
    """Write protocol steps 1, 2 (caller supplies the revision), 4. Raises on any contract violation."""
    if doc_type not in BODY_LIMITS:
        raise SchemaError(f"unsupported document type {doc_type}")
    if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
        raise SchemaError("revision must be a positive integer")
    if doc_type in IMMUTABLE_DOC_TYPES and revision != 1:
        raise SchemaError(f"{doc_type} documents are immutable and always revision 1")
    validate_body(doc_type, body)
    cross_check_writer(doc_type, doc_id, writer_peer_id, body)
    body_bytes = canonical_json_bytes(body)
    if len(body_bytes) > BODY_LIMITS[doc_type]:
        raise DocumentTooLarge(f"{doc_type} body is {len(body_bytes)} bytes, limit {BODY_LIMITS[doc_type]}")
    timestamp = published_at or now_timestamp()
    parse_timestamp(timestamp)
    enc = None
    envelope_body: Optional[Dict[str, Any]] = body
    if content_key is not None:
        aad = encryption_aad(doc_type, doc_id, writer_peer_id, revision)
        enc = encrypt_body(content_key.key, content_key.key_id, body_bytes, aad)
        envelope_body = None
    unsigned = {
        "protocol": PROTOCOL_VERSION,
        "doc_type": doc_type,
        "doc_id": doc_id,
        "writer_peer_id": writer_peer_id,
        "revision": revision,
        "published_at": timestamp,
        "body": envelope_body,
        "enc": enc,
    }
    signature = signing_key.sign(canonical_json_bytes(unsigned))
    envelope = dict(unsigned)
    envelope["sig"] = {"alg": SIGNATURE_ALGORITHM, "kid": writer_peer_id, "value": b64encode(signature)}
    return SignedDocument(canonical_json_bytes(envelope), revision, sha256_hex(body_bytes))


def _ignore(reason: IgnoreReason, detail: str = "") -> ReadOutcome:
    return ReadOutcome(None, reason, detail)


def read_document(
    path: str,
    raw: bytes,
    *,
    keys: KeyDirectory,
    seen: Optional[SeenLedger] = None,
    content_keys: Optional[ContentKeys] = None,
    extra_public_keys: Optional[Mapping[str, str]] = None,
    supported_protocols: Sequence[int] = (PROTOCOL_VERSION,),
) -> ReadOutcome:
    """The read protocol of Companion 2, steps 1 to 10. Never raises for bad input: it returns the reason the document is ignored."""
    layout: Optional[LayoutMatch] = match_path(path)
    if layout is None:
        return _ignore(IgnoreReason.BAD_PATH)
    if layout.kind != "envelope":
        return _ignore(IgnoreReason.RESERVED_OR_RAW)
    doc_type = layout.doc_type
    if not isinstance(raw, (bytes, bytearray)) or len(raw) > max_document_bytes(doc_type):
        return _ignore(IgnoreReason.TOO_LARGE)
    try:
        envelope = loads_strict(bytes(raw).decode("utf-8"))
        if not isinstance(envelope, dict):
            return _ignore(IgnoreReason.MALFORMED, "not an object")
        unsigned = {key: value for key, value in envelope.items() if key != "sig"}
        signed_bytes = canonical_json_bytes(unsigned)
    except (UnicodeDecodeError, ValueError, RecursionError, CanonicalizationError):
        return _ignore(IgnoreReason.MALFORMED)
    if not REQUIRED_ENVELOPE_KEYS.issubset(envelope.keys()):
        return _ignore(IgnoreReason.MALFORMED, "missing envelope field")
    protocol = envelope["protocol"]
    if isinstance(protocol, bool) or not isinstance(protocol, int) or protocol not in supported_protocols:
        return _ignore(IgnoreReason.UNSUPPORTED_PROTOCOL)
    doc_id = envelope["doc_id"]
    writer = envelope["writer_peer_id"]
    revision = envelope["revision"]
    if envelope["doc_type"] != doc_type:
        return _ignore(IgnoreReason.TYPE_MISMATCH)
    if not isinstance(writer, str) or not isinstance(doc_id, str):
        return _ignore(IgnoreReason.MALFORMED, "identifiers must be strings")
    if layout.path_writer_peer_id is not None and writer != layout.path_writer_peer_id:
        return _ignore(IgnoreReason.WRITER_MISMATCH)
    if layout.expected_doc_id is not None and doc_id != layout.expected_doc_id:
        return _ignore(IgnoreReason.WRITER_MISMATCH, "doc_id differs from path")
    if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
        return _ignore(IgnoreReason.MALFORMED, "bad revision")
    if doc_type in IMMUTABLE_DOC_TYPES and revision != 1:
        return _ignore(IgnoreReason.MALFORMED, "immutable document with revision above 1")
    try:
        parse_timestamp(envelope["published_at"])
    except CanonicalizationError:
        return _ignore(IgnoreReason.MALFORMED, "bad published_at")
    sig = envelope["sig"]
    if (
        not isinstance(sig, dict)
        or sig.get("alg") != SIGNATURE_ALGORITHM
        or sig.get("kid") != writer
        or not isinstance(sig.get("value"), str)
    ):
        return _ignore(IgnoreReason.BAD_SIGNATURE, "bad signature block")
    public_key = (extra_public_keys or {}).get(writer) or keys.public_key_b64(writer)
    if public_key is None:
        return _ignore(IgnoreReason.UNKNOWN_KEY)
    if not verify_signature(public_key, signed_bytes, sig["value"]):
        return _ignore(IgnoreReason.BAD_SIGNATURE)
    envelope_sha256 = sha256_hex(signed_bytes)
    if seen is not None:
        previous = seen.get_seen(path)
        if previous is not None:
            previous_revision, previous_hash = previous
            if revision < previous_revision:
                return _ignore(IgnoreReason.ROLLBACK)
            if revision == previous_revision and envelope_sha256 != previous_hash:
                return _ignore(IgnoreReason.EQUIVOCATION)
    enc = envelope["enc"]
    body = envelope["body"]
    if enc is not None:
        if body is not None or not isinstance(enc, dict):
            return _ignore(IgnoreReason.MALFORMED, "enc and body are both present")
        key_id = enc.get("kid")
        content_key = content_keys.key_for(key_id) if content_keys is not None and isinstance(key_id, str) else None
        if content_key is None:
            return _ignore(IgnoreReason.DECRYPT_FAILED, "no content key")
        try:
            plaintext = decrypt_body(content_key, enc, encryption_aad(doc_type, doc_id, writer, revision))
            body = loads_strict(plaintext.decode("utf-8"))
        except (CryptoError, UnicodeDecodeError, ValueError):
            return _ignore(IgnoreReason.DECRYPT_FAILED)
    if not isinstance(body, dict):
        return _ignore(IgnoreReason.MALFORMED, "body is not an object")
    try:
        if len(canonical_json_bytes(body)) > BODY_LIMITS[doc_type]:
            return _ignore(IgnoreReason.TOO_LARGE, "body over limit")
        validate_body(doc_type, body)
        cross_check_writer(doc_type, doc_id, writer, body)
    except (SchemaError, CanonicalizationError) as exc:
        return _ignore(IgnoreReason.SCHEMA_INVALID, str(exc))
    if seen is not None:
        seen.record_seen(path, writer, revision, envelope_sha256)
    return ReadOutcome(
        VerifiedDocument(path, doc_type, doc_id, writer, revision, envelope["published_at"], body, envelope_sha256),
        None,
    )
