"""Preference files are replaced atomically and update_preferences serializes concurrent writers."""

from __future__ import annotations

import json
import os
import threading
from pathlib import Path

import pytest

from api.core.models.preference_models.atomic_json_io import atomic_write_text
from api.core.models.preference_models.transcription import TranscriptionTextReplacement
from api.core.preferences import preferences_io


@pytest.fixture()
def isolated_preferences(monkeypatch, tmp_path: Path) -> Path:
    """Point the real Preferences load and save at a temporary directory."""
    from api.core.models import preferences as preferences_module

    settings_dir = tmp_path / ".basil" / "config"
    monkeypatch.setattr(preferences_module, "SETTINGS_DIR", settings_dir)
    monkeypatch.setattr(preferences_module, "SETTINGS_FILE", settings_dir / "preferences.json")
    return settings_dir / "preferences.json"


def test_atomic_write_creates_parent_and_replaces_content(tmp_path: Path) -> None:
    target = tmp_path / "nested" / "value.json"

    atomic_write_text(target, '{"a": 1}')
    atomic_write_text(target, '{"a": 2}')

    assert json.loads(target.read_text(encoding="utf-8")) == {"a": 2}
    assert [path.name for path in target.parent.iterdir()] == ["value.json"]


def test_atomic_write_failure_keeps_original_and_removes_temporary_file(monkeypatch, tmp_path: Path) -> None:
    target = tmp_path / "value.json"
    atomic_write_text(target, '{"a": 1}')

    def failing_replace(source, destination):
        raise OSError("simulated replace failure")

    monkeypatch.setattr(os, "replace", failing_replace)
    with pytest.raises(OSError):
        atomic_write_text(target, '{"a": 2}')
    monkeypatch.undo()

    assert json.loads(target.read_text(encoding="utf-8")) == {"a": 1}
    assert [path.name for path in tmp_path.iterdir()] == ["value.json"]


def test_a_reader_never_sees_a_partial_file(tmp_path: Path) -> None:
    target = tmp_path / "value.json"
    first = json.dumps({"filler": "a" * 400_000, "marker": 1})
    second = json.dumps({"filler": "b" * 400_000, "marker": 2})
    atomic_write_text(target, first)
    stop = threading.Event()
    failures: list[str] = []

    def write_alternately() -> None:
        for index in range(60):
            atomic_write_text(target, first if index % 2 == 0 else second)
        stop.set()

    def read_continuously() -> None:
        while not stop.is_set():
            try:
                json.loads(target.read_text(encoding="utf-8"))
            except Exception as error:  # a partial file would fail to parse
                failures.append(repr(error))

    writer = threading.Thread(target=write_alternately)
    reader = threading.Thread(target=read_continuously)
    reader.start()
    writer.start()
    writer.join()
    reader.join()

    assert failures == []


def test_update_preferences_serializes_concurrent_writers(isolated_preferences: Path) -> None:
    def add_rule(index: int) -> None:
        preferences_io.update_preferences(
            lambda preferences: preferences.transcription.text_replacements.append(
                TranscriptionTextReplacement(source=f"phrase {index}", replacement=f"text {index}")
            )
        )

    threads = [threading.Thread(target=add_rule, args=(index,)) for index in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    saved = json.loads(isolated_preferences.read_text(encoding="utf-8"))
    sources = sorted(rule["source"] for rule in saved["transcription"]["text_replacements"])
    assert sources == sorted(f"phrase {index}" for index in range(8))


def test_update_preferences_saves_nothing_when_the_mutator_raises(isolated_preferences: Path) -> None:
    preferences_io.update_preferences(lambda preferences: setattr(preferences.transcription, "language", "fr"))
    preferences_io.load_preferences()  # let any load-time normalization settle before the bytes are captured
    before = isolated_preferences.read_bytes()

    def failing_mutator(preferences) -> None:
        preferences.transcription.language = "de"
        raise RuntimeError("stop before save")

    with pytest.raises(RuntimeError):
        preferences_io.update_preferences(failing_mutator)

    assert isolated_preferences.read_bytes() == before
