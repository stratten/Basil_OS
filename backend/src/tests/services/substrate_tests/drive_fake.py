"""A small in-memory imitation of the parts of the Google Drive v3 HTTP API that the Drive transport uses (Companion 18). It is single-threaded, so it proves the mapping to the transport contract and never Drive's own atomicity."""

import json
import re
from typing import Dict, List, Optional

import httpx

FOLDER = "application/vnd.google-apps.folder"
APPDATA_REAL_ID = "appdata-real-id"  # Drive reports the hidden folder's children under its real id; "appDataFolder" is only an alias in requests


class FakeDrive:
    def __init__(self) -> None:
        self.files: Dict[str, dict] = {}
        self.requests: List[httpx.Request] = []
        self.token = "access-1"
        self.refresh_token = "refresh-1"
        self.refresh_ok = True
        self.force_status: Optional[int] = None
        self.force_reason = ""
        self._counter = 0
        self._events: List[int] = []  # a change log: each entry is the counter value at which something changed

    def _tick(self) -> int:
        self._counter += 1
        self._events.append(self._counter)
        return self._counter

    def issue_token(self) -> str:
        self.token = f"access-{self._counter + 100}"
        return self.token

    def drift_versions(self) -> None:
        """What Drive does about a second after any write: the v3 `version` rises with no change to the content or the revision."""
        for item in self.files.values():
            item["version"] = self._tick()

    def add(self, name: str, parents: List[str], *, mime: str = "application/octet-stream", data: bytes = b"", created: str = "2026-01-01T00:00:00Z") -> str:
        version = self._tick()
        file_id = f"id{version}"
        parent = parents[0]
        space = self.files[parent]["space"] if parent in self.files else ("appDataFolder" if parent == "appDataFolder" else "drive")
        parents = [APPDATA_REAL_ID if p == "appDataFolder" else p for p in parents]
        self.files[file_id] = {"id": file_id, "name": name, "mimeType": mime, "parents": parents, "version": version, "revision": f"rev{version}", "data": data, "createdTime": created, "space": space}
        return file_id

    def _public(self, item: dict) -> dict:
        return {"id": item["id"], "name": item["name"], "mimeType": item["mimeType"], "parents": item["parents"], "headRevisionId": item["revision"], "size": str(len(item["data"])), "createdTime": item["createdTime"]}

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path, params = request.url.path, dict(request.url.params)
        if request.url.host == "oauth2.googleapis.com":
            if not self.refresh_ok:
                return httpx.Response(400, json={"error": "invalid_grant"})
            return httpx.Response(200, json={"access_token": self.issue_token(), "expires_in": 3600})
        if request.headers.get("Authorization") != f"Bearer {self.token}":
            return httpx.Response(401, json={"error": {"errors": [{"reason": "authError"}]}})
        if self.force_status is not None:
            headers = {"Retry-After": "3"} if self.force_status == 429 else {}
            return httpx.Response(self.force_status, headers=headers, json={"error": {"errors": [{"reason": self.force_reason}]}})
        if path == "/drive/v3/about":
            return httpx.Response(200, json={"user": {"emailAddress": "tester@example.com"}})
        if path == "/drive/v3/changes/startPageToken":
            return httpx.Response(200, json={"startPageToken": str(self._counter)})
        if path == "/drive/v3/changes":
            since = int(params["pageToken"])
            changes = [{"fileId": "x"} for event in self._events if event > since]
            return httpx.Response(200, json={"changes": changes, "newStartPageToken": str(self._counter)})
        if path == "/drive/v3/files" and request.method == "GET":
            return self._list(params)
        if path == "/drive/v3/files" and request.method == "POST":
            body = json.loads(request.content)
            return httpx.Response(200, json={"id": self.add(body["name"], body["parents"], mime=body["mimeType"])})
        if path == "/upload/drive/v3/files" and request.method == "POST":
            return self._multipart(request)
        match = re.fullmatch(r"/(?:upload/)?drive/v3/files/([^/]+)", path)
        if match is None:
            return httpx.Response(404, json={})
        file_id = match.group(1)
        if file_id == "appDataFolder" and request.method == "GET":
            return httpx.Response(200, json={"id": APPDATA_REAL_ID})
        if file_id not in self.files:
            return httpx.Response(404, json={"error": {"errors": [{"reason": "notFound"}]}})
        item = self.files[file_id]
        if request.method == "GET" and params.get("alt") == "media":
            return httpx.Response(200, content=item["data"])
        if request.method == "GET":
            return httpx.Response(200, json={"headRevisionId": item["revision"]})
        if request.method == "PATCH":
            item["data"], item["version"] = request.content, self._tick()
            item["revision"] = f"rev{item['version']}"
            return httpx.Response(200, json={"headRevisionId": item["revision"]})
        if request.method == "DELETE":
            for child in [c for c in self.files.values() if file_id in c["parents"]]:
                del self.files[child["id"]]
            del self.files[file_id]
            self._tick()
            return httpx.Response(204)
        return httpx.Response(405, json={})

    def _list(self, params: dict) -> httpx.Response:
        query = params["q"]
        found = list(self.files.values())
        parent = re.search(r"'((?:[^'\\]|\\.)*)' in parents", query)
        if parent:
            wanted_parent = APPDATA_REAL_ID if parent.group(1) == "appDataFolder" else parent.group(1)
            found = [f for f in found if wanted_parent in f["parents"]]
        name = re.search(r" and name='((?:[^'\\]|\\.)*)'", query)
        if name:
            wanted = name.group(1).replace("\\'", "'").replace("\\\\", "\\")
            found = [f for f in found if f["name"] == wanted]
        found = [f for f in found if f["space"] == params.get("spaces", "drive")]
        return httpx.Response(200, json={"files": [self._public(f) for f in found]})

    def _multipart(self, request: httpx.Request) -> httpx.Response:
        boundary = request.headers["Content-Type"].split("boundary=")[1].encode()
        parts = request.content.split(b"--" + boundary)
        metadata = json.loads(parts[1].split(b"\r\n\r\n", 1)[1].rstrip(b"\r\n"))
        data = parts[2].split(b"\r\n\r\n", 1)[1][:-2]
        file_id = self.add(metadata["name"], metadata["parents"], data=data)
        return httpx.Response(200, json={"id": file_id, "headRevisionId": self.files[file_id]["revision"]})

    def make_client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self.handler))
