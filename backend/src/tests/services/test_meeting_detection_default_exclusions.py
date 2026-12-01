"""Default meeting-detection exclusions."""

from __future__ import annotations

from api.core.models.preferences import Preferences


def test_default_exclusions_include_basil_and_system_settings() -> None:
    excluded = Preferences().meeting_detection.excluded_bundle_ids
    assert "com.stratten.basil" in excluded
    assert "com.apple.systempreferences" in excluded


def test_default_exclusion_list_is_not_shared_between_instances() -> None:
    first = Preferences().meeting_detection
    first.excluded_bundle_ids.append("com.example.test")
    assert "com.example.test" not in Preferences().meeting_detection.excluded_bundle_ids
