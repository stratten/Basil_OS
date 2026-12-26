"""Executor-side pairing (Companion 19).

The desktop opens a pairing session and publishes a ``pairing_offer``. In ``confirm`` mode it also shows a random six-digit code that is
never published. A phone proves it saw the offer (``proof``) and that its user typed the code (``code_mac``), then the desktop user
confirms. In ``folder_access`` mode anyone who can read the shared folder may enroll without a code or confirmation. That mode is an
explicit, off-by-default setting and every enrollment is audited and revocable.

Sessions live in memory only. A restart ends a session, which is the safe direction.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, Optional

from .canonical import format_timestamp, now_timestamp
from .crypto import b64decode, b64encode, verify_signature
from .models import TrustedPeer
from .schemas import COMMAND_TYPES
from .store import SubstrateStore

CONFIRM_TTL = timedelta(minutes=5)
FOLDER_ACCESS_TTL = timedelta(hours=24)
CONFIRMATION_TTL = timedelta(minutes=5)
MAX_CODE_ATTEMPTS = 3
CODE_MAC_PREFIX = b"basil-pair-v1"
DEFAULT_CONTROLLER_COMMANDS = tuple(sorted(COMMAND_TYPES - {"pair"}))


def proof_message(nonce: str, executor_peer_id: str) -> bytes:
    return nonce.encode("utf-8") + executor_peer_id.encode("utf-8")


def compute_code_mac(code: str, controller_sign_public_key_b64: str, executor_sign_public_key_b64: str, nonce: str) -> str:
    controller = b64decode(controller_sign_public_key_b64, expected_length=32)
    executor = b64decode(executor_sign_public_key_b64, expected_length=32)
    message = CODE_MAC_PREFIX + controller + executor + nonce.encode("utf-8")
    return b64encode(hmac.new(code.encode("utf-8"), message, hashlib.sha256).digest())


def _same_text(left: object, right: str) -> bool:
    return isinstance(left, str) and hmac.compare_digest(left.encode("utf-8"), right.encode("utf-8"))


@dataclass
class PairingSession:
    session_id: str
    nonce: str
    trust_level: str
    code: Optional[str]
    created_at: datetime
    expires_at: datetime
    failed_attempts: int = 0
    consumed: bool = False


@dataclass
class PendingPairing:
    request_id: str
    peer: TrustedPeer
    agree_public_key_b64: Optional[str]
    command_id: str
    expires_at: datetime


@dataclass(frozen=True)
class PairingDecision:
    outcome: str  # "enrolled" | "pending" | "rejected"
    reason_code: Optional[str] = None
    peer: Optional[TrustedPeer] = None
    request_id: Optional[str] = None


@dataclass
class PairingState:
    session: Optional[PairingSession] = None
    pending: Dict[str, PendingPairing] = field(default_factory=dict)


class PairingService:
    def __init__(
        self,
        store: SubstrateStore,
        executor_peer_id: str,
        executor_sign_public_key_b64: str,
        *,
        clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
        default_policy: Callable[[], str] = lambda: "all",
    ) -> None:
        self._store = store
        self._executor_id = executor_peer_id
        self._executor_key = executor_sign_public_key_b64
        self._clock = clock
        self._default_policy = default_policy
        self._state = PairingState()

    # session lifecycle

    def start(self, trust_level: str) -> PairingSession:
        if trust_level not in ("confirm", "folder_access"):
            raise ValueError("unknown trust level")
        now = self._clock()
        code = f"{secrets.randbelow(1_000_000):06d}" if trust_level == "confirm" else None
        ttl = CONFIRM_TTL if trust_level == "confirm" else FOLDER_ACCESS_TTL
        session = PairingSession(
            secrets.token_hex(8), secrets.token_urlsafe(16), trust_level, code, now, now + ttl
        )
        self._state.session = session
        self._store.add_audit("pairing_started", None, trust_level)
        return session

    def stop(self) -> None:
        if self._state.session is not None:
            self._state.session = None
            self._store.add_audit("pairing_stopped")

    def active_session(self) -> Optional[PairingSession]:
        session = self._state.session
        if session is None:
            return None
        if session.consumed or self._clock() >= session.expires_at:
            self._state.session = None
            return None
        return session

    def offer_body(self, display_name: str, substrate_id: str) -> Optional[Dict[str, Any]]:
        """The ``pairing_offer`` body for the active session, or None when no session is open."""
        session = self.active_session()
        if session is None:
            return None
        return {
            "executor_peer_id": self._executor_id,
            "executor_sign_public_key_b64": self._executor_key,
            "agree_public_key_b64": None,
            "nonce": session.nonce,
            "expires_at": format_timestamp(session.expires_at),
            "trust_level": session.trust_level,
            "display_name": display_name,
            "substrate_id": substrate_id,
        }

    # evaluating a pair command

    def evaluate(
        self,
        *,
        command_id: str,
        issuer_peer_id: str,
        issuer_display_name: str,
        issuer_platform: str,
        issuer_sign_public_key_b64: str,
        args: Dict[str, Any],
    ) -> PairingDecision:
        """The caller has already verified the envelope signature against the issuer's self-signed peer card."""
        existing = self._store.get_trusted_peer(issuer_peer_id)
        if existing is not None and not existing.is_revoked:
            return PairingDecision("rejected", "command_not_allowed")
        if existing is not None and existing.is_revoked:
            return PairingDecision("rejected", "revoked_peer")
        session = self.active_session()
        if session is None or not _same_text(args.get("nonce"), session.nonce):
            return PairingDecision("rejected", "unknown_peer")
        proof = args.get("proof")
        proof_ok = isinstance(proof, str) and verify_signature(
            issuer_sign_public_key_b64, proof_message(session.nonce, self._executor_id), proof
        )
        if not proof_ok:
            return PairingDecision("rejected", "bad_signature")
        if session.trust_level == "confirm":
            supplied = args.get("code_mac")
            expected = compute_code_mac(session.code or "", issuer_sign_public_key_b64, self._executor_key, session.nonce)
            if not isinstance(supplied, str) or not _same_text(supplied, expected):
                session.failed_attempts += 1
                self._store.add_audit("pairing_code_failed", issuer_peer_id, f"attempt {session.failed_attempts}")
                if session.failed_attempts >= MAX_CODE_ATTEMPTS:
                    self._state.session = None
                    self._store.add_audit("pairing_session_closed", None, "too many wrong codes")
                return PairingDecision("rejected", "policy_denied")
        peer = TrustedPeer(
            issuer_peer_id, issuer_display_name, issuer_platform, ("controller",), issuer_sign_public_key_b64,
            DEFAULT_CONTROLLER_COMMANDS, self._default_policy(), now_timestamp(),
        )
        agree = args.get("agree_public_key_b64")
        agree = agree if isinstance(agree, str) and agree else None
        if session.trust_level == "folder_access":
            self._enroll(peer, agree)
            self._store.add_audit("peer_auto_enrolled", issuer_peer_id, issuer_display_name[:100])
            return PairingDecision("enrolled", None, peer)
        session.consumed = True
        self._state.session = None
        request_id = secrets.token_hex(8)
        self._state.pending[request_id] = PendingPairing(request_id, peer, agree, command_id, self._clock() + CONFIRMATION_TTL)
        self._store.add_audit("pairing_awaiting_confirmation", issuer_peer_id, issuer_display_name[:100])
        return PairingDecision("pending", None, peer, request_id)

    # desktop confirmation

    def pending_requests(self) -> list[PendingPairing]:
        self.expire_pending()
        return list(self._state.pending.values())

    def expire_pending(self) -> list[PendingPairing]:
        """Returns the requests that just timed out so the executor can publish ``expired`` receipts."""
        now = self._clock()
        expired = [item for item in self._state.pending.values() if now >= item.expires_at]
        for item in expired:
            del self._state.pending[item.request_id]
            self._store.add_audit("pairing_confirmation_expired", item.peer.peer_id)
        return expired

    def confirm(self, request_id: str) -> Optional[PendingPairing]:
        self.expire_pending()
        item = self._state.pending.pop(request_id, None)
        if item is None:
            return None
        self._enroll(item.peer, item.agree_public_key_b64)
        self._store.add_audit("peer_enrolled", item.peer.peer_id, item.peer.display_name[:100])
        return item

    def deny(self, request_id: str) -> Optional[PendingPairing]:
        item = self._state.pending.pop(request_id, None)
        if item is not None:
            self._store.add_audit("pairing_denied", item.peer.peer_id)
        return item

    # internals

    def _enroll(self, peer: TrustedPeer, agree_public_key_b64: Optional[str]) -> None:
        self._store.upsert_trusted_peer(peer)
        if agree_public_key_b64:
            self._store.set_agreement_key(peer.peer_id, agree_public_key_b64)
