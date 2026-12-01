"""Whether the selected transcription model can run right now, and what to suggest when it cannot.

Speech to text needs a transcription model on disk. A person who skipped setup, or whose saved choice was never downloaded, only finds out after dictating a whole request, when the backend fails to load the model. This check answers the same question up front, in words written for the person, and names one model to switch to or download. It never installs anything.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Mapping, Optional, Tuple

from api.core.models.models_registry import get_cloud_transcription_models, get_transcription_models

READY = "ready"
MODEL_NOT_INSTALLED = "model_not_installed"
MODEL_NOT_REGISTERED = "model_not_registered"

_NOT_INSTALLED_MESSAGE = "The transcription model chosen in Settings, {name}, is not installed on this Mac, so Basil cannot turn speech into text yet."
_NOT_REGISTERED_MESSAGE = "The transcription model chosen in Settings is not available on this Mac, so Basil cannot turn speech into text yet."
_USE_INSTALLED_SUGGESTION = " {name} is installed. Choose it in Settings, then Transcription, or type your request instead."
_DOWNLOAD_SUGGESTION = " {name} ({size}) is the recommended choice. Download it in Settings, then Transcription, or type your request instead."
_NO_SUGGESTION = " Open Settings, then Transcription, to download one, or type your request instead."


@dataclass(frozen=True)
class TranscriptionModelChoice:
    """One transcription model named in a suggestion."""

    model_id: str
    display_name: str
    size: str

    def as_dict(self) -> Dict[str, str]:
        return {"model_id": self.model_id, "display_name": self.display_name, "size": self.size}


@dataclass(frozen=True)
class TranscriptionReadiness:
    """The outcome of the check. ``message`` is empty when ``ready`` is true."""

    ready: bool
    code: str
    selected_model: str
    message: str
    installed_alternative: Optional[TranscriptionModelChoice]
    recommended: Optional[TranscriptionModelChoice]

    def as_dict(self) -> Dict[str, Any]:
        return {
            "ready": self.ready,
            "code": self.code,
            "selected_model": self.selected_model,
            "message": self.message,
            "installed_alternative": self.installed_alternative.as_dict() if self.installed_alternative else None,
            "recommended": self.recommended.as_dict() if self.recommended else None,
        }


def _find_selected(selected_model: str, models: Mapping[str, Dict[str, Any]]) -> Optional[Tuple[str, Dict[str, Any]]]:
    """Match the saved choice, which is a display name or a registry id, to a registered local model."""
    if selected_model in models:
        return selected_model, models[selected_model]
    for model_id, config in models.items():
        if config.get("display_name") == selected_model:
            return model_id, config
    return None


def _is_installed(model_id: str, installed_models: Mapping[str, Any]) -> bool:
    """Same provider and variant split the downloader uses to build its installed-models map."""
    provider, variant = model_id.split("-", 1) if "-" in model_id else (model_id, model_id)
    return variant in (installed_models.get(provider) or {}).get("variants", {})


def _choice(model_id: str, config: Dict[str, Any]) -> TranscriptionModelChoice:
    return TranscriptionModelChoice(model_id=model_id, display_name=str(config.get("display_name") or model_id), size=str(config.get("size") or ""))


def _installed_alternative(models: Mapping[str, Dict[str, Any]], installed_models: Mapping[str, Any], skip_model_id: Optional[str]) -> Optional[TranscriptionModelChoice]:
    """An installed local model to switch to, preferring the one the registry recommends for first-time setup."""
    candidates: List[Tuple[str, Dict[str, Any]]] = [(model_id, config) for model_id, config in models.items() if model_id != skip_model_id and _is_installed(model_id, installed_models)]
    if not candidates:
        return None
    candidates.sort(key=lambda item: item[1].get("recommended_for_onboarding") is not True)
    return _choice(*candidates[0])


def _recommended_download(models: Mapping[str, Dict[str, Any]]) -> Optional[TranscriptionModelChoice]:
    """The model the registry flags as the first-time recommendation, which is the smallest download that runs on any Mac. It may be the very model that is missing, in which case the advice is to download it."""
    for model_id, config in models.items():
        if config.get("recommended_for_onboarding") is True:
            return _choice(model_id, config)
    return None


def unavailable_transcription_message() -> str:
    """The plain message for a failed transcription when the saved model is not usable, or an empty string when it is usable or the check could not run.

    Callers use it after a failure to replace a raw error with the reason and a next step. It reads the saved choice and the installed-models map, loads no model, and never raises.
    """
    try:
        from api.core.models.preferences import Preferences
        from api.core.services.model_service import get_model_service

        preferences = Preferences.load()
        readiness = check_transcription_readiness(
            selected_model=preferences.models.transcription_model,
            use_api_models=preferences.models.use_api_transcription_models,
            installed_models=get_model_service().model_downloader.get_installed_models(),
        )
        return "" if readiness.ready else readiness.message
    except Exception:
        return ""


def check_transcription_readiness(*, selected_model: str, use_api_models: bool, installed_models: Mapping[str, Any]) -> TranscriptionReadiness:
    """Say whether speech can be transcribed with the saved model choice.

    ``installed_models`` is the map the model downloader builds, keyed by provider with a ``variants`` map under each. A cloud transcription model counts as ready here because it needs no download. Whether its API key works is a separate question this check does not answer.
    """
    selected = (selected_model or "").strip()
    if use_api_models and selected in get_cloud_transcription_models():
        return TranscriptionReadiness(True, READY, selected, "", None, None)

    models = get_transcription_models()
    found = _find_selected(selected, models)
    if found is not None and _is_installed(found[0], installed_models):
        return TranscriptionReadiness(True, READY, selected, "", None, None)

    selected_id = found[0] if found else None
    if found is not None:
        code = MODEL_NOT_INSTALLED
        message = _NOT_INSTALLED_MESSAGE.format(name=str(found[1].get("display_name") or found[0]))
    else:
        code = MODEL_NOT_REGISTERED
        message = _NOT_REGISTERED_MESSAGE

    alternative = _installed_alternative(models, installed_models, selected_id)
    recommended = None if alternative else _recommended_download(models)
    if alternative:
        message += _USE_INSTALLED_SUGGESTION.format(name=alternative.display_name)
    elif recommended:
        message += _DOWNLOAD_SUGGESTION.format(name=recommended.display_name, size=recommended.size or "small download")
    else:
        message += _NO_SUGGESTION
    return TranscriptionReadiness(False, code, selected, message, alternative, recommended)
