"""Builds, starts, stops and reconfigures the substrate service from the saved preferences.

The feature is off by default. Nothing here runs unless ``substrate.enabled`` is true, and turning it off stops the loop.
"""

from __future__ import annotations

import asyncio
import logging
import platform as platform_module
import socket
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, Optional

import httpx

from api.core.models.preference_models.substrate import SubstrateSettings

from .identity import CredentialStoreVault, IdentityKeyMissing, IdentityMismatch, KeyVault, VaultNotReady, load_or_create_identity
from .keygrants import ContentKeyring
from .loopback_adapter import BackendTaskSource, LoopbackClient, LoopbackDispatcher
from .service import SubstrateService
from .store import SubstrateStore
from .transport.base import SubstrateTransport, TransportNotConfigured
from .transport.local_folder import LocalFolderTransport
from .transport.oauth_clients import dropbox_client_id, google_client
from .transport.registry import TransportRegistry

logger = logging.getLogger(__name__)

PLATFORM_BY_SYSTEM = {"Darwin": "macos", "Windows": "windows", "Linux": "linux"}
GOOGLE_TOKENS_KEY = "substrate.google_drive.tokens"
GOOGLE_SECRET_KEY = "substrate.google_drive.client_secret"


def build_registry(credential_store: object) -> TransportRegistry:
    registry = TransportRegistry()

    def local_folder(settings: SubstrateSettings) -> SubstrateTransport:
        if not settings.local_folder_path.strip():
            raise TransportNotConfigured("No shared folder is chosen yet. Choose a folder below.")
        return LocalFolderTransport(settings.local_folder_path)

    def dropbox(settings: SubstrateSettings) -> SubstrateTransport:
        from .transport.dropbox import DropboxTransport
        from .transport.dropbox_oauth import CredentialTokenStore, DropboxAuth

        client_id, _own = dropbox_client_id(settings.oauth_client_id_overrides.get("dropbox", ""))
        if not client_id:
            raise TransportNotConfigured("Dropbox is chosen but not signed in yet. Choose Sign in with Dropbox below.")
        client = httpx.AsyncClient()
        return DropboxTransport(DropboxAuth(client_id, CredentialTokenStore(credential_store), client), client)

    def google_drive(settings: SubstrateSettings) -> SubstrateTransport:
        from .transport.dropbox_oauth import CredentialTokenStore
        from .transport.google_drive import GoogleDriveTransport
        from .transport.google_oauth import GoogleAuth

        client_id, client_secret, _own = google_client(settings.oauth_client_id_overrides.get("google_drive", ""), lambda: credential_store.read(GOOGLE_SECRET_KEY))
        if not client_id or not client_secret:
            raise TransportNotConfigured("Google Drive is chosen but not signed in yet. Choose Sign in with Google below.")
        client = httpx.AsyncClient(timeout=httpx.Timeout(30.0))
        return GoogleDriveTransport(GoogleAuth(client_id, client_secret, CredentialTokenStore(credential_store, GOOGLE_TOKENS_KEY), client), client)

    registry.register("local_folder", local_folder)
    registry.register("dropbox", dropbox)
    registry.register("google_drive", google_drive)
    return registry


