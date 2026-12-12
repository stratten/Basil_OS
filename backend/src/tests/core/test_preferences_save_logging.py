"""The debug log for a preferences save names its size and never dumps the saved payload."""

from __future__ import annotations

import logging
from pathlib import Path

from api.core.models.preference_models.persistence import save_preferences_model
from api.core.models.preferences import Preferences


def test_save_logs_the_payload_size_but_not_the_payload(tmp_path: Path, caplog) -> None:
    preferences = Preferences()
    payload = preferences.model_dump_json()
    logger = logging.getLogger("test.preferences.save.logging")

    with caplog.at_level(logging.DEBUG, logger=logger.name):
        save_preferences_model(preferences, tmp_path, tmp_path / "preferences.json", logger)

    # Only what the save itself logged counts. Building Preferences() logs unrelated, much longer lines (the one-time hardware profile is about 900 characters) the first time it runs in a process, and whether that has already happened depends on which tests ran before this one.
    messages = [record.getMessage() for record in caplog.records if record.name == logger.name]
    assert (tmp_path / "preferences.json").read_text() == preferences.model_dump_json()
    assert any(f"{len(payload.encode('utf-8'))} bytes" in message for message in messages)
    assert all(payload not in message for message in messages)
    assert all(len(message) < 500 for message in messages)
