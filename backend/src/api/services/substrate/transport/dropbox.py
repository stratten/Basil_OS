"""Dropbox transport (Companion 14). Documents live under the app folder in `basil-substrate/`, the same root name the local folder transport uses.

Concurrency control uses Dropbox's own revision: `WriteMode.add` creates only if absent, `WriteMode.update(rev)` replaces only if the current revision matches, and `strict_conflict` makes both return a conflict instead of quietly succeeding. Whether Dropbox honors that atomically under concurrent writers was established by running the conformance suite's atomic group against a real account (20 rounds, 6 simultaneous writers, all passed; see `CONDITIONAL_PUT_EARNED`), so `conditional_put` is True.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from typing import Any, Dict, List, Optional, Sequence, Tuple

import httpx

from ..layout import is_safe_relative_path, match_path
from .base import (
    AuthRequired,
    ChangeBatch,
    Entry,
    Fetched,
    PermanentTransportError,
    PreconditionFailed,
    TransientTransportError,
    TransportCapabilities,
    TransportState,
    TransportStatus,
)
from .dropbox_oauth import CredentialTokenStore, DropboxAuth

API_URL = "https://api.dropboxapi.com/2/"
CONTENT_URL = "https://content.dropboxapi.com/2/"
NOTIFY_URL = "https://notify.dropboxapi.com/2/"
ROOT_DIRECTORY_NAME = "basil-substrate"
ROOT_PATH = f"/{ROOT_DIRECTORY_NAME}"
MAX_SINGLE_UPLOAD_BYTES = 150 * 1024 * 1024
LIST_PAGE_LIMIT = 2000
ACTIVE_LONGPOLL_S = 30
IDLE_LONGPOLL_S = 120
LONGPOLL_JITTER_ALLOWANCE_S = 100
MAX_BACKOFF_S = 300
REVISION_FORMAT = re.compile(r"[0-9a-f]{9,}")

# Set to True only in the change that records a passing atomic conformance run against a real Dropbox account (Companion 13).
# Recorded run: 2026-12-26, a real Dropbox app-folder account, `run_suite(..., atomic=True, rounds=20, race_width=6)`: every basic test and the whole atomic group (create race, replace race, delete versus replace race) passed, 204.9 s, earns_conditional_put=True.
CONDITIONAL_PUT_EARNED = True


def _collect_tags(node: Any, found: Optional[List[str]] = None) -> List[str]:
    """Every `.tag` in an error object, outermost first. Dropbox nests errors differently per endpoint, so callers test membership."""
    found = [] if found is None else found
    if isinstance(node, dict):
        tag = node.get(".tag")
        if isinstance(tag, str):
            found.append(tag)
        for value in node.values():
            _collect_tags(value, found)
    elif isinstance(node, list):
        for value in node:
            _collect_tags(value, found)
    return found


def _is_revision(etag: Optional[str]) -> bool:
    """A revision Dropbox never issued cannot match any file, and Dropbox answers a malformed one with HTTP 400 instead of a conflict."""
    return isinstance(etag, str) and REVISION_FORMAT.fullmatch(etag) is not None


class _ApiConflict(Exception):
    """An HTTP 409 from Dropbox, carrying the error tags for the caller to interpret."""

    def __init__(self, tags: List[str]) -> None:
        super().__init__(",".join(tags))
        self.tags = tags


class DropboxTransport:
    capabilities = TransportCapabilities(
        conditional_put=CONDITIONAL_PUT_EARNED,
        long_poll=True,
        min_poll_interval_ms=0,
        transactional_batch=False,
        ordered_change_feed=False,
        max_object_bytes=MAX_SINGLE_UPLOAD_BYTES,
    )

    def __init__(self, auth: DropboxAuth, client: httpx.AsyncClient, *, clock=time.monotonic) -> None:
        self._auth = auth
        self._client = client
        self._clock = clock
        self._active = False
        self._backoff_until = 0.0

    def set_activity(self, active: bool) -> None:
        self._active = bool(active)

    # HTTP plumbing

    async def _send(self, url: str, *, headers: Dict[str, str], content: Optional[bytes] = None, json_body: Optional[dict] = None, authenticated: bool = True, timeout: Optional[float] = None) -> httpx.Response:
        token = await self._auth.access_token() if authenticated else None
        for attempt in range(2):
            request_headers = dict(headers)
            if token is not None:
                request_headers["Authorization"] = f"Bearer {token}"
            try:
                response = await self._client.post(url, headers=request_headers, content=content, json=json_body, timeout=timeout if timeout is not None else httpx.USE_CLIENT_DEFAULT)
            except httpx.HTTPError as exc:
                raise TransientTransportError("offline") from exc
            if response.status_code == 401 and authenticated and attempt == 0:
                tags = self._tags_of(response)
                if "expired_access_token" in tags:
                    token = await self._auth.access_token(stale=token)
                    continue
            return self._interpret(response)
        raise AuthRequired("Dropbox rejected the refreshed token")

    @staticmethod
    def _tags_of(response: httpx.Response) -> List[str]:
        try:
            body = response.json()
        except ValueError:
            return []
        return _collect_tags(body.get("error")) if isinstance(body, dict) else []

    def _interpret(self, response: httpx.Response) -> httpx.Response:
        status = response.status_code
        if status == 200:
            return response
        tags = self._tags_of(response)
        if status == 409:
            raise _ApiConflict(tags)
        if status == 429:
            retry_after = response.headers.get("Retry-After")
            delay_ms = int(float(retry_after) * 1000) if retry_after and retry_after.replace(".", "", 1).isdigit() else None
            raise TransientTransportError("rate limited", retry_after_ms=delay_ms)
        if status >= 500:
            raise TransientTransportError(f"Dropbox server error (HTTP {status})")
        if status == 401 or "missing_scope" in tags:
            raise AuthRequired("Dropbox access needs to be authorized again")
        raise PermanentTransportError(f"Dropbox rejected the request (HTTP {status})")

    async def _rpc(self, endpoint: str, body: dict, *, timeout: Optional[float] = None) -> dict:
        response = await self._send(API_URL + endpoint, headers={"Content-Type": "application/json"}, json_body=body, timeout=timeout)
        return response.json() if response.content else {}

    @staticmethod
    def _full_path(path: str) -> str:
        return f"{ROOT_PATH}/{path}"

    @staticmethod
    def _check_path(path: str) -> None:
        if not is_safe_relative_path(path):
            raise PermanentTransportError("path is not a safe relative path")

    @staticmethod
    def _raise_write_conflict(tags: List[str]) -> None:
        if "conflict" in tags:
            raise PreconditionFailed("the file already exists or changed")
        if "too_many_write_operations" in tags:
            raise TransientTransportError("too many write operations", retry_after_ms=1000)
        if "insufficient_space" in tags:
            raise PermanentTransportError("the Dropbox is full")
        if "no_write_permission" in tags or "access_restricted" in tags:
            raise AuthRequired("Dropbox does not allow Basil to write here")
        raise PermanentTransportError(f"Dropbox could not write the file ({', '.join(tags) or 'unknown'})")

    # operations

    async def get(self, path: str) -> Optional[Fetched]:
        self._check_path(path)
        try:
            response = await self._send(
                CONTENT_URL + "files/download",
                headers={"Dropbox-API-Arg": json.dumps({"path": self._full_path(path)}, ensure_ascii=True, separators=(",", ":"))},
            )
        except _ApiConflict as conflict:
            if "not_found" in conflict.tags:
                return None
            raise PermanentTransportError(f"Dropbox could not read the file ({', '.join(conflict.tags) or 'unknown'})") from None
        try:
            revision = json.loads(response.headers["Dropbox-API-Result"])["rev"]
        except (KeyError, ValueError, TypeError):
            raise PermanentTransportError("Dropbox returned a file without a revision") from None
        return Fetched(response.content, str(revision))

    async def put(self, path: str, data: bytes, *, expect_etag: Optional[str]) -> str:
        self._check_path(path)
        if len(data) > MAX_SINGLE_UPLOAD_BYTES:
            raise PermanentTransportError("the document is too large for a single Dropbox upload")
        if expect_etag is not None and not _is_revision(expect_etag):
            raise PreconditionFailed("the revision is not one Dropbox issued")
        mode: Any = "add" if expect_etag is None else {".tag": "update", "update": expect_etag}
        arg = {"path": self._full_path(path), "mode": mode, "autorename": False, "mute": True, "strict_conflict": True}
        try:
            response = await self._send(
                CONTENT_URL + "files/upload",
                headers={"Dropbox-API-Arg": json.dumps(arg, ensure_ascii=True, separators=(",", ":")), "Content-Type": "application/octet-stream"},
                content=bytes(data),
            )
        except _ApiConflict as conflict:
            self._raise_write_conflict(conflict.tags)
            raise
        return str(response.json()["rev"])

    async def delete(self, path: str, *, expect_etag: Optional[str]) -> None:
        self._check_path(path)
        if expect_etag is not None and not _is_revision(expect_etag):
            raise PreconditionFailed("the revision is not one Dropbox issued")
        body: Dict[str, Any] = {"path": self._full_path(path)}
        if expect_etag is not None:
            body["parent_rev"] = expect_etag
        try:
            await self._rpc("files/delete_v2", body)
        except _ApiConflict as conflict:
            if "not_found" in conflict.tags:
                if expect_etag is None:
                    return
                raise PreconditionFailed("the file does not exist") from None
            self._raise_write_conflict(conflict.tags)

    async def list(self, prefix: str) -> List[Entry]:
        if prefix:
            self._check_path(prefix)
        entries = await self._list_files(f"{ROOT_PATH}/{prefix}" if prefix else ROOT_PATH, recursive=False)
        found = [Entry(path, size, etag) for path, size, etag in entries if match_path(path) is not None]
        return sorted(found, key=lambda entry: entry.path)

    async def _list_files(self, dropbox_path: str, *, recursive: bool) -> List[Tuple[str, int, str]]:
        body: Dict[str, Any] = {"path": dropbox_path, "recursive": recursive, "limit": LIST_PAGE_LIMIT, "include_deleted": False}
        files: List[Tuple[str, int, str]] = []
        endpoint = "files/list_folder"
        while True:
            try:
                page = await self._rpc(endpoint, body)
            except _ApiConflict as conflict:
                if "not_found" in conflict.tags:
                    return []
                raise PermanentTransportError(f"Dropbox could not list the folder ({', '.join(conflict.tags) or 'unknown'})") from None
            for entry in page.get("entries", []):
                if entry.get(".tag") != "file":
                    continue
                relative = self._relative(entry.get("path_display") or entry.get("path_lower") or "")
                if relative is not None:
                    files.append((relative, int(entry.get("size", 0)), str(entry.get("rev", ""))))
            if not page.get("has_more"):
                self._last_cursor = page.get("cursor", "")
                return files
            endpoint, body = "files/list_folder/continue", {"cursor": page["cursor"]}

    @staticmethod
    def _relative(display_path: str) -> Optional[str]:
        lowered = display_path.lower()
        marker = ROOT_PATH.lower() + "/"
        if not lowered.startswith(marker):
            return None
        return display_path[len(marker):]

    async def status(self) -> TransportStatus:
        try:
            await self._rpc("files/list_folder", {"path": "", "limit": 1})
        except _ApiConflict:
            return TransportStatus(TransportState.OK, "")  # the app folder root always exists; a lookup conflict is not a connectivity problem
        except AuthRequired as exc:
            return TransportStatus(TransportState.NEEDS_REAUTH, str(exc))
        except TransientTransportError as exc:
            return TransportStatus(TransportState.OFFLINE if str(exc) == "offline" else TransportState.ERROR, str(exc))
        except Exception as exc:  # status must report, never raise
            return TransportStatus(TransportState.ERROR, f"{type(exc).__name__}")
        return TransportStatus(TransportState.OK, "")

    # change feed

    async def _ensure_root(self) -> None:
        try:
            await self._rpc("files/create_folder_v2", {"path": ROOT_PATH, "autorename": False})
        except _ApiConflict:
            pass  # it already exists

    async def wait_for_changes(self, prefixes: Sequence[str], cursor: Optional[str]) -> ChangeBatch:
        if cursor is None:
            await self._ensure_root()
            latest = await self._rpc("files/list_folder/get_latest_cursor", {"path": ROOT_PATH, "recursive": True})
            return ChangeBatch((), str(latest["cursor"]))
        remaining = self._backoff_until - self._clock()
        if remaining > 0:
            await asyncio.sleep(remaining)
        timeout_s = ACTIVE_LONGPOLL_S if self._active else IDLE_LONGPOLL_S
        try:
            response = await self._send(
                NOTIFY_URL + "files/list_folder/longpoll",
                headers={"Content-Type": "application/json"},
                json_body={"cursor": cursor, "timeout": timeout_s},
                authenticated=False,
                timeout=timeout_s + LONGPOLL_JITTER_ALLOWANCE_S,
            )
        except _ApiConflict as conflict:
            if "reset" in conflict.tags:
                return await self._resynchronize(prefixes)
            raise PermanentTransportError("Dropbox rejected the change cursor") from None
        result = response.json()
        backoff = result.get("backoff")
        if isinstance(backoff, (int, float)) and backoff > 0:
            self._backoff_until = self._clock() + min(float(backoff), MAX_BACKOFF_S)
        if not result.get("changes"):
            return ChangeBatch((), cursor)
        return await self._collect_changes(cursor, prefixes)

    async def _collect_changes(self, cursor: str, prefixes: Sequence[str]) -> ChangeBatch:
        paths: List[str] = []
        body = {"cursor": cursor}
        while True:
            try:
                page = await self._rpc("files/list_folder/continue", body)
            except _ApiConflict as conflict:
                if "reset" in conflict.tags:
                    return await self._resynchronize(prefixes)
                raise PermanentTransportError("Dropbox could not report the changes") from None
            for entry in page.get("entries", []):
                if entry.get(".tag") not in ("file", "deleted"):
                    continue
                relative = self._relative(entry.get("path_display") or entry.get("path_lower") or "")
                if relative is not None and self._wanted(relative, prefixes):
                    paths.append(relative)
            body = {"cursor": page["cursor"]}
            if not page.get("has_more"):
                return ChangeBatch(tuple(sorted(set(paths))), str(page["cursor"]))

    async def _resynchronize(self, prefixes: Sequence[str]) -> ChangeBatch:
        """The cursor was invalidated: report every current document under the prefixes as changed and continue from a fresh cursor."""
        await self._ensure_root()
        files = await self._list_files(ROOT_PATH, recursive=True)
        paths = sorted({path for path, _size, _etag in files if self._wanted(path, prefixes)})
        return ChangeBatch(tuple(paths), self._last_cursor)

    @staticmethod
    def _wanted(relative: str, prefixes: Sequence[str]) -> bool:
        return any(relative == prefix or relative.startswith(prefix.rstrip("/") + "/") for prefix in prefixes)

    _last_cursor = ""


def conformance_hooks(settings: object):
    """Hooks for the live conformance run. Dropbox cannot hold two files with one name, so only the conflicted-copy case exists."""
    transport = from_settings(settings)

    async def conflicted(path: str) -> None:
        directory, _, name = path.rpartition("/")
        stem, _, extension = name.rpartition(".")
        await transport.put(f"{directory}/{stem} (conflicted copy).{extension}", b"another machine", expect_etag=None)

    return conflicted, None


def from_settings(settings: object) -> DropboxTransport:
    """Builds the transport from the preference settings: `{"client_id": "...", "credential_key": "substrate.dropbox.tokens"}`."""
    if not isinstance(settings, dict) or not isinstance(settings.get("client_id"), str) or not settings["client_id"]:
        raise ValueError("the Dropbox settings need a client_id")
    from config.credential_store import get_credential_store

    client = httpx.AsyncClient(timeout=httpx.Timeout(30.0))
    store = CredentialTokenStore(get_credential_store(), settings.get("credential_key") or "substrate.dropbox.tokens")
    return DropboxTransport(DropboxAuth(settings["client_id"], store, client), client)


def register(registry) -> None:
    registry.register("dropbox", from_settings)
