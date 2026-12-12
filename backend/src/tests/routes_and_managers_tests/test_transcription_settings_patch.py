"""PATCH /settings/transcription changes only the fields it names."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import HTTPException

from api.core.models.preference_models.transcription import TranscriptionTextReplacement
from api.core.preferences import preferences_io
from api.routes.settings_routes import widget_routes


@pytest.fixture()
def preferences_file(monkeypatch, tmp_path: Path) -> Path:
    """Point the real Preferences load and save at a temporary directory."""
    from api.core.models import preferences as preferences_module

    settings_dir = tmp_path / ".basil" / "config"
    monkeypatch.setattr(preferences_module, "SETTINGS_DIR", settings_dir)
    monkeypatch.setattr(preferences_module, "SETTINGS_FILE", settings_dir / "preferences.json")
    return settings_dir / "preferences.json"


def _seed(**transcription_fields) -> None:
    def apply(preferences) -> None:
        for name, value in transcription_fields.items():
            setattr(preferences.transcription, name, value)

    preferences_io.update_preferences(apply)


def _stored():
    return preferences_io.load_preferences()


@pytest.mark.asyncio
async def test_patching_the_widget_size_leaves_every_other_setting_alone(preferences_file: Path) -> None:
    _seed(
        auto_paste=True,
        language="fr",
        widget_position=(10.0, 20.0, 1),
        text_replacements=[TranscriptionTextReplacement(source="um", replacement="")],
    )
    model_before = _stored().models.transcription_model

    response = await widget_routes.patch_transcription_settings({"widget_size": [640, 480]})

    stored = _stored()
    assert tuple(stored.transcription.widget_size) == (640, 480)
    assert stored.transcription.auto_paste is True
    assert stored.transcription.language == "fr"
    assert tuple(stored.transcription.widget_position) == (10.0, 20.0, 1)
    assert [rule.source for rule in stored.transcription.text_replacements] == ["um"]
    assert stored.models.transcription_model == model_before
    assert tuple(response.updated_settings.widget_size) == (640, 480)
    assert response.updated_settings.selected_model == model_before


@pytest.mark.asyncio
async def test_successive_patches_of_different_fields_both_survive(preferences_file: Path) -> None:
    await widget_routes.patch_transcription_settings({"widget_size": [500, 300]})
    await widget_routes.patch_transcription_settings({"widget_position": [5.0, 6.0, 2]})
    await widget_routes.patch_transcription_settings({"is_widget_minimized": True})

    stored = _stored()
    assert tuple(stored.transcription.widget_size) == (500, 300)
    assert tuple(stored.transcription.widget_position) == (5.0, 6.0, 2)
    assert stored.transcription.is_widget_minimized is True


@pytest.mark.asyncio
async def test_a_null_value_clears_a_field_and_a_false_value_is_applied(preferences_file: Path) -> None:
    _seed(widget_position=(1.0, 2.0, 0), is_widget_minimized=True)

    await widget_routes.patch_transcription_settings({"widget_position": None, "is_widget_minimized": False})

    stored = _stored()
    assert stored.transcription.widget_position is None
    assert stored.transcription.is_widget_minimized is False


@pytest.mark.asyncio
async def test_an_unknown_setting_is_rejected_and_nothing_is_written(preferences_file: Path) -> None:
    _seed(language="fr")
    _stored()  # let any load-time normalization settle before the bytes are captured
    before = preferences_file.read_bytes()

    with pytest.raises(HTTPException) as raised:
        await widget_routes.patch_transcription_settings({"widget_size": [1, 1], "no_such_setting": 1})

    assert raised.value.status_code == 422
    assert "no_such_setting" in str(raised.value.detail)
    assert preferences_file.read_bytes() == before


@pytest.mark.asyncio
async def test_an_invalid_value_is_rejected_and_nothing_is_written(preferences_file: Path) -> None:
    _seed(language="fr")
    _stored()  # let any load-time normalization settle before the bytes are captured
    before = preferences_file.read_bytes()

    with pytest.raises(HTTPException) as raised:
        await widget_routes.patch_transcription_settings({"auto_analyze_timing": "sideways"})

    assert raised.value.status_code == 422
    assert preferences_file.read_bytes() == before


@pytest.mark.asyncio
async def test_duplicate_text_replacement_sources_are_rejected(preferences_file: Path) -> None:
    before_exists = preferences_file.exists()
    rules = [{"source": "um", "replacement": ""}, {"source": "UM", "replacement": "x"}]

    with pytest.raises(HTTPException) as raised:
        await widget_routes.patch_transcription_settings({"text_replacements": rules})

    assert raised.value.status_code == 422
    assert preferences_file.exists() == before_exists


@pytest.mark.asyncio
async def test_an_empty_body_changes_nothing(preferences_file: Path) -> None:
    _seed(language="fr")
    _stored()  # let any load-time normalization settle before the bytes are captured
    before = preferences_file.read_bytes()

    response = await widget_routes.patch_transcription_settings({})

    assert response.updated_settings.language == "fr"
    assert preferences_file.read_bytes() == before


@pytest.mark.asyncio
async def test_the_model_is_swapped_only_when_selected_model_changes(monkeypatch, preferences_file: Path) -> None:
    swaps: list[tuple[str, str]] = []
    monkeypatch.setattr(
        widget_routes,
        "_swap_loaded_transcription_model",
        lambda previous, requested: swaps.append((previous, requested)),
    )
    current_model = _stored().models.transcription_model

    await widget_routes.patch_transcription_settings({"widget_size": [700, 500]})
    await widget_routes.patch_transcription_settings({"selected_model": current_model})
    assert swaps == []

    await widget_routes.patch_transcription_settings({"selected_model": "some-other-model"})

    assert swaps == [(current_model, "some-other-model")]
    assert _stored().models.transcription_model == "some-other-model"


@pytest.mark.asyncio
async def test_get_and_the_patch_response_agree(preferences_file: Path) -> None:
    patched = await widget_routes.patch_transcription_settings({"language": "de"})
    fetched = await widget_routes.get_transcription_settings()

    assert patched.updated_settings.model_dump() == fetched.settings.model_dump()
