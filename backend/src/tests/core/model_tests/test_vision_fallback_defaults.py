"""The Swift client hardcodes the local vision fallback id, so the backend flag and the Swift constant must never drift apart."""

import re
from pathlib import Path

from api.core.models.preference_models.defaults import _get_default_local_vision_model_id

REPO_ROOT = Path(__file__).resolve().parents[5]
SWIFT_VIEW_MODEL = REPO_ROOT / "client" / "Sources" / "Settings" / "ModelManagement" / "ModelDownloadViewModel.swift"


def test_swift_fallback_constant_matches_the_registry_default():
    source = SWIFT_VIEW_MODEL.read_text(encoding="utf-8")
    match = re.search(r'static let localVisionFallbackModelId = "([^"]+)"', source)
    assert match is not None
    assert match.group(1) == _get_default_local_vision_model_id()
