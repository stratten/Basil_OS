"""Google Drive transport (Companion 18). Documents live in a folder named `basil-substrate` that the app creates, or in the app's hidden `appDataFolder`, and the grant is only ever `drive.file` plus `drive.appdata`.

Drive addresses files by id, not by path, and it allows several files with one name in one folder. So this transport resolves each path one folder at a time, picks the oldest of several same-named folders, and refuses to choose between same-named files (`get` raises, `list` leaves the name out).

Drive v3 has no create-if-absent and no compare-and-swap, so `conditional_put` stays False: `put` with an expected etag compares it first, but two simultaneous writers can both succeed (a live run on 2026-12-26 showed 4 of 4 create writers and 4 of 4 replace writers winning). The protocol's seen-ledger and single-writer layout are what keep documents safe on such a transport.

The etag is the file's `headRevisionId`. Drive's v3 `version` is not usable: it rises about a second after a write with no change to the content, so the value a write returned never matched what a later read saw. Drive v3 sends no ETag header; the v2 API does and enforces `If-Match` atomically on updates (a live probe let 1 of 6 simultaneous stale writers through), which is a future route to atomic replaces. Creation stays non-atomic either way.
"""

from __future__ import annotations

import asyncio
import json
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
from .google_oauth import GoogleAuth

API_URL = "https://www.googleapis.com/drive/v3/"
UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files"
ROOT_DIRECTORY_NAME = "basil-substrate"
FOLDER_MIME = "application/vnd.google-apps.folder"
APP_DATA_FOLDER = "appDataFolder"
MAX_MULTIPART_BYTES = 5 * 1024 * 1024
MIN_POLL_INTERVAL_S = 5.0
CHANGE_WINDOW_S = 30.0
FILE_FIELDS = "id,name,mimeType,headRevisionId,md5Checksum,size,createdTime,parents"

# Set to True only in the change that records a passing atomic conformance run against a real Google account (Companion 13).
CONDITIONAL_PUT_EARNED = False


class _NotFound(PermanentTransportError):
    """Drive answered 404. Callers that expect a missing file catch it; anything that leaks is still a TransportError."""

    def __init__(self) -> None:
        super().__init__("Google Drive could not find the file or folder")


def _quote(value: str) -> str:
    return value.replace("\\", "\\\\").replace("'", "\\'")


