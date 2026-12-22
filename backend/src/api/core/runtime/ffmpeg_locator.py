"""Finds the FFmpeg program Basil runs, on every platform, without importing anything heavy."""

from __future__ import annotations

import functools
import logging
import os
import shutil
import sys
from pathlib import Path
from typing import List, Optional

logger = logging.getLogger(__name__)


def ffmpeg_executable_name() -> str:
    """The FFmpeg file name on this platform."""
    return "ffmpeg.exe" if sys.platform == "win32" else "ffmpeg"


def _candidate_locations() -> List[str]:
    name = ffmpeg_executable_name()
    candidates: List[str] = []

    # A verified build named by the environment wins, the same variable the build scripts read.
    prefix = os.environ.get("BASIL_FFMPEG_PREFIX", "").strip()
    if prefix:
        candidates.append(os.path.join(prefix, "bin", name))

    # The backend folder's own bin directory: the packaged layout on every platform and the repository layout in development.
    candidates.append(os.path.join(str(Path(__file__).resolve().parents[4]), "bin", name))

    # PyInstaller bundle.
    if hasattr(sys, "_MEIPASS"):
        candidates.append(os.path.join(sys._MEIPASS, "bin", name))

    # A macOS .app bundle (Contents/MacOS/ next to Contents/Resources/backend/bin/).
    executable_directory = os.path.dirname(os.path.abspath(sys.executable))
    if "Contents/MacOS" in executable_directory:
        resources = os.path.join(os.path.dirname(executable_directory), "Resources")
        candidates.append(os.path.join(resources, "backend", "bin", name))

    # Relative to the working directory, for development.
    cwd = os.getcwd()
    candidates.extend(
        [
            os.path.join(cwd, "bin", name),
            os.path.join(cwd, "backend", "bin", name),
            os.path.join(cwd, "..", "bin", name),
            os.path.join(".", "bin", name),
        ]
    )
    return candidates


def find_bundled_ffmpeg() -> Optional[str]:
    """The first bundled or configured FFmpeg that exists and can run, or None."""
    for location in _candidate_locations():
        if os.path.isfile(location) and os.access(location, os.X_OK):
            logger.info("Found bundled FFmpeg: %s", location)
            return location
    return None


@functools.lru_cache(maxsize=1)
def resolve_ffmpeg_command() -> str:
    """The FFmpeg program to run: a bundled or configured build, then the first one on PATH, then the bare name.

    The bare name is a last resort that lets the caller's spawn report that FFmpeg is missing. Cached for the life of the process so a transcription can ask on every conversion.
    """
    return find_bundled_ffmpeg() or shutil.which(ffmpeg_executable_name()) or "ffmpeg"
