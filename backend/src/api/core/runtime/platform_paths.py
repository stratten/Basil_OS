"""Canonical cross-platform Basil storage, models, runtime, and app-support paths."""

from __future__ import annotations

import os
from pathlib import Path
import sys
from typing import Mapping, Optional


def resolve_basil_home(
    *,
    platform_name: Optional[str] = None,
    env: Optional[Mapping[str, str]] = None,
    home_dir: Optional[Path] = None,
) -> Path:
    """Resolve the canonical ``~/.basil`` user data root across macOS, Windows, and Linux."""
    env_map = os.environ if env is None else env
    plat = sys.platform if platform_name is None else platform_name
    home = Path.home() if home_dir is None else home_dir

    explicit = env_map.get("BASIL_HOME", "").strip()
    if explicit:
        return Path(explicit).expanduser()

    if plat.startswith("linux") and env_map.get("BASIL_USE_XDG") == "1":
        xdg_data = env_map.get("XDG_DATA_HOME", "").strip()
        base = Path(xdg_data).expanduser() if xdg_data else home / ".local" / "share"
        return base / "basil"

    return home / ".basil"


def resolve_data_dir(
    *,
    platform_name: Optional[str] = None,
    env: Optional[Mapping[str, str]] = None,
    home_dir: Optional[Path] = None,
) -> Path:
    env_map = os.environ if env is None else env
    override = env_map.get("BASIL_DATA_DIR", "").strip()
    if override:
        return Path(override).expanduser()
    return resolve_basil_home(platform_name=platform_name, env=env_map, home_dir=home_dir) / "data"


def resolve_models_dir(
    *,
    platform_name: Optional[str] = None,
    env: Optional[Mapping[str, str]] = None,
    home_dir: Optional[Path] = None,
) -> Path:
    env_map = os.environ if env is None else env
    override = env_map.get("BASIL_MODELS_DIR", "").strip()
    if override:
        return Path(override).expanduser()
    return resolve_basil_home(platform_name=platform_name, env=env_map, home_dir=home_dir) / "models"


def resolve_runtime_dir(
    *,
    platform_name: Optional[str] = None,
    env: Optional[Mapping[str, str]] = None,
    home_dir: Optional[Path] = None,
) -> Path:
    env_map = os.environ if env is None else env
    override = env_map.get("BASIL_RUNTIME_DIR", "").strip()
    if override:
        return Path(override).expanduser()
    return resolve_basil_home(platform_name=platform_name, env=env_map, home_dir=home_dir) / "runtime"


def resolve_app_support_dir(
    *,
    platform_name: Optional[str] = None,
    env: Optional[Mapping[str, str]] = None,
    home_dir: Optional[Path] = None,
) -> Path:
    """Resolve the host application-support / logs directory per OS."""
    env_map = os.environ if env is None else env
    plat = sys.platform if platform_name is None else platform_name
    home = Path.home() if home_dir is None else home_dir

    override = env_map.get("BASIL_APP_SUPPORT_DIR", "").strip()
    if override:
        return Path(override).expanduser()

    if plat == "darwin":
        return home / "Library" / "Application Support" / "Basil"
    if plat == "win32":
        local_app_data = env_map.get("LOCALAPPDATA", "").strip()
        base = Path(local_app_data) if local_app_data else home / "AppData" / "Local"
        return base / "Basil"
    xdg_state = env_map.get("XDG_STATE_HOME", "").strip()
    base = Path(xdg_state).expanduser() if xdg_state else home / ".local" / "state"
    return base / "basil"
