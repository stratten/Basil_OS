"""Local-only record of what the listener heard and decided, kept for threshold calibration."""

from __future__ import annotations

import json
import logging
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from api.core.atomic_text import atomic_write_text

from . import paths

logger = logging.getLogger(__name__)

RETENTION_DAYS = 7
PRUNE_EVERY_APPENDS = 200


class ShadowLog:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._appends = 0

    def append(self, record: dict[str, Any]) -> None:
        line = json.dumps({"ts": datetime.now(timezone.utc).isoformat(), **record}, ensure_ascii=False)
        with self._lock:
            path = paths.shadow_log_path()
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("a", encoding="utf-8") as handle:
                handle.write(line + "\n")
            self._appends += 1
            if self._appends % PRUNE_EVERY_APPENDS == 0:
                self._prune_locked()

    def prune(self) -> None:
        with self._lock:
            self._prune_locked()

    def _prune_locked(self) -> None:
        path = paths.shadow_log_path()
        cutoff = datetime.now(timezone.utc) - timedelta(days=RETENTION_DAYS)
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except OSError:
            return
        kept: list[str] = []
        for line in lines:
            try:
                stamp = datetime.fromisoformat(json.loads(line)["ts"])
            except (ValueError, KeyError, TypeError):
                continue
            if stamp >= cutoff:
                kept.append(line)
        atomic_write_text(path, "".join(item + "\n" for item in kept))

    def read(self, limit: int = 50) -> list[dict[str, Any]]:
        bounded = max(1, min(int(limit), 200))
        with self._lock:
            try:
                lines = paths.shadow_log_path().read_text(encoding="utf-8").splitlines()
            except OSError:
                return []
        records: list[dict[str, Any]] = []
        for line in reversed(lines):
            try:
                records.append(json.loads(line))
            except ValueError:
                continue
            if len(records) >= bounded:
                break
        return records

    def count(self) -> int:
        with self._lock:
            try:
                return len(paths.shadow_log_path().read_text(encoding="utf-8").splitlines())
            except OSError:
                return 0

    def clear(self) -> None:
        with self._lock:
            try:
                paths.shadow_log_path().unlink()
            except FileNotFoundError:
                pass


_shadow_log: Optional[ShadowLog] = None


def get_shadow_log() -> ShadowLog:
    global _shadow_log
    if _shadow_log is None:
        _shadow_log = ShadowLog()
    return _shadow_log
