"""The executor side of remote control: reads command files from the inbox, authorizes them, applies them, publishes receipts.

Pipeline and limits are specified in Companion 4. A command is applied at most once because its id is inserted into the ledger before
anything is dispatched, and startup reconciliation never re-dispatches.
"""

from __future__ import annotations

import json
import logging
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Deque, Dict, List, Optional, Tuple

from .canonical import now_timestamp, parse_timestamp
from .command_handlers import apply_command
from .envelope import IgnoreReason, VerifiedDocument, read_document
from .identity import LoadedIdentity
from .keygrants import ContentKeyring, build_key_grant_body
from .models import TrustedPeer
from .pairing import PairingService
from .ports import CommandDispatcher, TaskSource
from .publisher import DocumentPublisher
from .store import SubstrateStore
from .transport.base import SubstrateTransport, TransportError

logger = logging.getLogger(__name__)

MAX_PENDING_FILES_PER_ISSUER = 200
COMMANDS_PER_MINUTE = 30
BAD_SIGNATURES_PER_MINUTE = 5
MUTE_FOR = timedelta(minutes=10)
FUTURE_ALLOWANCE = timedelta(minutes=5)
SIGNATURE_FAILURES = (IgnoreReason.BAD_SIGNATURE, IgnoreReason.UNKNOWN_KEY)