class GoogleDriveTransport:
    capabilities = TransportCapabilities(
        conditional_put=CONDITIONAL_PUT_EARNED,
        long_poll=False,
        min_poll_interval_ms=int(MIN_POLL_INTERVAL_S * 1000),
        transactional_batch=False,
        ordered_change_feed=False,
        max_object_bytes=MAX_MULTIPART_BYTES,
    )

    def __init__(self, auth: GoogleAuth, client: httpx.AsyncClient, *, space: str = "drive", sleep=asyncio.sleep, clock=time.monotonic) -> None:
        if space not in ("drive", APP_DATA_FOLDER):
            raise ValueError("space must be 'drive' or 'appDataFolder'")
        self._auth = auth
        self._client = client
        self._space = space
        self._sleep = sleep
        self._clock = clock
        self._active = False
        self._folder_ids: Dict[Tuple[str, ...], str] = {}
        self._snapshot: Dict[str, str] = {}

    def set_activity(self, active: bool) -> None:
        self._active = bool(active)

    # HTTP plumbing

    async def _send(self, method: str, url: str, *, params: Optional[dict] = None, headers: Optional[dict] = None, json_body: Optional[dict] = None, content: Optional[bytes] = None) -> httpx.Response:
        token = await self._auth.access_token()
        for attempt in range(2):
            request_headers = dict(headers or {})
            request_headers["Authorization"] = f"Bearer {token}"
            try:
                response = await self._client.request(method, url, params=params, headers=request_headers, json=json_body, content=content)
            except httpx.HTTPError as exc:
                raise TransientTransportError("offline") from exc
            if response.status_code == 401 and attempt == 0:
                token = await self._auth.access_token(stale=token)
                continue
            return self._interpret(response)
        raise AuthRequired("Google rejected the refreshed token")

    @staticmethod
    def _reasons(response: httpx.Response) -> List[str]:
        try:
            body = response.json()
        except ValueError:
            return []
        errors = body.get("error", {}).get("errors", []) if isinstance(body, dict) and isinstance(body.get("error"), dict) else []
        return [str(item.get("reason", "")) for item in errors if isinstance(item, dict)]

    def _interpret(self, response: httpx.Response) -> httpx.Response:
        status = response.status_code
        if 200 <= status < 300:
            return response
        reasons = self._reasons(response)
        if status == 404:
            raise _NotFound()
        if status == 412:
            raise PreconditionFailed("the file changed")
        if status == 401:
            raise AuthRequired("Google Drive access needs to be authorized again")
        if status == 429 or (status == 403 and any(r in ("rateLimitExceeded", "userRateLimitExceeded", "sharingRateLimitExceeded") for r in reasons)):
            retry_after = response.headers.get("Retry-After")
            delay_ms = int(float(retry_after) * 1000) if retry_after and retry_after.replace(".", "", 1).isdigit() else 2000
            raise TransientTransportError("rate limited", retry_after_ms=delay_ms)
        if status >= 500:
            raise TransientTransportError(f"Google server error (HTTP {status})")
        if status == 403 and "storageQuotaExceeded" in reasons:
            raise PermanentTransportError("the Google Drive is full")
        if status == 403 and any(r in ("insufficientPermissions", "appNotAuthorizedToFile", "forbidden") for r in reasons):
            raise AuthRequired("Google does not allow Basil to use this file")
        raise PermanentTransportError(f"Google Drive rejected the request (HTTP {status})")

    @staticmethod
    def _check_path(path: str) -> None:
        if not is_safe_relative_path(path):
            raise PermanentTransportError("path is not a safe relative path")

    def _spaces(self) -> str:
        return APP_DATA_FOLDER if self._space == APP_DATA_FOLDER else "drive"

    # folders and lookups

    async def _children(self, parent_id: str, name: Optional[str] = None) -> List[dict]:
        query = f"'{_quote(parent_id)}' in parents and trashed=false"
        if name is not None:
            query += f" and name='{_quote(name)}'"
        found: List[dict] = []
        page_token = None
        while True:
            params: Dict[str, Any] = {"q": query, "spaces": self._spaces(), "fields": f"nextPageToken,files({FILE_FIELDS})", "pageSize": 1000}
            if page_token:
                params["pageToken"] = page_token
            try:
                body = (await self._send("GET", API_URL + "files", params=params)).json()
            except _NotFound:
                self._folder_ids.clear()
                raise TransientTransportError("a Google Drive folder moved; try again") from None
            found.extend(body.get("files", []))
            page_token = body.get("nextPageToken")
            if not page_token:
                return found

    @staticmethod
    def _oldest(folders: List[dict]) -> dict:
        return min(folders, key=lambda item: (str(item.get("createdTime", "")), str(item.get("id", ""))))

    async def _create_folder(self, parent_id: str, name: str) -> str:
        response = await self._send("POST", API_URL + "files", params={"fields": "id"}, json_body={"name": name, "mimeType": FOLDER_MIME, "parents": [parent_id]})
        return str(response.json()["id"])

    async def _root_id(self, create: bool) -> Optional[str]:
        if self._space == APP_DATA_FOLDER:
            return APP_DATA_FOLDER
        return await self._folder_id((), create)

    async def _folder_id(self, segments: Tuple[str, ...], create: bool) -> Optional[str]:
        """The id of the folder at ``segments`` below the substrate root (``()`` is the root itself), creating missing folders only when asked."""
        if self._space == APP_DATA_FOLDER and not segments:
            return APP_DATA_FOLDER
        cached = self._folder_ids.get(segments)
        if cached is not None:
            return cached
        if not segments:
            parent, name = "root", ROOT_DIRECTORY_NAME
        else:
            parent = await self._folder_id(segments[:-1], create)
            if parent is None:
                return None
            name = segments[-1]
        folders = [item for item in await self._children(parent, name) if item.get("mimeType") == FOLDER_MIME]
        if folders:
            folder_id = str(self._oldest(folders)["id"])
        elif create:
            folder_id = await self._create_folder(parent, name)
        else:
            return None
        self._folder_ids[segments] = folder_id
        return folder_id

    @staticmethod
    def _split(path: str) -> Tuple[Tuple[str, ...], str]:
        *folders, name = path.split("/")
        return tuple(folders), name

    async def _lookup(self, path: str, *, create_parent: bool) -> Tuple[Optional[str], List[dict]]:
        """(parent folder id, the non-folder files that carry this name)."""
        folders, name = self._split(path)
        parent = await self._folder_id(folders, create_parent)
        if parent is None:
            return None, []
        files = [item for item in await self._children(parent, name) if item.get("mimeType") != FOLDER_MIME]
        return parent, files

    @staticmethod
    def _etag(item: dict) -> str:
        etag = item.get("headRevisionId") or item.get("md5Checksum")
        if not etag:
            raise PermanentTransportError("Google Drive did not report a revision for the file")
        return str(etag)

    @staticmethod
    def _single(files: List[dict]) -> Optional[dict]:
        if len(files) > 1:
            raise PermanentTransportError("two files in Google Drive share this name")
        return files[0] if files else None

    # reads

    async def get(self, path: str) -> Optional[Fetched]:
        self._check_path(path)
        for _attempt in range(3):
            _parent, files = await self._lookup(path, create_parent=False)
            meta = self._single(files)
            if meta is None:
                return None
            try:
                data = (await self._send("GET", API_URL + f"files/{meta['id']}", params={"alt": "media"})).content
                after = (await self._send("GET", API_URL + f"files/{meta['id']}", params={"fields": "headRevisionId,md5Checksum"})).json()
            except _NotFound:
                continue
            if self._etag(after) == self._etag(meta):
                return Fetched(data, self._etag(meta))
        raise TransientTransportError("the file kept changing while it was read")

    async def list(self, prefix: str) -> List[Entry]:
        if prefix:
            self._check_path(prefix)
        folder = await self._folder_id(tuple(prefix.split("/")) if prefix else (), False)
        if folder is None:
            return []
        by_name: Dict[str, List[dict]] = {}
        for item in await self._children(folder):
            if item.get("mimeType") != FOLDER_MIME:
                by_name.setdefault(str(item["name"]), []).append(item)
        entries = []
        for name, items in by_name.items():
            relative = f"{prefix}/{name}" if prefix else name
            if len(items) == 1 and match_path(relative) is not None:
                entries.append(Entry(relative, int(items[0].get("size", 0) or 0), self._etag(items[0])))
        return sorted(entries, key=lambda entry: entry.path)

    async def status(self) -> TransportStatus:
        try:
            await self._send("GET", API_URL + "about", params={"fields": "user(emailAddress)"})
        except AuthRequired as exc:
            return TransportStatus(TransportState.NEEDS_REAUTH, str(exc))
        except TransientTransportError as exc:
            return TransportStatus(TransportState.OFFLINE if str(exc) == "offline" else TransportState.ERROR, str(exc))
        except Exception as exc:  # status must report, never raise
            return TransportStatus(TransportState.ERROR, f"{type(exc).__name__}")
        return TransportStatus(TransportState.OK, "")

    # writes

    async def _create_file(self, parent_id: str, name: str, data: bytes) -> str:
        boundary = "basil-substrate-boundary-7f3a9c"
        metadata = json.dumps({"name": name, "parents": [parent_id], "mimeType": "application/octet-stream"}, ensure_ascii=True).encode()
        body = b"--" + boundary.encode() + b"\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + metadata + b"\r\n--" + boundary.encode() + b"\r\nContent-Type: application/octet-stream\r\n\r\n" + bytes(data) + b"\r\n--" + boundary.encode() + b"--"
        response = await self._send("POST", UPLOAD_URL, params={"uploadType": "multipart", "fields": "id,headRevisionId,md5Checksum"}, headers={"Content-Type": f"multipart/related; boundary={boundary}"}, content=body)
        return self._etag(response.json())

    async def put(self, path: str, data: bytes, *, expect_etag: Optional[str]) -> str:
        self._check_path(path)
        if len(data) > MAX_MULTIPART_BYTES:
            raise PermanentTransportError("the document is too large for a single Google Drive upload")
        parent, files = await self._lookup(path, create_parent=True)
        meta = self._single(files)
        if expect_etag is None:
            if meta is not None:
                raise PreconditionFailed("the file already exists")
            return await self._create_file(str(parent), self._split(path)[1], data)
        if meta is None or self._etag(meta) != expect_etag:
            raise PreconditionFailed("the file changed")
        try:
            response = await self._send("PATCH", UPLOAD_URL + f"/{meta['id']}", params={"uploadType": "media", "fields": "headRevisionId,md5Checksum"}, headers={"Content-Type": "application/octet-stream"}, content=bytes(data))
        except _NotFound:
            raise PreconditionFailed("the file no longer exists") from None
        return self._etag(response.json())

    async def delete(self, path: str, *, expect_etag: Optional[str]) -> None:
        self._check_path(path)
        _parent, files = await self._lookup(path, create_parent=False)
        meta = self._single(files)
        if meta is None:
            if expect_etag is None:
                return
            raise PreconditionFailed("the file does not exist")
        if expect_etag is not None and self._etag(meta) != expect_etag:
            raise PreconditionFailed("the file changed")
        try:
            await self._send("DELETE", API_URL + f"files/{meta['id']}")
        except _NotFound:
            if expect_etag is not None:
                raise PreconditionFailed("the file no longer exists") from None

    # change feed: Drive offers no long poll, so the change list is only a cheap signal and the paths come from diffing a fresh tree

    async def _tree(self) -> Dict[str, str]:
        """Every file under the substrate root as {relative path: etag}, from one paginated query for the whole space."""
        root = await self._root_id(False)
        if root is None:
            return {}
        if root == APP_DATA_FOLDER:
            root = str((await self._send("GET", API_URL + f"files/{APP_DATA_FOLDER}", params={"fields": "id"})).json()["id"])  # children name the folder by its real id, not by the alias
        everything: List[dict] = []
        page_token = None
        while True:
            params: Dict[str, Any] = {"q": "trashed=false", "spaces": self._spaces(), "fields": f"nextPageToken,files({FILE_FIELDS})", "pageSize": 1000}
            if page_token:
                params["pageToken"] = page_token
            body = (await self._send("GET", API_URL + "files", params=params)).json()
            everything.extend(body.get("files", []))
            page_token = body.get("nextPageToken")
            if not page_token:
                break
        by_id = {str(item["id"]): item for item in everything}
        names: Dict[str, List[str]] = {}
        result: Dict[str, str] = {}
        for item in everything:
            if item.get("mimeType") == FOLDER_MIME:
                continue
            segments, current, hops = [str(item["name"])], item, 0
            while hops < 64:
                parents = current.get("parents") or []
                if root in parents:
                    path = "/".join(reversed(segments))
                    names.setdefault(path, []).append(self._etag(item))
                    break
                parent = by_id.get(str(parents[0])) if parents else None
                if parent is None:
                    break
                segments.append(str(parent["name"]))
                current, hops = parent, hops + 1
        for path, etags in names.items():
            if len(etags) == 1 and match_path(path) is not None:
                result[path] = etags[0]
        return result

    async def _start_token(self) -> str:
        body = (await self._send("GET", API_URL + "changes/startPageToken", params={"spaces": self._spaces()})).json()
        return str(body["startPageToken"])

    async def _signal(self, cursor: str) -> Tuple[bool, str]:
        """(whether anything changed since ``cursor``, the cursor to continue from)."""
        changed, token = False, cursor
        while True:
            params = {"pageToken": token, "spaces": self._spaces(), "fields": "nextPageToken,newStartPageToken,changes(fileId)", "pageSize": 100}
            try:
                body = (await self._send("GET", API_URL + "changes", params=params)).json()
            except PermanentTransportError:
                return True, await self._start_token()  # an expired cursor: treat everything as changed and start over
            changed = changed or bool(body.get("changes"))
            if body.get("nextPageToken"):
                token = str(body["nextPageToken"])
                continue
            return changed, str(body.get("newStartPageToken", token))

    @staticmethod
    def _in_prefixes(path: str, prefixes: Sequence[str]) -> bool:
        return not prefixes or any(not prefix or path == prefix or path.startswith(prefix.rstrip("/") + "/") for prefix in prefixes)

    async def wait_for_changes(self, prefixes: Sequence[str], cursor: Optional[str]) -> ChangeBatch:
        if cursor is None:
            token = await self._start_token()
            self._snapshot = await self._tree()
            return ChangeBatch((), token)
        deadline = self._clock() + CHANGE_WINDOW_S
        while True:
            await self._sleep(MIN_POLL_INTERVAL_S)
            changed, token = await self._signal(cursor)
            if changed:
                fresh = await self._tree()
                moved = {path for path in set(fresh) | set(self._snapshot) if fresh.get(path) != self._snapshot.get(path)}
                self._snapshot = fresh
                paths = tuple(sorted(path for path in moved if self._in_prefixes(path, prefixes)))
                return ChangeBatch(paths, token)
            cursor = token
            if self._clock() >= deadline:
                return ChangeBatch((), cursor)


