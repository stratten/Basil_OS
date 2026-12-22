"""Downloads, verifies, and removes the voice pack. Only data files are downloaded; no code is fetched."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import shutil
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Optional

from api.core.atomic_text import atomic_write_text

from . import paths
from . import pack_manifest as _pack_manifest
from .feed_events import publish_status_changed
from .pack_manifest import (
    KOKORO_REVISION,
    ONNX_KOKORO_REVISION,
    PACK_FILES,
    PACK_TOTAL_BYTES,
    SPEAKER_REVISION,
    PackFile,
    get_active_pack_files,
)


def _resolved_pack_files() -> tuple[PackFile, ...]:
    if PACK_FILES is not _pack_manifest.PACK_FILES:
        return PACK_FILES
    return get_active_pack_files()


def _resolved_pack_total_bytes() -> int:
    if PACK_FILES is not _pack_manifest.PACK_FILES:
        return PACK_TOTAL_BYTES
    return sum(item.size for item in get_active_pack_files())

logger = logging.getLogger(__name__)

PROGRESS_ANNOUNCE_SECONDS = 0.25

ByteCallback = Callable[[int], None]
Downloader = Callable[[PackFile, Path, ByteCallback], Path]


@dataclass
class PackStatus:
    state: str
    progress: float
    bytes_done: int
    bytes_total: int
    error: Optional[str]

    def as_dict(self) -> dict:
        return {
            "state": self.state,
            "progress": self.progress,
            "bytes_done": self.bytes_done,
            "bytes_total": self.bytes_total,
            "error": self.error,
        }


def _sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def pack_is_installed() -> bool:
    """True only when the manifest exists and every listed file is present with the pinned size."""
    manifest_path = paths.pack_manifest_path()
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    listed = manifest.get("files")
    if not isinstance(listed, dict):
        return False
    root = paths.voice_pack_dir()
    active_files = _resolved_pack_files()
    for item in active_files:
        target = root / item.local_relative_path
        expected_hash = item.sha256
        if expected_hash and listed.get(item.local_relative_path) != expected_hash:
            return False
        if not expected_hash and not isinstance(listed.get(item.local_relative_path), str):
            return False
        try:
            st = target.stat()
            if expected_hash and st.st_size != item.size:
                return False
            if not expected_hash and st.st_size <= 0:
                return False
        except OSError:
            return False
    return True


def _download_with_hub(item: PackFile, staging: Path, on_bytes: ByteCallback) -> Path:
    from huggingface_hub import hf_hub_download
    from tqdm.auto import tqdm

    class _Progress(tqdm):
        def update(self, n=1):
            result = super().update(n)
            if n:
                on_bytes(int(n))
            return result

    downloaded = hf_hub_download(
        repo_id=item.repo_id,
        filename=item.remote_path,
        revision=item.revision,
        local_dir=str(staging),
        token=False,
        tqdm_class=_Progress,
    )
    return Path(downloaded)


class VoicePackInstaller:
    """Owns the one install in flight and the status the routes report."""

    def __init__(self, downloader: Downloader = _download_with_hub) -> None:
        self._downloader = downloader
        self._lock = threading.Lock()
        self._task: Optional[asyncio.Task] = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._last_announced = float("-inf")
        self._total_bytes = _resolved_pack_total_bytes()
        self._status = PackStatus("not_installed", 0.0, 0, self._total_bytes, None)

    def _announce(self, force: bool = False) -> None:
        """Tell clients the download changed so they re-read the status. Progress is announced at most about four times a second, and a state change always is."""
        now = time.monotonic()
        if not force and now - self._last_announced < PROGRESS_ANNOUNCE_SECONDS:
            return
        self._last_announced = now
        publish_status_changed(self._loop)

    def status(self) -> PackStatus:
        with self._lock:
            if self._status.state == "installing":
                return PackStatus(**self._status.__dict__)
        if pack_is_installed():
            return PackStatus("installed", 1.0, self._total_bytes, self._total_bytes, None)
        with self._lock:
            if self._status.state == "failed":
                return PackStatus(**self._status.__dict__)
        return PackStatus("not_installed", 0.0, 0, self._total_bytes, None)

    def start(self) -> PackStatus:
        """Begin an install in the running event loop unless one is already running or the pack is complete."""
        with self._lock:
            if self._task is not None and not self._task.done():
                return PackStatus(**self._status.__dict__)
        if pack_is_installed():
            return self.status()
        with self._lock:
            self._total_bytes = _resolved_pack_total_bytes()
            self._status = PackStatus("installing", 0.0, 0, self._total_bytes, None)
            self._loop = asyncio.get_running_loop()
            self._task = self._loop.create_task(self._run())
            started = PackStatus(**self._status.__dict__)
        self._announce(force=True)
        return started

    async def _run(self) -> None:
        loop = asyncio.get_running_loop()
        try:
            await loop.run_in_executor(None, self._install_blocking)
        except Exception as exc:
            logger.warning("Voice pack install failed: %s", exc)
            with self._lock:
                self._status = PackStatus("failed", self._status.progress, self._status.bytes_done, self._total_bytes, str(exc))
            self._announce(force=True)
            return
        with self._lock:
            self._status = PackStatus("installed", 1.0, self._total_bytes, self._total_bytes, None)
        self._announce(force=True)

    def _set_progress(self, bytes_done: int) -> None:
        total = max(1, self._total_bytes)
        clamped = max(0, min(bytes_done, total))
        with self._lock:
            self._status = PackStatus("installing", clamped / total, clamped, self._total_bytes, None)
        self._announce()

    def _install_blocking(self) -> None:
        root = paths.voice_pack_dir(create=True)
        staging_root = root / ".staging"
        staging_root.mkdir(parents=True, exist_ok=True)
        completed_bytes = 0
        installed_hashes: dict[str, str] = {}
        active_files = _resolved_pack_files()
        total_bytes = _resolved_pack_total_bytes()
        self._total_bytes = total_bytes
        for item in active_files:
            final_path = root / item.local_relative_path
            final_path.parent.mkdir(parents=True, exist_ok=True)
            if (
                final_path.is_file()
                and item.sha256
                and final_path.stat().st_size == item.size
                and _sha256_of(final_path) == item.sha256
            ):
                completed_bytes += item.size
                installed_hashes[item.local_relative_path] = item.sha256
                self._set_progress(completed_bytes)
                continue
            live = 0
            base = completed_bytes

            def on_bytes(count: int, base: int = base, size: int = item.size) -> None:
                nonlocal live
                live += count
                self._set_progress(base + min(live, size))

            staging = staging_root / item.repo_id.replace("/", "__")
            staging.mkdir(parents=True, exist_ok=True)
            downloaded = self._downloader(item, staging, on_bytes)
            computed_hash = _sha256_of(downloaded)
            if item.sha256:
                if downloaded.stat().st_size != item.size:
                    downloaded.unlink(missing_ok=True)
                    raise RuntimeError(f"{item.remote_path} has the wrong size")
                if computed_hash != item.sha256:
                    downloaded.unlink(missing_ok=True)
                    raise RuntimeError(f"{item.remote_path} failed its SHA-256 check")
            os.replace(downloaded, final_path)
            completed_bytes += item.size
            installed_hashes[item.local_relative_path] = computed_hash
            self._set_progress(completed_bytes)
        manifest = {
            "version": 1,
            "installed_at": datetime.now(timezone.utc).isoformat(),
            "kokoro_revision": KOKORO_REVISION if active_files is PACK_FILES else ONNX_KOKORO_REVISION,
            "speaker_revision": SPEAKER_REVISION,
            "files": installed_hashes,
        }
        atomic_write_text(paths.pack_manifest_path(), json.dumps(manifest, indent=2))
        shutil.rmtree(staging_root, ignore_errors=True)

    def uninstall(self) -> None:
        """Delete the whole voice pack directory. The caller guarantees no session is using it."""
        with self._lock:
            if self._task is not None and not self._task.done():
                raise RuntimeError("An install is in progress")
            self._status = PackStatus("not_installed", 0.0, 0, PACK_TOTAL_BYTES, None)
        shutil.rmtree(paths.voice_pack_dir(), ignore_errors=True)
        self._announce(force=True)


_installer: Optional[VoicePackInstaller] = None


def get_pack_installer() -> VoicePackInstaller:
    global _installer
    if _installer is None:
        _installer = VoicePackInstaller()
    return _installer