class CommandExecutor:
    def __init__(
        self,
        *,
        store: SubstrateStore,
        transport: SubstrateTransport,
        identity: LoadedIdentity,
        publisher: DocumentPublisher,
        tasks: TaskSource,
        dispatcher: CommandDispatcher,
        pairing: PairingService,
        keyring: ContentKeyring,
        on_state_change: Callable[[Optional[str]], Any] = lambda task_id: None,
        clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
    ) -> None:
        self._store = store
        self._transport = transport
        self._identity = identity
        self._publisher = publisher
        self._tasks = tasks
        self._dispatcher = dispatcher
        self._pairing = pairing
        self._keyring = keyring
        self._on_state_change = on_state_change
        self._clock = clock
        self._recent: Dict[str, Deque[datetime]] = defaultdict(deque)
        self._bad_signatures: Dict[str, Deque[datetime]] = defaultdict(deque)
        self._muted_until: Dict[str, datetime] = {}
        self._pair_commands: Dict[str, str] = {}  # pairing request id -> command id
        self.diagnostics: List[str] = []

    @property
    def _self_id(self) -> str:
        return self._identity.identity.peer_id

    # inbox processing

    async def process_inbox(self) -> int:
        """One pass over every issuer's inbox. Returns how many commands were decided. Transport errors propagate to the caller's retry."""
        handled = 0
        for issuer in await self._issuers():
            if self._is_muted(issuer):
                continue
            entries = await self._transport.list(f"inbox/{self._self_id}/{issuer}")
            if len(entries) > MAX_PENDING_FILES_PER_ISSUER:
                self._diagnose(f"{issuer[:8]} has more than {MAX_PENDING_FILES_PER_ISSUER} unprocessed commands; the rest are left unread")
                entries = entries[:MAX_PENDING_FILES_PER_ISSUER]
            readable = []
            for entry in entries:
                cmd_id = entry.path.rsplit("/", 1)[-1].removesuffix(".json")
                if self._store.ledger_get(cmd_id) is not None:
                    continue
                read = await self._read_command(issuer, entry.path)
                if read is not None:
                    readable.append(read)
            # An issuer's commands apply in the order it issued them (a pause before a cancel, a start before a note), whatever the listing order.
            readable.sort(key=lambda read: (parse_timestamp(read[0].body["issued_at"]), read[0].body["cmd_id"]))
            for read in readable:
                if await self._apply_read(issuer, *read):
                    handled += 1
        await self.publish_pending_receipts()
        await self._expire_confirmations()
        return handled

    async def _issuers(self) -> List[str]:
        issuers = [peer.peer_id for peer in self._store.list_trusted_peers(include_revoked=True)]
        if self._pairing.active_session() is not None:
            for entry in await self._transport.list("peers"):
                peer_id = entry.path.rsplit("/", 1)[-1].removesuffix(".json")
                if peer_id not in issuers and peer_id != self._self_id:
                    issuers.append(peer_id)
        return issuers

    def _is_muted(self, issuer: str) -> bool:
        until = self._muted_until.get(issuer)
        if until is None:
            return False
        if self._clock() >= until:
            del self._muted_until[issuer]
            return False
        return True

    def _note_bad_signature(self, issuer: str) -> None:
        now = self._clock()
        window = self._bad_signatures[issuer]
        window.append(now)
        while window and now - window[0] > timedelta(minutes=1):
            window.popleft()
        if len(window) > BAD_SIGNATURES_PER_MINUTE:
            self._muted_until[issuer] = now + MUTE_FOR
            self._diagnose(f"{issuer[:8]} sent too many commands with bad signatures and is muted for 10 minutes")
            self._store.add_audit("issuer_muted", issuer, "bad signatures")

    def _rate_limited(self, issuer: str) -> bool:
        now = self._clock()
        window = self._recent[issuer]
        while window and now - window[0] > timedelta(minutes=1):
            window.popleft()
        if len(window) >= COMMANDS_PER_MINUTE:
            return True
        window.append(now)
        return False

    def _diagnose(self, message: str) -> None:
        logger.warning("substrate: %s", message)
        if message not in self.diagnostics:
            self.diagnostics.append(message)
            del self.diagnostics[:-20]

    async def _read_command(self, issuer: str, path: str) -> Optional[Tuple[VerifiedDocument, Optional[TrustedPeer], Optional[Dict[str, str]]]]:
        fetched = await self._transport.get(path)
        if fetched is None:
            return None
        peer = self._store.get_trusted_peer(issuer)
        extra: Optional[Dict[str, str]] = None
        if peer is None:
            card_key = await self._peer_card_key(issuer)
            if card_key is None:
                return None
            extra = {issuer: card_key}
        outcome = read_document(
            path, fetched.data, keys=self._store, seen=self._store, content_keys=self._keyring, extra_public_keys=extra
        )
        if outcome.document is None:
            if outcome.reason in SIGNATURE_FAILURES:
                self._note_bad_signature(issuer)
            return None
        body = outcome.document.body
        if body["executor_peer_id"] != self._self_id or body["issuer_peer_id"] != issuer:
            return None
        return outcome.document, peer, extra

    async def _apply_read(self, issuer: str, document: VerifiedDocument, peer: Optional[TrustedPeer], extra: Optional[Dict[str, str]]) -> bool:
        body = document.body
        if peer is None and body["type"] != "pair":
            self._store.add_audit("unknown_peer_command", issuer)
            return False
        if self._rate_limited(issuer):
            if self._store.ledger_begin(body["cmd_id"], issuer, body["task_id"], body["type"]):
                await self._finalize(body["cmd_id"], "rejected", "policy_denied", "too many commands per minute")
            return True
        if not self._store.ledger_begin(body["cmd_id"], issuer, body["task_id"], body["type"]):
            return False
        try:
            await self._decide(document, peer, extra)
        except TransportError:
            raise
        except Exception:  # one bad command must not stop the inbox
            logger.exception("substrate: command %s failed", body["cmd_id"])
            await self._finalize(body["cmd_id"], "rejected", "internal_error", "the command could not be applied")
        return True

    async def _peer_card_key(self, issuer: str) -> Optional[str]:
        fetched = await self._transport.get(f"peers/{issuer}.json")
        if fetched is None:
            return None
        try:
            envelope = json.loads(fetched.data.decode("utf-8"))
            key = envelope["body"]["sign_public_key_b64"]
        except (ValueError, KeyError, TypeError):
            return None
        outcome = read_document(f"peers/{issuer}.json", fetched.data, keys=self._store, extra_public_keys={issuer: key})
        return key if outcome.document is not None else None

    # one decision

    async def _decide(self, document: VerifiedDocument, peer: Optional[TrustedPeer], extra: Optional[Dict[str, str]]) -> None:
        body = document.body
        cmd_id = body["cmd_id"]
        if body["type"] == "pair":
            await self._decide_pair(document, peer, extra)
            return
        assert peer is not None
        if peer.is_revoked:
            await self._finalize(cmd_id, "rejected", "revoked_peer", "this device was removed")
            return
        if "controller" not in peer.roles:
            await self._finalize(cmd_id, "rejected", "role_not_allowed", "this device cannot control Basil")
            return
        if body["type"] not in peer.allowed_commands:
            await self._finalize(cmd_id, "rejected", "command_not_allowed", "this device may not send that command")
            return
        now = self._clock()
        if parse_timestamp(body["expires_at"]) <= now:
            await self._finalize(cmd_id, "expired", "expired", "the command expired before it was applied")
            return
        if parse_timestamp(body["issued_at"]) > now + FUTURE_ALLOWANCE:
            await self._finalize(cmd_id, "rejected", "invalid_args", "the command is dated in the future")
            return
        self._store.ledger_set_status(cmd_id, "applying")
        self._store.touch_peer(peer.peer_id)
        result = await apply_command(body, peer, self._tasks, self._dispatcher, self._store)
        await self._finalize(cmd_id, result.status, result.reason_code, result.message, result.result)
        if result.status == "applied":
            await self._notify(body["task_id"] or result.result.get("task_id"))

    async def _decide_pair(self, document: VerifiedDocument, peer: Optional[TrustedPeer], extra: Optional[Dict[str, str]]) -> None:
        body = document.body
        cmd_id = body["cmd_id"]
        if peer is not None:
            await self._finalize(cmd_id, "rejected", "command_not_allowed", "this device is already paired")
            return
        card = await self._peer_card(body["issuer_peer_id"], extra or {})
        if card is None:
            await self._finalize(cmd_id, "rejected", "unknown_peer", "no readable peer card")
            return
        decision = self._pairing.evaluate(
            command_id=cmd_id,
            issuer_peer_id=body["issuer_peer_id"],
            issuer_display_name=card["display_name"],
            issuer_platform=card["platform"],
            issuer_sign_public_key_b64=card["sign_public_key_b64"],
            args=body["args"],
        )
        if decision.outcome == "rejected":
            await self._finalize(cmd_id, "rejected", decision.reason_code, "pairing was refused")
        elif decision.outcome == "pending":
            self._store.ledger_set_status(cmd_id, "applying")
            self._pair_commands[decision.request_id] = cmd_id
        else:
            await self._finalize(cmd_id, "applied", None, "paired")
            await self.publish_key_grant(body["issuer_peer_id"])

    async def _peer_card(self, issuer: str, extra: Dict[str, str]) -> Optional[Dict[str, Any]]:
        path = f"peers/{issuer}.json"
        fetched = await self._transport.get(path)
        if fetched is None:
            return None
        outcome = read_document(path, fetched.data, keys=self._store, extra_public_keys=extra)
        return None if outcome.document is None else outcome.document.body

    # receipts

    async def _finalize(
        self, cmd_id: str, status: str, reason: Optional[str], message: str = "", result: Optional[Dict[str, Any]] = None
    ) -> None:
        self._store.ledger_set_status(cmd_id, status, reason=reason, result={"message": message, **(result or {})})
        try:
            await self._publish_receipt(cmd_id)
        except TransportError as exc:
            logger.info("substrate: receipt for %s will be retried: %s", cmd_id, type(exc).__name__)

    async def _publish_receipt(self, cmd_id: str) -> None:
        row = self._store.ledger_get(cmd_id)
        if row is None or row.status not in ("applied", "rejected", "expired"):
            return
        stored = json.loads(row.result_json) if row.result_json else {}
        message = str(stored.pop("message", ""))[:500]
        body = {
            "cmd_id": cmd_id,
            "issuer_peer_id": row.issuer_peer_id,
            "status": row.status,
            "reason_code": row.reason if row.status != "applied" else None,
            "message": message,
            "result": _small(stored),
            "applied_at": now_timestamp(),
        }
        await self._publisher.publish(
            "receipt", cmd_id, f"receipts/{self._self_id}/{cmd_id}.json", body, encrypt=row.type != "pair"
        )
        self._store.ledger_mark_receipt_published(cmd_id)

    async def publish_pending_receipts(self) -> None:
        for row in self._store.ledger_unpublished_receipts():
            try:
                await self._publish_receipt(row.cmd_id)
            except TransportError:
                return

    async def reconcile_startup(self) -> int:
        """Commands stuck in ``applying`` after a crash are never re-dispatched. Pair commands wait for the desktop user, everything else
        is closed as ``internal_error`` because the executor cannot prove what happened."""
        closed = 0
        for row in self._store.ledger_in_status("applying"):
            if row.type == "pair":
                self._store.ledger_set_status(row.cmd_id, "rejected", reason="expired", result={"message": "the desktop restarted"})
            else:
                self._store.ledger_set_status(
                    row.cmd_id, "rejected", reason="internal_error", result={"message": "the desktop restarted while applying this"}
                )
            closed += 1
        await self.publish_pending_receipts()
        return closed

    async def _notify(self, task_id: Optional[str]) -> None:
        result = self._on_state_change(task_id)
        if hasattr(result, "__await__"):
            await result

    # pairing confirmation by the desktop user

    async def confirm_pairing(self, request_id: str) -> bool:
        item = self._pairing.confirm(request_id)
        cmd_id = self._pair_commands.pop(request_id, None)
        if item is None:
            return False
        if cmd_id is not None:
            await self._finalize(cmd_id, "applied", None, "paired")
        await self.publish_key_grant(item.peer.peer_id)
        return True

    async def deny_pairing(self, request_id: str) -> bool:
        item = self._pairing.deny(request_id)
        cmd_id = self._pair_commands.pop(request_id, None)
        if item is None:
            return False
        if cmd_id is not None:
            await self._finalize(cmd_id, "rejected", "policy_denied", "the desktop declined")
        return True

    async def _expire_confirmations(self) -> None:
        for item in self._pairing.expire_pending():
            cmd_id = self._pair_commands.pop(item.request_id, None)
            if cmd_id is not None:
                await self._finalize(cmd_id, "expired", "expired", "nobody confirmed in time")

    # encrypted mode

    async def publish_key_grant(self, recipient_peer_id: str, *, force: bool = False) -> bool:
        """Wraps the current content key for one paired controller. Returns False when encryption is off or the peer sent no agreement key."""
        key = self._keyring.current()
        agree = self._store.get_agreement_key(recipient_peer_id)
        peer = self._store.get_trusted_peer(recipient_peer_id)
        if key is None or agree is None or peer is None or peer.is_revoked:
            return False
        grant = build_key_grant_body(key, self._self_id, recipient_peer_id, agree)
        await self._publisher.publish(
            "key_grant", recipient_peer_id, f"keys/{self._self_id}/{recipient_peer_id}.json", grant, encrypt=False, force=True
        )
        return True


def _small(result: Dict[str, Any]) -> Dict[str, Any]:
    """Receipts are limited to 4 KiB. Only short scalar facts such as a new task id belong in one."""
    return {key: value for key, value in result.items() if isinstance(value, (str, int, bool)) and len(str(value)) <= 200}
