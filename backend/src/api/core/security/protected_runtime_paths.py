"""Internal Basil runtime paths that agent tools must never read, write, or reference."""

from __future__ import annotations

import logging
import os
import re
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

PROTECTED_RUNTIME_REFUSAL = "This action is not permitted by Basil's internal safety policy."
_REFERENCE_MARKERS = ("backend_credentials.json", ".basil/runtime", "substrate.sqlite3")
# The substrate store holds the trusted-device list and the command ledger. An agent that could edit it could trust its own device.
_PROTECTED_STORE_FILE_NAMES = ("substrate.sqlite3", "substrate.sqlite3-wal", "substrate.sqlite3-shm", "substrate.sqlite3-journal")
_REMOVED_REFERENCE_CHARACTERS = str.maketrans("", "", "'\"`")
_REPEATED_SEPARATORS = re.compile(r"/{2,}")
_CURRENT_DIRECTORY_SEGMENTS = re.compile(r"/(?:\./)+")


def protected_runtime_directory() -> Path:
    return Path.home() / ".basil" / "runtime"


def _protected_store_files() -> tuple[Path, ...]:
    try:
        from api.core.config.api_settings import settings

        base = Path(settings.STORAGE_DIR).resolve(strict=False)
    except Exception:  # settings unavailable: the marker check on command text still applies
        return ()
    return tuple(base / name for name in _PROTECTED_STORE_FILE_NAMES)


def is_protected_runtime_path(path: str | os.PathLike[str]) -> bool:
    try:
        candidate = Path(os.path.expanduser(os.fspath(path))).resolve(strict=False)
        protected = protected_runtime_directory().resolve(strict=False)
    except (OSError, RuntimeError, ValueError):
        return True
    if candidate == protected or protected in candidate.parents:
        return True
    return candidate in _protected_store_files()


def _normalized_reference_text(value: str) -> str:
    normalized = value.replace("\\", "/").translate(_REMOVED_REFERENCE_CHARACTERS).lower()
    normalized = _REPEATED_SEPARATORS.sub("/", normalized)
    return _CURRENT_DIRECTORY_SEGMENTS.sub("/", normalized)


def references_protected_runtime_path(*values: Optional[str]) -> bool:
    for value in values:
        if not value:
            continue
        normalized = _normalized_reference_text(str(value))
        if any(marker in normalized for marker in _REFERENCE_MARKERS):
            return True
    return False


def log_protected_runtime_refusal(surface: str) -> None:
    logger.warning("Refused agent %s that targets a protected Basil runtime path", surface)
