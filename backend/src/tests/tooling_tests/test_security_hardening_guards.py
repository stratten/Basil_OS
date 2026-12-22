"""Repository guards that keep the local security hardening wired into every desktop and web surface."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[4]
WEB_COMPONENTS_ROOT = REPO_ROOT / "web-components"
MAIN_MODULE = REPO_ROOT / "backend" / "src" / "api" / "main.py"
EXPECTED_VITE_PACKAGE_COUNT = 18


def _vite_configs() -> list[Path]:
    return sorted(WEB_COMPONENTS_ROOT.glob("*/vite.config.mts"))


def test_every_vite_package_is_discovered() -> None:
    assert len(_vite_configs()) == EXPECTED_VITE_PACKAGE_COUNT


@pytest.mark.parametrize("config_path", _vite_configs(), ids=lambda path: path.parent.name)
def test_vite_config_registers_content_security_policy(config_path: Path) -> None:
    source = config_path.read_text(encoding="utf-8")

    assert "from '../shared/vite/basilContentSecurityPolicy'" in source
    assert re.search(r"plugins:\s*\[[^\]]*basilContentSecurityPolicy\(\)", source)


# The window, link-opening, and socket guards for the desktop host live in desktop/src/main/securityHardening.test.ts.


def test_main_module_installs_guard_inside_explicit_cors() -> None:
    source = MAIN_MODULE.read_text(encoding="utf-8")
    guard_index = source.index("app.add_middleware(BackendRequestGuardMiddleware)")
    cors_index = source.index('    CORSMiddleware,\n    allow_origins=["null", "file://", "basil-app://app"],')

    assert guard_index < cors_index
    assert 'allow_origins=["*"]' not in source
    assert '"0.0.0.0"' not in source
    assert "resolve_loopback_bind_host(" in source
