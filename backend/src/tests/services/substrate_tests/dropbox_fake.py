"""A recorded-behavior fake of the Dropbox HTTP API, served through httpx.MockTransport. It models what the transport depends on: revisions, strict conflicts, folders, cursors, long polling and OAuth tokens."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Callable, Dict, List, Optional

import httpx

REVISION = re.compile(r"[0-9a-f]{9,}")


@dataclass
class _File:
    display: str
    data: bytes
    rev: str


@dataclass
class FakeDropbox:
    page_size: int = 2000
    delete_mismatch_style: str = "conflict"  # what Dropbox answers for a parent_rev mismatch is not documented: "conflict" or "not_found"
    longpoll_wait_s: float = 0.2
    files: Dict[str, _File] = field(default_factory=dict)  # keyed by lower-cased full path
    folders: set = field(default_factory=set)
    changes: List[tuple] = field(default_factory=list)  # (sequence, tag, display path)
    valid_access_tokens: set = field(default_factory=set)
    refresh_token: str = "refresh-1"
    refresh_revoked: bool = False
    expires_in: int = 14400
    token_counter: int = 0
    revision_counter: int = 0
    requests: List[httpx.Request] = field(default_factory=list)
    queued_failures: List[httpx.Response] = field(default_factory=list)
    invalid_cursors: set = field(default_factory=set)
    longpoll_backoff: Optional[int] = None
    expected_challenge: Optional[str] = None
    refresh_calls: int = 0

    # helpers

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self._handle)

    def issue_token(self) -> str:
        self.token_counter += 1
        token = f"access-{self.token_counter}"
        self.valid_access_tokens.add(token)
        return token

    def fail_next(self, response: httpx.Response, count: int = 1) -> None:
        self.queued_failures.extend([response] * count)

    def _next_revision(self) -> str:
        self.revision_counter += 1
        return f"{self.revision_counter:012x}"

    def _sequence(self) -> int:
        return self.changes[-1][0] if self.changes else 0

    def _record(self, tag: str, display: str) -> None:
        self.changes.append((self._sequence() + 1, tag, display))

    @staticmethod
    def _conflict(*tags: str) -> httpx.Response:
        error: dict = {}
        node = error
        for tag in tags:
            node[".tag"] = tag
            child: dict = {}
            node[tag] = child
            node = child
        return httpx.Response(409, json={"error_summary": "/".join(tags) + "/..", "error": error})

    @staticmethod
    def _metadata(file: _File) -> dict:
        return {".tag": "file", "name": file.display.rsplit("/", 1)[-1], "path_display": file.display, "path_lower": file.display.lower(), "rev": file.rev, "size": len(file.data)}

    def _ensure_folders(self, display: str) -> None:
        parts = display.lower().split("/")[1:-1]
        for index in range(1, len(parts) + 1):
            self.folders.add("/" + "/".join(parts[:index]))

    # request routing

    async def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        url = request.url
        if url.host == "api.dropboxapi.com" and url.path == "/oauth2/token":
            return self._token(request)
        if url.host == "api.dropboxapi.com" and url.path == "/2/auth/token/revoke":
            return httpx.Response(200, json={})
        if self.queued_failures:
            return self.queued_failures.pop(0)
        route = url.path.removeprefix("/2/")
        if url.host == "notify.dropboxapi.com":
            return await self._longpoll(json.loads(request.content))
        token = request.headers.get("Authorization", "").removeprefix("Bearer ")
        if token not in self.valid_access_tokens:
            return httpx.Response(401, json={"error_summary": "expired_access_token/", "error": {".tag": "expired_access_token"}})
        if url.host == "content.dropboxapi.com":
            arg = json.loads(request.headers["Dropbox-API-Arg"])
            return self._download(arg) if route == "files/download" else self._upload(arg, request.content)
        body = json.loads(request.content) if request.content else {}
        handler = {
            "files/list_folder": self._list_folder,
            "files/list_folder/continue": self._list_continue,
            "files/list_folder/get_latest_cursor": self._latest_cursor,
            "files/delete_v2": self._delete,
            "files/create_folder_v2": self._create_folder,
        }.get(route)
        if handler is None:
            return httpx.Response(400, text=f"unknown route {route}")
        return handler(body)

    # OAuth

    def _token(self, request: httpx.Request) -> httpx.Response:
        form = dict(item.split("=", 1) for item in request.content.decode().split("&"))
        from urllib.parse import unquote_plus

        form = {key: unquote_plus(value) for key, value in form.items()}
        if form.get("grant_type") == "authorization_code":
            if form.get("code") != "good-code":
                return httpx.Response(400, json={"error": "invalid_grant"})
            if self.expected_challenge is not None:
                digest = base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"].encode()).digest()).rstrip(b"=").decode()
                if digest != self.expected_challenge:
                    return httpx.Response(400, json={"error": "invalid_grant"})
            return httpx.Response(200, json={"access_token": self.issue_token(), "refresh_token": self.refresh_token, "expires_in": self.expires_in, "token_type": "bearer"})
        self.refresh_calls += 1
        if self.refresh_revoked or form.get("refresh_token") != self.refresh_token:
            return httpx.Response(400, json={"error": "invalid_grant", "error_description": "refresh token is invalid or revoked"})
        return httpx.Response(200, json={"access_token": self.issue_token(), "expires_in": self.expires_in, "token_type": "bearer"})

    # files

    def _download(self, arg: dict) -> httpx.Response:
        file = self.files.get(arg["path"].lower())
        if file is None:
            return self._conflict("path", "not_found")
        return httpx.Response(200, content=file.data, headers={"Dropbox-API-Result": json.dumps(self._metadata(file))})

    def _upload(self, arg: dict, data: bytes) -> httpx.Response:
        key = arg["path"].lower()
        existing = self.files.get(key)
        mode = arg["mode"]
        if mode == "add":
            if existing is not None:
                return self._conflict("path", "reason", "conflict", "file")
        else:
            if not REVISION.fullmatch(mode["update"]):
                return httpx.Response(400, text="Error in call to API function: request body: mode: update: expected string to match pattern")
            if existing is None or existing.rev != mode["update"]:
                return self._conflict("path", "reason", "conflict", "file")
        file = _File(arg["path"], bytes(data), self._next_revision())
        self.files[key] = file
        self._ensure_folders(file.display)
        self._record("file", file.display)
        return httpx.Response(200, json=self._metadata(file))

    def _delete(self, body: dict) -> httpx.Response:
        key = body["path"].lower()
        existing = self.files.get(key)
        parent_rev = body.get("parent_rev")
        if parent_rev is not None and not REVISION.fullmatch(parent_rev):
            return httpx.Response(400, text="parent_rev: expected string to match pattern")
        if existing is None:
            return self._conflict("path_lookup", "not_found")
        if parent_rev is not None and existing.rev != parent_rev:
            return self._conflict("path_lookup", "not_found") if self.delete_mismatch_style == "not_found" else self._conflict("path_write", "conflict", "file")
        del self.files[key]
        self._record("deleted", existing.display)
        return httpx.Response(200, json={"metadata": {".tag": "file", "name": existing.display.rsplit("/", 1)[-1]}})

    def _create_folder(self, body: dict) -> httpx.Response:
        key = body["path"].lower()
        if key in self.folders:
            return self._conflict("path", "conflict", "folder")
        self.folders.add(key)
        return httpx.Response(200, json={"metadata": {".tag": "folder", "name": key.rsplit("/", 1)[-1]}})

    # listing and cursors

    def _entries_under(self, folder: str, recursive: bool) -> List[dict]:
        prefix = (folder.lower().rstrip("/")) + "/"
        found = []
        for key, file in sorted(self.files.items()):
            if not key.startswith(prefix):
                continue
            remainder = key[len(prefix):]
            if recursive or "/" not in remainder:
                found.append(self._metadata(file))
            elif not recursive:
                child = remainder.split("/", 1)[0]
                folder_entry = {".tag": "folder", "name": child, "path_lower": prefix + child}
                if folder_entry not in found:
                    found.append(folder_entry)
        return found

    def _page(self, entries: List[dict], start: int, cursor_state: dict) -> httpx.Response:
        chunk = entries[start:start + self.page_size]
        more = start + self.page_size < len(entries)
        cursor = json.dumps({**cursor_state, "start": start + self.page_size}) if more else f"c{self._sequence()}"
        return httpx.Response(200, json={"entries": chunk, "cursor": cursor, "has_more": more})

    def _list_folder(self, body: dict) -> httpx.Response:
        folder = body["path"]
        if folder not in ("", "/") and folder.lower() not in self.folders and not any(key.startswith(folder.lower() + "/") for key in self.files):
            return self._conflict("path", "not_found")
        entries = self._entries_under(folder or "/", bool(body.get("recursive")))
        if folder == "":
            entries = [{".tag": "folder", "name": "basil-substrate"}] if self.files or self.folders else []
        if "limit" in body and body["limit"] == 1 and folder == "":
            return httpx.Response(200, json={"entries": entries[:1], "cursor": f"c{self._sequence()}", "has_more": False})
        return self._page(entries, 0, {"folder": folder, "recursive": bool(body.get("recursive"))})

    def _list_continue(self, body: dict) -> httpx.Response:
        cursor = body["cursor"]
        if cursor in self.invalid_cursors:
            return self._conflict("reset")
        if cursor.startswith("{"):
            state = json.loads(cursor)
            entries = self._entries_under(state["folder"] or "/", state["recursive"])
            return self._page(entries, state["start"], state)
        sequence = int(cursor[1:])
        pending = [(number, tag, display) for number, tag, display in self.changes if number > sequence]
        entries = [{".tag": tag, "name": display.rsplit("/", 1)[-1], "path_display": display, "path_lower": display.lower()} for _n, tag, display in pending]
        return httpx.Response(200, json={"entries": entries, "cursor": f"c{self._sequence()}", "has_more": False})

    def _latest_cursor(self, body: dict) -> httpx.Response:
        return httpx.Response(200, json={"cursor": f"c{self._sequence()}"})

    async def _longpoll(self, body: dict) -> httpx.Response:
        cursor = body["cursor"]
        if cursor in self.invalid_cursors:
            return self._conflict("reset")
        sequence = int(cursor[1:])
        waited = 0.0
        while self._sequence() <= sequence and waited < self.longpoll_wait_s:
            await asyncio.sleep(0.01)
            waited += 0.01
        result: dict = {"changes": self._sequence() > sequence}
        if self.longpoll_backoff:
            result["backoff"] = self.longpoll_backoff
        return httpx.Response(200, json=result)


def make_client(fake: FakeDropbox) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=fake.transport())
