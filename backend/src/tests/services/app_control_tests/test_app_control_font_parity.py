"""Every font the setup agent may apply must be one the desktop host can render, since the desktop host owns the Settings font list."""

import re
from pathlib import Path

from api.services.app_control.entries import AVAILABLE_FONTS

THEME_COORDINATOR = Path(__file__).resolve().parents[5] / "desktop" / "src" / "main" / "appearance" / "themeCoordinator.ts"


def _desktop_fonts() -> set[str]:
    source = THEME_COORDINATOR.read_text(encoding="utf-8")
    block = re.search(r"export const AVAILABLE_APPEARANCE_FONTS: readonly string\[\] = \[(.*?)\];", source, re.DOTALL)
    assert block is not None, "AVAILABLE_APPEARANCE_FONTS was not found in themeCoordinator.ts."
    return set(re.findall(r"'([^']+)'", block.group(1)))


def test_every_font_the_agent_can_apply_is_offered_by_the_desktop_host():
    assert set(AVAILABLE_FONTS) <= _desktop_fonts()
