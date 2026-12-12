"""Crash-safe whole-file replacement for preference and cache files."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path


def atomic_write_text(path: Path, text: str) -> None:
    """Write text to path so a reader sees the old file or the new file, never a partial one.

    The text goes to a uniquely named temporary file in the same directory, is flushed to disk, and then replaces the target with os.replace, which is atomic on one filesystem. Two writers each use their own temporary file, so they never interleave, and the last replace wins. The new file has owner-only permissions. If anything fails, the temporary file is removed and the original file is left as it was.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary_name, path)
    except BaseException:
        try:
            os.unlink(temporary_name)
        except FileNotFoundError:
            pass
        raise
