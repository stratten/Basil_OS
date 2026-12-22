"""The desktop host hardcodes the local vision fallback id, so the backend flag and the desktop constant must never drift apart."""

import re
from pathlib import Path

from api.core.models.preference_models.defaults import _get_default_local_vision_model_id

REPO_ROOT = Path(__file__).resolve().parents[5]
DESKTOP_MODELS_CATALOG = REPO_ROOT / "desktop" / "src" / "main" / "settingsBridges" / "modelsCatalog.ts"


def test_desktop_fallback_constant_matches_the_registry_default():
    source = DESKTOP_MODELS_CATALOG.read_text(encoding="utf-8")
    match = re.search(r"export const LOCAL_VISION_FALLBACK_MODEL_ID = '([^']+)';", source)
    assert match is not None
    assert match.group(1) == _get_default_local_vision_model_id()
