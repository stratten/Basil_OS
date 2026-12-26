"""Local folder transport: the test transport, and the way any mounted sync folder becomes a substrate (Companion 3)."""

from __future__ import annotations

import asyncio
import hashlib
import os
import threading
import uuid
from collections import OrderedDict
from pathlib import Path
from typing import Dict, Optional, Sequence, Tuple

from ..layout import is_safe_relative_path, match_path
from .base import (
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

ROOT_DIRECTORY_NAME = "basil-substrate"
TEMP_PREFIX = ".tmp-"
LIST_HASH_LIMIT_BYTES = 1024 * 1024
MAX_REMEMBERED_SNAPSHOTS = 8

Snapshot = Dict[str, Tuple[int, int]]


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class LocalFolderTransport:
    capabilities = TransportCapabilities(
        conditional_put=False,
        long_poll=False,
        min_poll_interval_ms=1000,
        transactional_batch=False,
        ordered_change_feed=False,
        max_object_bytes=None,
    )

    def __init__(
        self,
        folder: str | Path,
        *,
        active_interval_s: float = 1.0,
        idle_interval_s: float = 10.0,
        max_wait_s: float = 30.0,
    ) -> None:
        self._folder = Path(folder)
        self._root = self._folder / ROOT_DIRECTORY_NAME
        self._active_interval_s = active_interval_s
        self._idle_interval_s = idle_interval_s
        self._max_wait_s = max_wait_s
        self._active = False
        self._write_lock = threading.Lock()
        self._snapshots: "OrderedDict[str, Snapshot]" = OrderedDict()

    def set_activity(self, active: bool) -> None:
        self._active = bool(active)

    # path safety

    def _resolve(self, path: str, *, allow_root: bool = False) -> Path:
        if allow_root and path == "":
            return self._root
        if not is_safe_relative_path(path):
            raise PermanentTransportError("path is not a safe relative path")
        target = self._root / path
        real_root = os.path.realpath(self._root)
        real_target = os.path.realpath(target)
        if os.path.commonpath([real_root, real_target]) != real_root:
            raise PermanentTransportError("path escapes the substrate root")
        return target

    @staticmethod
    def _map_os_error(exc: OSError) -> Exception:
        if isinstance(exc, PermissionError):
            return PermanentTransportError("permission denied")
        return TransientTransportError(f"file system error: {exc.strerror or type(exc).__name__}")

    # operations (synchronous bodies run in a worker thread)

    def _get_sync(self, path: str) -> Optional[Fetched]:
        target = self._resolve(path)
        try:
            data = target.read_bytes()
        except (FileNotFoundError, NotADirectoryError, IsADirectoryError):
            return None
        except OSError as exc:
            raise self._map_os_error(exc) from exc
        return Fetched(data, _sha256(data))

    def _put_sync(self, path: str, data: bytes, expect_etag: Optional[str]) -> str:
        target = self._resolve(path)
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise self._map_os_error(exc) from exc
        temp = target.parent / f"{TEMP_PREFIX}{uuid.uuid4().hex}"
        try:
            with open(temp, "wb") as handle:
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            with self._write_lock:
                if expect_etag is None:
                    self._create_if_absent(temp, target)
                else:
                    try:
                        current = target.read_bytes()
                    except (FileNotFoundError, NotADirectoryError):
                        raise PreconditionFailed("the file does not exist") from None
                    if _sha256(current) != expect_etag:
                        raise PreconditionFailed("the file changed")
                    os.replace(temp, target)
            self._fsync_directory(target.parent)
        except OSError as exc:
            raise self._map_os_error(exc) from exc
        finally:
            try:
                temp.unlink()
            except FileNotFoundError:
                pass
            except OSError:
                pass
        return _sha256(data)

    @staticmethod
    def _create_if_absent(temp: Path, target: Path) -> None:
        try:
            os.link(temp, target)
        except FileExistsError:
            raise PreconditionFailed("the file already exists") from None
        except OSError:
            if target.exists():
                raise PreconditionFailed("the file already exists") from None
            os.replace(temp, target)

    @staticmethod
    def _fsync_directory(directory: Path) -> None:
        try:
            descriptor = os.open(directory, os.O_RDONLY)
        except OSError:
            return
        try:
            os.fsync(descriptor)
        except OSError:
            pass
        finally:
            os.close(descriptor)

    def _delete_sync(self, path: str, expect_etag: Optional[str]) -> None:
        target = self._resolve(path)
        with self._write_lock:
            try:
                current = target.read_bytes()
            except (FileNotFoundError, NotADirectoryError):
                if expect_etag is not None:
                    raise PreconditionFailed("the file does not exist") from None
                return
            except OSError as exc:
                raise self._map_os_error(exc) from exc
            if expect_etag is not None and _sha256(current) != expect_etag:
                raise PreconditionFailed("the file changed")
            try:
                target.unlink()
            except FileNotFoundError:
                return
            except OSError as exc:
                raise self._map_os_error(exc) from exc

    def _list_sync(self, prefix: str) -> list[Entry]:
        directory = self._resolve(prefix, allow_root=True)
        entries: list[Entry] = []
        try:
            with os.scandir(directory) as scan:
                for item in scan:
                    if item.name.startswith(TEMP_PREFIX) or not item.is_file(follow_symlinks=False):
                        continue
                    relative = f"{prefix}/{item.name}" if prefix else item.name
                    if match_path(relative) is None:
                        continue
                    size = item.stat().st_size
                    etag = _sha256(Path(item.path).read_bytes()) if size <= LIST_HASH_LIMIT_BYTES else f"size:{size}"
                    entries.append(Entry(relative, size, etag))
        except (FileNotFoundError, NotADirectoryError):
            return []
        except OSError as exc:
            raise self._map_os_error(exc) from exc
        return sorted(entries, key=lambda entry: entry.path)

    def _snapshot_sync(self, prefixes: Sequence[str]) -> Snapshot:
        snapshot: Snapshot = {}
        for prefix in prefixes:
            base = self._resolve(prefix, allow_root=True)
            if not base.is_dir():
                continue
            for current, directories, files in os.walk(base, followlinks=False):
                directories[:] = [name for name in directories if not name.startswith(TEMP_PREFIX)]
                for name in files:
                    if name.startswith(TEMP_PREFIX):
                        continue
                    full = Path(current) / name
                    relative = full.relative_to(self._root).as_posix()
                    if match_path(relative) is None:
                        continue
                    try:
                        stat = full.stat()
                    except OSError:
                        continue
                    snapshot[relative] = (stat.st_size, stat.st_mtime_ns)
        return snapshot

    @staticmethod
    def _cursor_for(snapshot: Snapshot) -> str:
        digest = hashlib.sha256()
        for path in sorted(snapshot):
            size, mtime = snapshot[path]
            digest.update(f"{path}\x00{size}\x00{mtime}\n".encode("utf-8"))
        return digest.hexdigest()

    # interface

    async def get(self, path: str) -> Optional[Fetched]:
        return await asyncio.to_thread(self._get_sync, path)

    async def put(self, path: str, data: bytes, *, expect_etag: Optional[str]) -> str:
        return await asyncio.to_thread(self._put_sync, path, data, expect_etag)

    async def list(self, prefix: str) -> list[Entry]:
        return await asyncio.to_thread(self._list_sync, prefix)

    async def delete(self, path: str, *, expect_etag: Optional[str]) -> None:
        await asyncio.to_thread(self._delete_sync, path, expect_etag)

    async def wait_for_changes(self, prefixes: Sequence[str], cursor: Optional[str]) -> ChangeBatch:
        """Polls until a listed prefix (and everything below it) differs from the snapshot at ``cursor``, or until max_wait_s passes."""
        current = await asyncio.to_thread(self._snapshot_sync, prefixes)
        current_cursor = self._cursor_for(current)
        previous = self._snapshots.get(cursor) if cursor is not None else None
        if cursor is None or previous is None:
            self._remember(current_cursor, current)
            return ChangeBatch(tuple(sorted(current)), current_cursor)
        waited = 0.0
        while current_cursor == cursor and waited < self._max_wait_s:
            interval = self._active_interval_s if self._active else self._idle_interval_s
            await asyncio.sleep(interval)
            waited += interval
            current = await asyncio.to_thread(self._snapshot_sync, prefixes)
            current_cursor = self._cursor_for(current)
        self._remember(current_cursor, current)
        changed = sorted(
            {path for path in set(current) | set(previous) if current.get(path) != previous.get(path)}
        )
        return ChangeBatch(tuple(changed), current_cursor)

    def _remember(self, cursor: str, snapshot: Snapshot) -> None:
        self._snapshots[cursor] = snapshot
        self._snapshots.move_to_end(cursor)
        while len(self._snapshots) > MAX_REMEMBERED_SNAPSHOTS:
            self._snapshots.popitem(last=False)

    async def status(self) -> TransportStatus:
        def check() -> TransportStatus:
            if not self._folder.is_dir():
                return TransportStatus(TransportState.OFFLINE, "The folder is not available. Is the drive mounted?")
            probe = self._root if self._root.is_dir() else self._folder
            if not os.access(probe, os.W_OK):
                return TransportStatus(TransportState.ERROR, "The folder is not writable.")
            return TransportStatus(TransportState.OK, "")

        return await asyncio.to_thread(check)
