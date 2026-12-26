"""Publishes this peer's documents to the transport (Companion 3 write path).

Single writer per document: this peer remembers the revision and etag it last wrote in ``substrate_published_docs`` and writes the next
revision with a compare-and-swap. A lost local record is repaired from the file itself, but only when this peer is its writer.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, Callable, Dict, Optional

from .canonical import canonical_json_bytes, now_timestamp, sha256_hex
from .crypto import verify_signature
from .envelope import ContentKey, SignedDocument, build_document
from .identity import LoadedIdentity
from .layout import match_path
from .models import PublishedDoc
from .schemas import IMMUTABLE_DOC_TYPES
from .store import SubstrateStore
from .transport.base import PreconditionFailed, SubstrateTransport


class OwnershipConflict(RuntimeError):
    """A document at our path is signed by a different writer. Two installations share a peer id or someone planted a file."""


@dataclass(frozen=True)
class PublishResult:
    published: bool
    revision: int
    etag: Optional[str]


class DocumentPublisher:
    def __init__(
        self,
        store: SubstrateStore,
        transport: SubstrateTransport,
        identity: LoadedIdentity,
        content_key: Callable[[], Optional[ContentKey]] = lambda: None,
    ) -> None:
        self._store = store
        self._transport = transport
        self._identity = identity
        self._content_key = content_key

    @property
    def peer_id(self) -> str:
        return self._identity.identity.peer_id

    async def publish(
        self, doc_type: str, doc_id: str, path: str, body: Dict[str, Any], *, encrypt: bool = True, force: bool = False
    ) -> PublishResult:
        """Writes the body at ``path`` unless this peer already published identical content (``force`` writes a new revision anyway, used to
        re-encrypt under a new key). Returns what is now current."""
        layout = match_path(path)
        if layout is None or layout.kind != "envelope" or layout.doc_type != doc_type:
            raise ValueError("path does not hold this document type")
        content_hash = sha256_hex(canonical_json_bytes(body))
        known = self._store.get_published(path)
        if known is not None and known.transport_etag is not None and (
            (known.content_sha256 == content_hash and not force) or doc_type in IMMUTABLE_DOC_TYPES
        ):
            return PublishResult(False, known.revision, known.transport_etag)
        immutable = doc_type in IMMUTABLE_DOC_TYPES
        revision = 1 if immutable else (known.revision + 1 if known else 1)
        expect_etag = None if immutable else (known.transport_etag if known else None)
        key = self._content_key() if encrypt else None
        document = self._build(doc_type, doc_id, body, revision, key)
        try:
            etag = await self._transport.put(path, document.data, expect_etag=expect_etag)
        except PreconditionFailed:
            if immutable:
                return await self._adopt_existing_immutable(path, content_hash)
            revision, expect_etag = await self._repair(path, revision)
            document = self._build(doc_type, doc_id, body, revision, key)
            etag = await self._transport.put(path, document.data, expect_etag=expect_etag)
        self._store.record_published(PublishedDoc(path, revision, content_hash, etag, now_timestamp()))
        return PublishResult(True, revision, etag)

    def _build(self, doc_type: str, doc_id: str, body: Dict[str, Any], revision: int, key: Optional[ContentKey]) -> SignedDocument:
        return build_document(
            doc_type=doc_type, doc_id=doc_id, writer_peer_id=self.peer_id, revision=revision, body=body,
            signing_key=self._identity.signing_key, content_key=key,
        )

    async def _repair(self, path: str, attempted_revision: int) -> tuple[int, Optional[str]]:
        """Our record disagreed with the file. Adopt the file's revision and etag if we wrote it, else stop."""
        current = await self._transport.get(path)
        if current is None:
            return attempted_revision, None
        try:
            envelope = json.loads(current.data.decode("utf-8"))
            writer, remote_revision = envelope["writer_peer_id"], int(envelope["revision"])
        except (ValueError, KeyError, TypeError):
            raise OwnershipConflict(f"{path} holds a document this peer cannot read") from None
        if writer != self.peer_id or not self._signed_by_us(envelope):
            raise OwnershipConflict(f"{path} is written by another peer")
        return max(attempted_revision, remote_revision + 1), current.etag

    async def _adopt_existing_immutable(self, path: str, content_hash: str) -> PublishResult:
        """An immutable document already exists. If this peer wrote it (a retry after a lost response) treat it as published."""
        current = await self._transport.get(path)
        if current is None:
            raise PreconditionFailed("the file disappeared during publish")
        try:
            envelope = json.loads(current.data.decode("utf-8"))
            ours = envelope["writer_peer_id"] == self.peer_id and self._signed_by_us(envelope)
        except (ValueError, KeyError, TypeError):
            ours = False
        if not ours:
            raise OwnershipConflict(f"{path} is written by another peer")
        self._store.record_published(PublishedDoc(path, 1, content_hash, current.etag, now_timestamp()))
        return PublishResult(False, 1, current.etag)

    def _signed_by_us(self, envelope: Dict[str, Any]) -> bool:
        """True only when the envelope's signature verifies under this peer's own key, so a planted lookalike is not adopted."""
        try:
            unsigned = {key: value for key, value in envelope.items() if key != "sig"}
            return verify_signature(
                self._identity.identity.sign_public_key_b64, canonical_json_bytes(unsigned), envelope["sig"]["value"]
            )
        except (KeyError, TypeError, ValueError):
            return False