def conformance_hooks(settings: object):
    """Hooks for the live conformance run: a conflicted copy and, because Drive allows it, two files that share one name."""
    transport = from_settings(settings)

    async def conflicted(path: str) -> None:
        directory, _, name = path.rpartition("/")
        stem, _, extension = name.rpartition(".")
        await transport.put(f"{directory}/{stem} (conflicted copy).{extension}", b"another machine", expect_etag=None)

    async def duplicate(path: str) -> None:
        parent, _files = await transport._lookup(path, create_parent=False)
        await transport._create_file(str(parent), transport._split(path)[1], b"second file with the same name")

    return conflicted, duplicate


def from_settings(settings: object) -> GoogleDriveTransport:
    """Builds the transport from the preference settings: `{"client_id": "...", "client_secret": "...", "space": "drive", "credential_key": "substrate.google_drive.tokens"}`."""
    if not isinstance(settings, dict) or not isinstance(settings.get("client_id"), str) or not settings["client_id"] or not isinstance(settings.get("client_secret"), str) or not settings["client_secret"]:
        raise ValueError("the Google Drive settings need a client_id and a client_secret")
    from config.credential_store import get_credential_store
    from .dropbox_oauth import CredentialTokenStore

    client = httpx.AsyncClient(timeout=httpx.Timeout(30.0))
    store = CredentialTokenStore(get_credential_store(), settings.get("credential_key") or "substrate.google_drive.tokens")
    auth = GoogleAuth(settings["client_id"], settings["client_secret"], store, client)
    return GoogleDriveTransport(auth, client, space=settings.get("space") or "drive")


def register(registry) -> None:
    registry.register("google_drive", from_settings)
