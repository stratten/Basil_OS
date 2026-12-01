"""Filesystem locations for Voice Mode. Nothing here creates a directory unless asked."""

from __future__ import annotations

from pathlib import Path

from api.settings import get_models_dir, get_settings


def voice_data_dir(create: bool = False) -> Path:
    """Return the directory that holds settings, state, speaker profile, and the shadow log."""
    path = Path(get_settings().data_dir).expanduser() / "voice_mode"
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


def voice_pack_dir(create: bool = False) -> Path:
    """Return the directory that holds the downloaded voice pack (Kokoro and speaker model)."""
    path = get_models_dir() / "voice"
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


def settings_path() -> Path:
    return voice_data_dir() / "settings.json"


def state_path() -> Path:
    return voice_data_dir() / "state.json"


def speaker_profile_path() -> Path:
    return voice_data_dir() / "speaker_profile.json"


def shadow_log_path() -> Path:
    return voice_data_dir() / "shadow_log.jsonl"


def kokoro_dir() -> Path:
    return voice_pack_dir() / "kokoro"


def speaker_model_path() -> Path:
    return voice_pack_dir() / "speaker" / "voxceleb_resnet34_LM.onnx"


def pack_manifest_path() -> Path:
    return voice_pack_dir() / "pack_manifest.json"