class SubstrateRuntime:
    def __init__(
        self,
        store_path: Path,
        settings_loader: Callable[[], SubstrateSettings],
        *,
        vault: Optional[KeyVault] = None,
        credential_store: Optional[object] = None,
        loopback: Optional[LoopbackClient] = None,
        app_version: str = "",
    ) -> None:
        self._store = SubstrateStore(store_path)
        self._settings_loader = settings_loader
        self._vault = vault or CredentialStoreVault()
        self._credential_store = credential_store
        self._loopback = loopback or LoopbackClient()
        self._app_version = app_version
        self._lock = asyncio.Lock()
        self.service: Optional[SubstrateService] = None
        self.state: str = "off"
        self.detail: str = ""
        self._built_for: Optional[Dict[str, Any]] = None
        self._sign_in_task: Optional["asyncio.Task[None]"] = None
        self.dropbox_sign_in: Dict[str, str] = {"state": "idle", "detail": ""}
        self.google_sign_in: Dict[str, str] = {"state": "idle", "detail": ""}

    @property
    def store(self) -> SubstrateStore:
        return self._store

    async def configure(self) -> None:
        """Brings the running service in line with the saved settings. Safe to call after any settings change."""
        async with self._lock:
            settings = self._settings_loader()
            wanted = {"transport": settings.transport, "folder": settings.local_folder_path, "client_ids": dict(settings.oauth_client_id_overrides)}
            if not settings.enabled or settings.transport == "none":
                await self._stop_locked()
                self.state, self.detail = "off", ""
                return
            if self.service is not None and self._built_for == wanted:
                await self._apply_encryption(settings)
                return
            await self._stop_locked()
            await self._start_locked(settings, wanted)

    async def rebuild(self) -> None:
        """Drops the running service and builds it again, for example after a storage sign-in changed."""
        async with self._lock:
            await self._stop_locked()
        await self.configure()

    def _dropbox_client_id(self) -> str:
        return dropbox_client_id(self._settings_loader().oauth_client_id_overrides.get("dropbox", ""))[0]

    def _token_store(self):
        from .transport.dropbox_oauth import CredentialTokenStore

        return CredentialTokenStore(self._credential_store or _default_credential_store())

    def dropbox_status(self) -> Dict[str, Any]:
        own = dropbox_client_id(self._settings_loader().oauth_client_id_overrides.get("dropbox", ""))[1]
        return {"signed_in": self._token_store().load() is not None, "built_in": bool(dropbox_client_id("")[0]), "using_own_app": own, **self.dropbox_sign_in}

    async def begin_dropbox_sign_in(self) -> str:
        """Starts the browser sign-in and returns the Dropbox page for the caller to open. The code arrives on a loopback listener; the task finishes on its own."""
        from .transport.dropbox_oauth import connect_interactively

        client_id = self._dropbox_client_id()
        if not client_id:
            raise ValueError("Basil has no Dropbox app registered in this build. Enter your own Dropbox app key under Use my own Dropbox app.")
        await self._cancel_sign_in()
        url_future: "asyncio.Future[str]" = asyncio.get_running_loop().create_future()
        token_store = self._token_store()

        def hand_over(url: str) -> None:
            if not url_future.done():
                url_future.set_result(url)

        async def run() -> None:
            client = httpx.AsyncClient()
            try:
                await connect_interactively(client_id, token_store, client, hand_over)
                self.dropbox_sign_in = {"state": "connected", "detail": ""}
                await self.rebuild()
            except asyncio.CancelledError:
                self.dropbox_sign_in = {"state": "idle", "detail": ""}
                raise
            except Exception as exc:
                logger.warning("Dropbox sign-in failed: %s", type(exc).__name__)
                self.dropbox_sign_in = {"state": "failed", "detail": str(exc) or "The Dropbox sign-in did not finish."}
                if not url_future.done():
                    url_future.set_exception(exc)
            finally:
                await client.aclose()

        self.dropbox_sign_in = {"state": "waiting", "detail": "Waiting for you to approve Basil in your browser."}
        self._sign_in_task = asyncio.create_task(run())
        try:
            return await asyncio.wait_for(url_future, timeout=10)
        except Exception as exc:
            raise ValueError(str(exc) or "The Dropbox sign-in could not start") from exc

    # Google Drive: the same shape as Dropbox. The client secret of a desktop-type Google client is kept in the credential store, never in preferences.

    def _google_resolved(self) -> tuple[str, str, bool]:
        return google_client(self._settings_loader().oauth_client_id_overrides.get("google_drive", ""), lambda: self._credentials().read(GOOGLE_SECRET_KEY))

    def _credentials(self) -> object:
        return self._credential_store or _default_credential_store()

    def _google_token_store(self):
        from .transport.dropbox_oauth import CredentialTokenStore

        return CredentialTokenStore(self._credentials(), GOOGLE_TOKENS_KEY)

    def google_status(self) -> Dict[str, Any]:
        built_in_id, built_in_secret, _ = google_client("", lambda: None)
        return {
            "signed_in": self._google_token_store().load() is not None,
            "has_secret": bool(self._credentials().read(GOOGLE_SECRET_KEY)),
            "built_in": bool(built_in_id and built_in_secret),
            "using_own_app": self._google_resolved()[2],
            **self.google_sign_in,
        }

    async def set_google_client_secret(self, secret: str) -> None:
        """Saves the secret, or removes it when empty. A changed secret ends the current sign-in, so a stale grant never meets a new client."""
        secret = secret.strip()
        previous = self._credentials().read(GOOGLE_SECRET_KEY) or ""
        if secret == previous:
            return
        if secret:
            self._credentials().save(GOOGLE_SECRET_KEY, secret)
        else:
            self._credentials().delete(GOOGLE_SECRET_KEY)
        if previous:
            self._google_token_store().clear()
            self.google_sign_in = {"state": "idle", "detail": ""}

    async def begin_google_sign_in(self) -> str:
        """Starts the browser sign-in and returns Google's consent page for the caller to open. The code arrives on a loopback listener; the task finishes on its own."""
        from .transport.google_oauth import connect_interactively

        client_id, client_secret, own = self._google_resolved()
        if own and not client_secret:
            raise ValueError("Enter the client secret of your own Google app first, then sign in.")
        if not client_id or not client_secret:
            raise ValueError("Basil has no Google app registered in this build. Enter your own client ID and secret under Use my own Google app.")
        await self._cancel_sign_in()
        url_future: "asyncio.Future[str]" = asyncio.get_running_loop().create_future()
        token_store = self._google_token_store()

        def hand_over(url: str) -> None:
            if not url_future.done():
                url_future.set_result(url)

        async def run() -> None:
            client = httpx.AsyncClient(timeout=httpx.Timeout(30.0))
            try:
                await connect_interactively(client_id, client_secret, token_store, client, hand_over)
                self.google_sign_in = {"state": "connected", "detail": ""}
                await self.rebuild()
            except asyncio.CancelledError:
                self.google_sign_in = {"state": "idle", "detail": ""}
                raise
            except Exception as exc:
                logger.warning("Google Drive sign-in failed: %s", type(exc).__name__)
                self.google_sign_in = {"state": "failed", "detail": str(exc) or "The Google Drive sign-in did not finish."}
                if not url_future.done():
                    url_future.set_exception(exc)
            finally:
                await client.aclose()

        self.google_sign_in = {"state": "waiting", "detail": "Waiting for you to approve Basil in your browser."}
        self._sign_in_task = asyncio.create_task(run())
        try:
            return await asyncio.wait_for(url_future, timeout=10)
        except Exception as exc:
            raise ValueError(str(exc) or "The Google Drive sign-in could not start") from exc

    async def sign_out_google(self) -> None:
        from .transport.google_oauth import GoogleAuth

        await self._cancel_sign_in()
        client = httpx.AsyncClient(timeout=httpx.Timeout(30.0))
        try:
            client_id, client_secret, _own = self._google_resolved()
            await GoogleAuth(client_id, client_secret, self._google_token_store(), client).revoke()
        finally:
            await client.aclose()
        self.google_sign_in = {"state": "idle", "detail": ""}
        await self.rebuild()

    async def _cancel_sign_in(self) -> None:
        task, self._sign_in_task = self._sign_in_task, None
        if task is not None and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def sign_out_dropbox(self) -> None:
        from .transport.dropbox_oauth import DropboxAuth

        await self._cancel_sign_in()
        client = httpx.AsyncClient()
        try:
            await DropboxAuth(self._dropbox_client_id(), self._token_store(), client).revoke()
        finally:
            await client.aclose()
        self.dropbox_sign_in = {"state": "idle", "detail": ""}
        await self.rebuild()

    async def shutdown(self) -> None:
        await self._cancel_sign_in()
        async with self._lock:
            await self._stop_locked()
            await self._loopback.close()
            self.state = "off"

    async def _stop_locked(self) -> None:
        service, self.service, self._built_for = self.service, None, None
        if service is not None:
            await service.stop()

    async def _start_locked(self, settings: SubstrateSettings, wanted: Dict[str, Any]) -> None:
        credential_store = self._credential_store or _default_credential_store()
        transport, diagnostic = build_registry(credential_store).create(settings.transport, settings)
        if transport is None:
            self.state, self.detail = "error", diagnostic
            return
        try:
            identity = await load_or_create_identity(
                self._store, self._vault, platform=PLATFORM_BY_SYSTEM.get(platform_module.system(), "linux"),
                display_name=socket.gethostname().split(".")[0] or "Basil desktop", roles=("executor",),
            )
        except VaultNotReady:
            self.state, self.detail = "error", "Waiting for the credential vault."
            return
        except (IdentityKeyMissing, IdentityMismatch) as exc:
            self.state, self.detail = "error", f"The device identity needs attention ({type(exc).__name__})."
            return
        keyring = ContentKeyring(self._vault)
        await keyring.load()
        service = SubstrateService(
            store=self._store, transport=transport, identity=identity, tasks=BackendTaskSource(self._loopback),
            dispatcher=LoopbackDispatcher(self._loopback), keyring=keyring, enabled=lambda: self._settings_loader().enabled,
            default_policy=lambda: self._settings_loader().default_approval_policy, app_version=self._app_version,
            policy_hook=self._apply_policy,
        )
        self.service, self._built_for = service, wanted
        await self._apply_encryption(settings)
        await service.start()
        self.state, self.detail = "running", ""

    async def _apply_encryption(self, settings: SubstrateSettings) -> None:
        service = self.service
        if service is None:
            return
        has_key = service.keyring.current() is not None
        if settings.encrypt_documents and not has_key:
            await service.enable_encryption()
        elif not settings.encrypt_documents and has_key:
            await service.disable_encryption()

    def _apply_policy(self) -> None:
        """Keeps the standing folder-access offer in line with the setting. Runs at the start of every pass."""
        service = self.service
        if service is None:
            return
        settings = self._settings_loader()
        session = service.pairing.active_session()
        if settings.trust_folder_access:
            soon = datetime.now(timezone.utc) + timedelta(hours=1)  # republish well before the 24 hour offer expires
            if session is None or session.trust_level != "folder_access" or session.expires_at < soon:
                service.pairing.start("folder_access")
        elif session is not None and session.trust_level == "folder_access":
            service.pairing.stop()


def _default_credential_store() -> object:
    from config.credential_store import get_credential_store

    return get_credential_store()
