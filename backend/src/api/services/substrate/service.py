"""The substrate service: one object that owns the executor's background loop and the operations Settings calls.

Off by default. ``settings().enabled`` is the kill switch and is read on every pass, so turning it off takes effect without a restart.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Set

from .canonical import format_timestamp, now_timestamp
from .executor import CommandExecutor
from .identity import LoadedIdentity
from .keygrants import ContentKeyring
from .layout import ID_PATTERN
from .models import PublishedDoc, TrustedPeer
from .pairing import PairingService
from .ports import CommandDispatcher, TaskSnapshot, TaskSource
from .projection import index_entry, task_state_body, turn_page_bodies
from .publisher import DocumentPublisher, OwnershipConflict
from .store import SubstrateStore
from .transport.base import AuthRequired, SubstrateTransport, TransportError

logger = logging.getLogger(__name__)

FULL_PASS_SECONDS = 60.0
HEARTBEAT_SECONDS = 60.0
MAX_INDEX_TASKS = 500
_TASK_ID = re.compile(rf"^{ID_PATTERN}$")  # structural identifier validation, not language steering


class SubstrateService:
    def __init__(
        self,
        *,
        store: SubstrateStore,
        transport: SubstrateTransport,
        identity: LoadedIdentity,
        tasks: TaskSource,
        dispatcher: CommandDispatcher,
        keyring: ContentKeyring,
        enabled: Callable[[], bool] = lambda: True,
        default_policy: Callable[[], str] = lambda: "all",
        app_version: str = "",
        policy_hook: Callable[[], None] = lambda: None,
        clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
    ) -> None:
        self._store = store
        self._transport = transport
        self._identity = identity
        self._tasks = tasks
        self._enabled = enabled
        self._clock = clock
        self._app_version = app_version
        self._policy_hook = policy_hook
        self.keyring = keyring
        self.publisher = DocumentPublisher(store, transport, identity, keyring.current)
        self.pairing = PairingService(
            store, identity.identity.peer_id, identity.identity.sign_public_key_b64, clock=clock, default_policy=default_policy
        )
        self.executor = CommandExecutor(
            store=store, transport=transport, identity=identity, publisher=self.publisher, tasks=tasks, dispatcher=dispatcher,
            pairing=self.pairing, keyring=keyring, on_state_change=self.mark_dirty, clock=clock,
        )
        self._dirty: Set[str] = set()
        self._all_dirty = True
        self._force_republish = False
        self._index_cache: Dict[str, Dict[str, Any]] = {}
        self._wake = asyncio.Event()
        self._runner: Optional[asyncio.Task] = None
        self._cursor: Optional[str] = None
        self._substrate_id: Optional[str] = None
        self._last_heartbeat: Optional[datetime] = None
        self._last_full_pass: Optional[datetime] = None
        self.last_error: str = ""
        self.last_pass_at: Optional[str] = None

    @property
    def peer_id(self) -> str:
        return self._identity.identity.peer_id

    # lifecycle

    async def start(self) -> None:
        if self._runner is not None and not self._runner.done():
            return
        await self.executor.reconcile_startup()
        self._runner = asyncio.create_task(self._run(), name="substrate-service")

    async def stop(self) -> None:
        runner, self._runner = self._runner, None
        if runner is not None:
            runner.cancel()
            try:
                await runner
            except (asyncio.CancelledError, Exception):
                pass

    def mark_dirty(self, task_id: Optional[str] = None) -> None:
        if task_id:
            self._dirty.add(task_id)
        else:
            self._all_dirty = True
        self._wake.set()

    async def _run(self) -> None:
        failures = 0
        while True:
            try:
                if self._enabled():
                    await self.run_once()
                    failures = 0
                    self.last_error = ""
                await self._sleep_until_change()
            except asyncio.CancelledError:
                raise
            except AuthRequired:
                self.last_error = "The storage sign-in expired. Sign in again in Settings."
                await asyncio.sleep(30)
            except (TransportError, OSError) as exc:
                failures += 1
                self.last_error = f"Storage is unreachable ({type(exc).__name__})."
                await asyncio.sleep(min(300.0, 2.0 ** min(failures, 8)))
            except OwnershipConflict as exc:
                self.last_error = str(exc)
                await asyncio.sleep(60)
            except Exception:  # the loop must survive anything a single pass throws
                logger.exception("substrate: pass failed")
                self.last_error = "An unexpected error stopped a sync pass. It will retry."
                await asyncio.sleep(30)

    async def _sleep_until_change(self) -> None:
        if not self._enabled():
            await asyncio.sleep(5)
            return
        waiter = asyncio.create_task(self._transport.wait_for_changes([f"inbox/{self.peer_id}", "peers"], self._cursor))
        wake = asyncio.create_task(self._wake.wait())
        try:
            done, _ = await asyncio.wait({waiter, wake}, timeout=FULL_PASS_SECONDS, return_when=asyncio.FIRST_COMPLETED)
            if waiter in done and waiter.exception() is None:
                self._cursor = waiter.result().cursor
        finally:
            for task in (waiter, wake):
                if not task.done():
                    task.cancel()
            await asyncio.gather(waiter, wake, return_exceptions=True)
        self._wake.clear()

    # one pass

    async def run_once(self) -> None:
        self._policy_hook()
        await self._bootstrap()
        await self._sync_offer()
        await self.executor.process_inbox()
        await self._publish_tasks()
        await self._heartbeat()
        self.last_pass_at = now_timestamp()

    async def _bootstrap(self) -> None:
        if self._substrate_id is None:
            existing = await self._transport.get("manifest.json")
            if existing is None:
                self._substrate_id = str(uuid.uuid4())
                await self.publisher.publish(
                    "manifest", "manifest", "manifest.json",
                    {
                        "substrate_id": self._substrate_id, "created_at": now_timestamp(), "created_by_peer_id": self.peer_id,
                        "min_protocol": 1, "max_protocol": 1,
                        "encryption": "aes-256-gcm" if self.keyring.current() else "none",
                    },
                    encrypt=False,
                )
            else:
                try:
                    self._substrate_id = json.loads(existing.data.decode("utf-8"))["body"]["substrate_id"]
                except (ValueError, KeyError, TypeError):
                    self._substrate_id = str(uuid.uuid4())
        identity = self._identity.identity
        await self.publisher.publish(
            "peer_card", self.peer_id, f"peers/{self.peer_id}.json",
            {
                "peer_id": self.peer_id, "display_name": identity.display_name, "platform": identity.platform,
                "roles": list(identity.roles),
                "capabilities": {
                    "os_version": "", "app_version": self._app_version, "protocol_versions": [1], "tools": [], "local_models": [],
                    "can_run_shell": True,
                },
                "sign_public_key_b64": identity.sign_public_key_b64, "agree_public_key_b64": None,
            },
            encrypt=False,
        )

    async def _sync_offer(self) -> None:
        path = f"offers/{self.peer_id}.json"
        body = self.pairing.offer_body(self._identity.identity.display_name, self._substrate_id or "")
        if body is not None:
            await self.publisher.publish("pairing_offer", self.peer_id, path, body, encrypt=False)
            return
        known = self._store.get_published(path)
        if known is not None and known.transport_etag is not None:
            try:
                await self._transport.delete(path, expect_etag=known.transport_etag)
            except TransportError:
                return
            # keep the revision: a later offer must continue it, or readers' rollback detection would ignore the new offer
            self._store.record_published(
                PublishedDoc(path, known.revision, known.content_sha256, None, known.published_at)
            )

    async def _heartbeat(self) -> None:
        now = self._clock()
        if self._last_heartbeat is not None and (now - self._last_heartbeat).total_seconds() < HEARTBEAT_SECONDS:
            return
        await self.publisher.publish(
            "heartbeat", self.peer_id, f"heartbeats/{self.peer_id}.json",
            {"peer_id": self.peer_id, "alive_at": format_timestamp(now), "app_version": self._app_version}, encrypt=False, force=True,
        )
        self._last_heartbeat = now

    async def _publish_tasks(self) -> None:
        now = self._clock()
        full = self._all_dirty or self._last_full_pass is None or (now - self._last_full_pass).total_seconds() >= FULL_PASS_SECONDS
        dirty, self._dirty = self._dirty, set()
        force, self._force_republish = self._force_republish, False
        if not full and not dirty:
            return
        chain_ids = await self._tasks.list_chain_ids() if full else sorted(dirty)
        entries: List[Dict[str, Any]] = []
        for task_id in chain_ids:
            if not _TASK_ID.match(task_id) or not self._store.is_task_sync_enabled(task_id):
                continue
            snapshot = await self._tasks.snapshot(task_id)
            if snapshot is None:
                continue
            revision = await self._publish_snapshot(snapshot, force)
            entries.append(index_entry(snapshot, revision))
        if full:
            self._all_dirty = False
            self._last_full_pass = now
            self._index_cache = {entry["task_id"]: entry for entry in entries}
        else:
            self._index_cache.update({entry["task_id"]: entry for entry in entries})
        ordered = sorted(self._index_cache.values(), key=lambda entry: entry["updated_at"], reverse=True)
        await self.publisher.publish(
            "executor_index", self.peer_id, f"index/{self.peer_id}.json",
            {"executor_peer_id": self.peer_id, "tasks": ordered[:MAX_INDEX_TASKS], "truncated": len(ordered) > MAX_INDEX_TASKS},
            force=force,
        )

    async def _publish_snapshot(self, snapshot: TaskSnapshot, force: bool = False) -> int:
        task_id = snapshot.task_id
        for page in turn_page_bodies(snapshot):
            await self.publisher.publish(
                "turn_page", f"{task_id}:{page['page']:04d}", f"tasks/{task_id}/turns/{page['page']:04d}.json", page
            )
        origin = self._store.get_task_origin(task_id)
        state = task_state_body(snapshot, self.peer_id, origin.origin_peer_id if origin else self.peer_id)
        result = await self.publisher.publish("task_state", task_id, f"tasks/{task_id}/state.json", state, force=force)
        return result.revision

    # operations for Settings

    def status(self) -> Dict[str, Any]:
        session = self.pairing.active_session()
        return {
            "enabled": self._enabled(),
            "peer_id": self.peer_id,
            "last_error": self.last_error,
            "last_pass_at": self.last_pass_at,
            "diagnostics": list(self.executor.diagnostics),
            "encrypted": self.keyring.current() is not None,
            "pairing": None if session is None else {
                "trust_level": session.trust_level,
                "code": session.code,
                "expires_at": format_timestamp(session.expires_at),
            },
            "pending_confirmations": [
                {
                    "request_id": item.request_id, "peer_id": item.peer.peer_id, "display_name": item.peer.display_name,
                    "platform": item.peer.platform, "expires_at": format_timestamp(item.expires_at),
                }
                for item in self.pairing.pending_requests()
            ],
        }

    def peers(self) -> List[TrustedPeer]:
        return self._store.list_trusted_peers(include_revoked=True)

    async def start_pairing(self, trust_level: str) -> Dict[str, Any]:
        self.pairing.start(trust_level)
        self.mark_dirty()
        return self.status()

    async def stop_pairing(self) -> None:
        self.pairing.stop()
        self.mark_dirty()

    async def revoke_peer(self, peer_id: str) -> bool:
        """Revokes, removes the peer's key grant, and in encrypted mode rotates the content key for everyone who remains."""
        changed = self._store.revoke_peer(peer_id)
        if not changed:
            return False
        self._store.add_audit("peer_revoked", peer_id)
        path = f"keys/{self.peer_id}/{peer_id}.json"
        known = self._store.get_published(path)
        if known is not None and known.transport_etag is not None:
            try:
                await self._transport.delete(path, expect_etag=known.transport_etag)
            except TransportError:
                self._diagnose_grant_left(peer_id)
        if self.keyring.current() is not None:
            await self.rotate_content_key()
        return True

    def _diagnose_grant_left(self, peer_id: str) -> None:
        self.executor.diagnostics.append(f"The key grant for {peer_id[:8]} could not be removed from storage yet.")

    async def enable_encryption(self) -> None:
        if self.keyring.current() is None:
            await self.keyring.create_current()
        await self.rotate_content_key(create=False)

    async def rotate_content_key(self, *, create: bool = True) -> None:
        if create:
            await self.keyring.create_current()
        for peer in self._store.list_trusted_peers():
            await self.executor.publish_key_grant(peer.peer_id, force=True)
        self._force_republish = True
        self.mark_dirty()

    async def disable_encryption(self) -> None:
        await self.keyring.disable()
        self._force_republish = True
        self.mark_dirty()
