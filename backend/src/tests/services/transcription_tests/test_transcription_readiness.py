"""The transcription readiness check names a missing model and one model to use instead."""

from types import SimpleNamespace

import pytest

from api.core.models.models_registry import get_cloud_transcription_models
from api.core.models.preferences import Preferences
from api.routes.transcription import readiness_routes
from api.services.transcription import readiness
from api.services.transcription.readiness import MODEL_NOT_INSTALLED, MODEL_NOT_REGISTERED, READY, check_transcription_readiness

WHISPER_TINY_ID = "OpenAI-whisper-tiny.en"
WHISPER_TINY_NAME = "Whisper Tiny (English)"
PARAKEET_ID = "NVIDIA-parakeet-tdt-0.6b-v3-quantized"
PARAKEET_NAME = "Parakeet TDT 0.6B v3 — Quantized (NVIDIA, multilingual)"

NOTHING_INSTALLED = {}
WHISPER_TINY_INSTALLED = {"OpenAI": {"variants": {"whisper-tiny.en": {"valid": True}}}}


def _check(selected: str, installed, use_api: bool = False):
    return check_transcription_readiness(selected_model=selected, use_api_models=use_api, installed_models=installed)


def test_an_installed_model_chosen_by_display_name_is_ready() -> None:
    result = _check(WHISPER_TINY_NAME, WHISPER_TINY_INSTALLED)
    assert result.ready is True
    assert result.code == READY
    assert result.message == ""


def test_an_installed_model_chosen_by_registry_id_is_ready() -> None:
    assert _check(WHISPER_TINY_ID, WHISPER_TINY_INSTALLED).ready is True


def test_a_missing_model_with_nothing_installed_recommends_the_onboarding_model() -> None:
    result = _check(WHISPER_TINY_NAME, NOTHING_INSTALLED)
    assert result.ready is False
    assert result.code == MODEL_NOT_INSTALLED
    assert result.installed_alternative is None
    assert result.recommended is not None and result.recommended.model_id == PARAKEET_ID
    assert WHISPER_TINY_NAME in result.message
    assert PARAKEET_NAME in result.message
    assert "670MB" in result.message
    assert "type your request instead" in result.message


def test_a_missing_model_prefers_switching_to_one_that_is_already_installed() -> None:
    result = _check(PARAKEET_NAME, WHISPER_TINY_INSTALLED)
    assert result.ready is False
    assert result.installed_alternative is not None and result.installed_alternative.model_id == WHISPER_TINY_ID
    assert result.recommended is None
    assert f"{WHISPER_TINY_NAME} is installed" in result.message
    assert "Download" not in result.message


def test_the_recommendation_may_be_the_missing_model_itself() -> None:
    result = _check(PARAKEET_ID, NOTHING_INSTALLED)
    assert result.code == MODEL_NOT_INSTALLED
    assert result.recommended is not None and result.recommended.model_id == PARAKEET_ID
    assert "is the recommended choice" in result.message


@pytest.mark.parametrize("selected", ["base", "", "   ", "A model that was retired"])
def test_a_saved_choice_that_is_not_registered_says_it_is_not_available(selected: str) -> None:
    result = _check(selected, NOTHING_INSTALLED)
    assert result.ready is False
    assert result.code == MODEL_NOT_REGISTERED
    assert "is not available on this Mac" in result.message
    assert result.recommended is not None


def test_a_cloud_model_is_ready_without_a_download_when_api_models_are_on() -> None:
    cloud_id = next(iter(get_cloud_transcription_models()))
    assert _check(cloud_id, NOTHING_INSTALLED, use_api=True).ready is True


def test_a_cloud_model_is_not_a_local_choice_when_api_models_are_off() -> None:
    cloud_id = next(iter(get_cloud_transcription_models()))
    assert _check(cloud_id, NOTHING_INSTALLED, use_api=False).code == MODEL_NOT_REGISTERED


def test_the_result_serializes_every_field_the_client_reads() -> None:
    payload = _check(WHISPER_TINY_NAME, NOTHING_INSTALLED).as_dict()
    assert set(payload) == {"ready", "code", "selected_model", "message", "installed_alternative", "recommended"}
    assert set(payload["recommended"]) == {"model_id", "display_name", "size"}
    assert payload["installed_alternative"] is None


def _stub_preferences(monkeypatch: pytest.MonkeyPatch, model: str, use_api: bool = False) -> None:
    fake = SimpleNamespace(models=SimpleNamespace(transcription_model=model, use_api_transcription_models=use_api))
    monkeypatch.setattr(Preferences, "load", staticmethod(lambda: fake))


def _model_service(installed) -> SimpleNamespace:
    return SimpleNamespace(model_downloader=SimpleNamespace(get_installed_models=lambda: installed))


def test_the_route_reports_a_missing_model(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_preferences(monkeypatch, WHISPER_TINY_NAME)
    payload = readiness_routes.get_transcription_readiness(model_service=_model_service(NOTHING_INSTALLED))
    assert payload["ready"] is False
    assert payload["code"] == MODEL_NOT_INSTALLED
    assert payload["recommended"]["model_id"] == PARAKEET_ID


def test_the_route_reports_ready_when_the_model_is_installed(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_preferences(monkeypatch, WHISPER_TINY_NAME)
    payload = readiness_routes.get_transcription_readiness(model_service=_model_service(WHISPER_TINY_INSTALLED))
    assert payload["ready"] is True


def test_the_route_reports_ready_when_the_check_cannot_run(monkeypatch: pytest.MonkeyPatch) -> None:
    def explode() -> None:
        raise RuntimeError("preferences unreadable")

    monkeypatch.setattr(Preferences, "load", staticmethod(explode))
    payload = readiness_routes.get_transcription_readiness(model_service=_model_service(NOTHING_INSTALLED))
    assert payload["ready"] is True
    assert payload["code"] == "unknown"


def test_the_failure_message_names_the_missing_model(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_preferences(monkeypatch, WHISPER_TINY_NAME)
    monkeypatch.setattr("api.core.services.model_service.get_model_service", lambda: _model_service(NOTHING_INSTALLED))
    message = readiness.unavailable_transcription_message()
    assert WHISPER_TINY_NAME in message and "not installed" in message


def test_the_failure_message_is_empty_when_the_model_is_installed(monkeypatch: pytest.MonkeyPatch) -> None:
    _stub_preferences(monkeypatch, WHISPER_TINY_NAME)
    monkeypatch.setattr("api.core.services.model_service.get_model_service", lambda: _model_service(WHISPER_TINY_INSTALLED))
    assert readiness.unavailable_transcription_message() == ""


def test_the_failure_message_is_empty_when_the_check_cannot_run(monkeypatch: pytest.MonkeyPatch) -> None:
    def explode() -> None:
        raise RuntimeError("model service unavailable")

    monkeypatch.setattr("api.core.services.model_service.get_model_service", explode)
    assert readiness.unavailable_transcription_message() == ""
