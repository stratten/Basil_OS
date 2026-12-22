#!/usr/bin/env python3
"""Generate and install Chrome/Edge/Firefox Native Messaging host manifests for com.basil.browser_bridge."""

from __future__ import annotations

import json
from pathlib import Path
import sys
from typing import Any, Dict, List

HOST_NAME = "com.basil.browser_bridge"


def build_chromium_manifest(host_executable: Path, extension_ids: List[str]) -> Dict[str, Any]:
    return {
        "name": HOST_NAME,
        "description": "Basil Browser Bridge Native Messaging Host",
        "path": str(host_executable.resolve()),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{ext_id}/" for ext_id in extension_ids],
    }


def resolve_chromium_manifest_dir(platform_name: str | None = None) -> Path:
    plat = sys.platform if platform_name is None else platform_name
    home = Path.home()
    if plat == "darwin":
        return home / "Library" / "Application Support" / "Google" / "Chrome" / "NativeMessagingHosts"
    if plat == "win32":
        return home / "AppData" / "Local" / "Basil" / "NativeMessagingHosts"
    return home / ".config" / "google-chrome" / "NativeMessagingHosts"


def write_manifest(dest_dir: Path, manifest: Dict[str, Any]) -> Path:
    dest_dir.mkdir(parents=True, exist_ok=True)
    out = dest_dir / f"{HOST_NAME}.json"
    out.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return out
