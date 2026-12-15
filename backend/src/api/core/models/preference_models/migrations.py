"""Preference migrations and legacy value normalization."""

import logging
from typing import Any

logger = logging.getLogger(__name__)

_ZETTEL_SOURCE_ADDITIONS_BY_CATALOG_VERSION = {
    1: ("meeting",),
}


# Mapping of legacy preference key -> new preference key, per JSON path.
# Tuples are (parent_section, legacy_name, new_name); a None parent means
# the key lives directly on the top-level Preferences object. Used by
# ``_migrate_legacy_keys_for_team_identity_rename``.
_TEAM_IDENTITY_RENAME_KEY_MIGRATIONS = [
    # Legacy suggestion keys.
    ("ui", "suggestion_widget_position", "assistant_session_widget_position"),
    ("ui", "suggestion_widget_size", "assistant_session_widget_size"),
    ("models", "close_suggestion_on_insert", "close_assistant_session_on_insert"),
    ("models", "auto_paste_suggestion", "auto_paste_assistant_output"),
    ("hotkeys", "insert_suggestion", "insert_assistant_output"),
    ("hotkeys", "minion", "agent_task"),
    (None, "minion", "agent_task"),
]


def _migrate_legacy_keys_for_team_identity_rename(data: dict) -> None:
    """Rewrite legacy preference keys to durable names in-place.

    Idempotent: if the new key already exists in a section, the legacy
    entry is dropped without overwriting (the user has presumably already
    written via the new name). If only the legacy key exists, it is
    moved to the new name. Missing sections are silently skipped.
    """
    migrated = []
    for section, legacy_name, new_name in _TEAM_IDENTITY_RENAME_KEY_MIGRATIONS:
        section_data = data if section is None else data.get(section)
        if not isinstance(section_data, dict):
            continue
        if legacy_name not in section_data:
            continue
        if new_name in section_data:
            section_data.pop(legacy_name, None)
            key_path = legacy_name if section is None else f"{section}.{legacy_name}"
            migrated.append(f"{key_path} (dropped; new key already set)")
            continue
        section_data[new_name] = section_data.pop(legacy_name)
        old_path = legacy_name if section is None else f"{section}.{legacy_name}"
        new_path = new_name if section is None else f"{section}.{new_name}"
        migrated.append(f"{old_path} -> {new_path}")

    if migrated:
        logger.info(
            f"📦 Team identity rename: migrated {len(migrated)} legacy preference keys: {migrated}"
        )


def migrate_assistant_output_paste_mode_in_data(data: dict) -> None:
    """Replace the legacy ``models.auto_paste_assistant_output`` boolean with ``models.assistant_output_paste_mode``.

    False maps to "never"; True (and any other legacy value) maps to "always". When the new key is already present the legacy key is dropped without overwriting it. Must run after ``_migrate_legacy_keys_for_team_identity_rename`` so the older ``auto_paste_suggestion`` name has already been renamed.
    """
    models = data.get("models")
    if not isinstance(models, dict) or "auto_paste_assistant_output" not in models:
        return
    legacy_value = models.pop("auto_paste_assistant_output")
    if "assistant_output_paste_mode" in models:
        return
    models["assistant_output_paste_mode"] = "never" if legacy_value is False else "always"
    logger.info(
        f"📦 Migrated models.auto_paste_assistant_output={legacy_value!r} -> "
        f"assistant_output_paste_mode={models['assistant_output_paste_mode']}"
    )


def normalize_auth_preference_in_data(data: dict) -> None:
    """Normalize legacy auth api-key preference aliases in raw preference data."""
    from .execution_and_connections import APIKeyPreference

    auth_settings = data.get("auth")
    if isinstance(auth_settings, dict):
        legacy_preference = auth_settings.get("api_key_preference")
        if legacy_preference in {APIKeyPreference.APP_KEYS.value, APIKeyPreference.TRIAL.value}:
            auth_settings["api_key_preference"] = APIKeyPreference.BASIL_CLOUD.value
            logger.info(
                "🔐 Migrated legacy auth api_key_preference "
                f"{legacy_preference} → {APIKeyPreference.BASIL_CLOUD.value}"
            )


def migrate_zettel_source_catalog_in_data(data: dict) -> bool:
    """Enable newly introduced default zettel sources exactly once.

    ``enabled_sources`` is an explicit user preference, so simply filling a
    missing source on every load would make it impossible to turn that source
    off. The persisted catalog version separates an older file that predates a
    source from a current file where the user deliberately disabled it.
    """
    from .execution_and_connections import ZETTEL_SOURCE_CATALOG_VERSION

    zettel = data.get("zettel")
    if not isinstance(zettel, dict):
        return False

    try:
        current_version = int(zettel.get("source_catalog_version", 0))
    except (TypeError, ValueError):
        current_version = 0
    if current_version >= ZETTEL_SOURCE_CATALOG_VERSION:
        return False

    enabled_sources = zettel.get("enabled_sources")
    if isinstance(enabled_sources, list):
        additions = [
            source
            for version in range(current_version + 1, ZETTEL_SOURCE_CATALOG_VERSION + 1)
            for source in _ZETTEL_SOURCE_ADDITIONS_BY_CATALOG_VERSION.get(version, ())
        ]
        zettel["enabled_sources"] = [
            *enabled_sources,
            *(
                source
                for source in additions
                if source not in enabled_sources
            ),
        ]
    zettel["source_catalog_version"] = ZETTEL_SOURCE_CATALOG_VERSION
    logger.info(
        "Migrated zettel source catalog to version %s",
        ZETTEL_SOURCE_CATALOG_VERSION,
    )
    return True


# Models removed from the registry because their provider or OpenRouter retires them (OpenAI 2026-10-23 and 2027-01-14, Anthropic 2026-11-30, Gemini 2.5 on OpenRouter 2026-10-20, Gemini 4 Argon by Google 2026-12-15), mapped to the model a saved preference should use instead. Targets follow each provider's published replacement, except that the GPT-4o Mini and GPT-4.1 Mini family moves to GPT-5.4 Mini by owner decision. The Opus generations before 5.5, GPT-5.2, GPT-5.2 Pro, and the Gemini 3.5 and 3.7 Flash aliases were removed by owner decision, with the replacement named in the registry. No target is itself scheduled for shutdown. The dated GPT-4o snapshots were never registry entries but can be saved by hand or through a custom setup.
RETIRED_CLOUD_MODEL_REPLACEMENTS = {
    # OpenAI, retired on 2027-01-14.
    "gpt-4o-mini": "gpt-5.4-mini",
    "gpt-4o-mini-2024-07-18": "gpt-5.4-mini",
    "gpt-4.1-mini": "gpt-5.4-mini",
    "gpt-4.1-mini-2025-04-14": "gpt-5.4-mini",
    "gpt-4o": "gpt-6-luna",
    "gpt-4o-2024-05-13": "gpt-6-luna",
    "gpt-4o-2024-08-06": "gpt-6-luna",
    "gpt-4o-2024-11-20": "gpt-6-luna",
    "gpt-4.1": "gpt-6-luna",
    "gpt-4.1-2025-04-14": "gpt-6-luna",
    # OpenAI, retired on 2026-10-23.
    "o1": "gpt-5.6-sol",
    "o3-mini": "gpt-5.6-sol",
    "o4-mini": "gpt-5.6-terra",
    "gpt-4.1-nano": "gpt-5.6-luna",
    "gpt-4-turbo": "gpt-5.6-sol",
    # Google, expired on OpenRouter 2026-10-20 or never a valid id.
    "gemini-2.5-pro": "gemini-3.1-pro-preview",
    "gemini-2.5-flash": "gemini-3.8-flash",
    "gemini-3-flash": "gemini-3.8-flash",
    # Anthropic, retired on 2026-11-30.
    "claude-sonnet-4-5-20250929": "claude-sonnet-5-5",
    # Anthropic Opus generations before 5.5, Sonnet 4.6, Sonnet 5, and Fable 5, removed by owner decision, and Haiku 4.5, whose earliest retirement date has passed.
    "claude-opus-4-5-20251101": "claude-opus-5-5",
    "claude-opus-4-6": "claude-opus-5-5",
    "claude-opus-4-7": "claude-opus-5-5",
    "claude-opus-4-8": "claude-opus-5-5",
    "claude-opus-5": "claude-opus-5-5",
    "claude-haiku-4-5-20251001": "claude-haiku-5-5",
    "claude-sonnet-4-6": "claude-sonnet-5-5",
    "claude-sonnet-5": "claude-sonnet-5-5",
    "claude-fable-5": "claude-fable-5-1",
    # OpenAI GPT-5.2 and GPT-5.5 families, removed by owner decision.
    "gpt-5.5": "gpt-5.6-terra",
    "gpt-5.5-pro": "gpt-5.6-sol",
    "gpt-5.2": "gpt-5.6-terra",
    "gpt-5.2-pro": "gpt-5.6-sol",
    # Google aliases that now route to newer Flash models, and Flash-Lite 3.1, which Google shuts down on 2027-05-07.
    "gemini-3.5-flash": "gemini-3.6-flash",
    "gemini-3.7-flash": "gemini-3.8-flash",
    "gemini-3.1-flash-lite": "gemini-3.5-flash-lite",
    "gemini-4-argon": "gemini-4-neon",
}

# Local models removed from the registry, mapped to the model a saved preference should use instead. Both the registry's dash-form id and the slash-form id that preferences also store are listed, and a slash-form value maps to a slash-form replacement. SOLAR was removed outright, so it moves to the current onboarding default. Mistral Nemo Base and Mistral 7B v0.3 moved to the current Mistral instruct model. The Qwen2.5-VL vision fallbacks moved to the Qwen3-VL model of comparable size.
RETIRED_LOCAL_MODEL_REPLACEMENTS = {
    "Solar-solar": "Qwen-qwen35-9b-q4km",
    "solar/solar": "qwen/qwen35-9b-q4km",
    "upstage/SOLAR-10.7B-Instruct-v1.0": "Qwen-qwen35-9b-q4km",
    "Mistral-mistral-nemo": "Mistral-ministral3-8b-instruct-q4km",
    "mistral/mistral-nemo": "mistral/ministral3-8b-instruct-q4km",
    "Mistral-mistral-7b-v03": "Mistral-ministral3-8b-instruct-q4km",
    "mistral/mistral-7b-v03": "mistral/ministral3-8b-instruct-q4km",
    "Qwen-qwen25vl-3b-instruct-q4km": "Qwen-qwen3vl-4b-instruct-q4km",
    "qwen/qwen25vl-3b-instruct-q4km": "qwen/qwen3vl-4b-instruct-q4km",
    "Qwen-qwen25vl-7b-instruct-q4k": "Qwen-qwen3vl-8b-instruct-q4km",
    "qwen/qwen25vl-7b-instruct-q4k": "qwen/qwen3vl-8b-instruct-q4km",
    "Qwen-qwen25vl-32b-instruct-q4km": "Qwen-qwen3vl-32b-instruct-q4km",
    "qwen/qwen25vl-32b-instruct-q4km": "qwen/qwen3vl-32b-instruct-q4km",
}

# Provider enablement maps in the raw preference JSON, keyed by registry model id.
_PROVIDER_ENABLEMENT_FIELDS = ("anthropic_models", "openai_models", "gemini_models")

# (section, field) pairs in the raw preference JSON that hold a registry model id and are read by background services that have no fallback for an unknown id.
_MODEL_ID_PREFERENCE_FIELDS = (
    ("models", "reasoning_model"),
    ("models", "reasoning_fallback_model_id"),
    ("models", "language_model"),
    ("models", "local_vision_model_id"),
    ("models", "vision_model"),
    ("activity_capture", "processing_model"),
    ("ambient_suggestions", "evaluation_model"),
    ("memory_intelligence", "memory_processing_model"),
    ("memory_intelligence", "skill_processing_model"),
    ("zettel", "narrative_model"),
)


def migrate_retired_cloud_model_ids_in_data(data: dict) -> bool:
    """Replace saved references to retired cloud models with their registry replacements, in place.

    Returns True when anything changed so the caller can persist the file. Only exact matches are rewritten, so a custom or local model id is never touched, and running it again changes nothing.
    """
    migrated = []
    for section, field in _MODEL_ID_PREFERENCE_FIELDS:
        section_data = data.get(section)
        if not isinstance(section_data, dict):
            continue
        current = section_data.get(field)
        if not isinstance(current, str):
            continue
        replacement = RETIRED_CLOUD_MODEL_REPLACEMENTS.get(current) or RETIRED_LOCAL_MODEL_REPLACEMENTS.get(current)
        if replacement is None:
            continue
        section_data[field] = replacement
        migrated.append(f"{section}.{field}: {current} -> {replacement}")

    models_data = data.get("models")
    if isinstance(models_data, dict):
        for field in _PROVIDER_ENABLEMENT_FIELDS:
            enablement = models_data.get(field)
            if not isinstance(enablement, dict):
                continue
            for retired_id in [model_id for model_id in enablement if model_id in RETIRED_CLOUD_MODEL_REPLACEMENTS]:
                replacement = RETIRED_CLOUD_MODEL_REPLACEMENTS[retired_id]
                # A model the user had enabled stays selectable through its replacement; the retired entry is dropped.
                if enablement.pop(retired_id) is True:
                    enablement[replacement] = True
                migrated.append(f"models.{field}: {retired_id} -> {replacement}")

    if migrated:
        logger.info(f"📦 Retired cloud models: migrated {len(migrated)} saved model preferences: {migrated}")
    return bool(migrated)


# The two saved fields that can hold the retired "base" default: the model Basil transcribes with, and the choice the live transcription settings carry.
_LEGACY_TRANSCRIPTION_MODEL_FIELDS = (("models", "transcription_model"), ("transcription", "selected_model"))


def migrate_legacy_transcription_model_in_data(data: dict) -> bool:
    """Replace the retired shorthand transcription default "base" with a model the Settings picker and the transcription services can resolve, in place.

    "base" is not a registry id or display name, so Settings listed it as unavailable and the local loader could not resolve it. The rewrite covers `models.transcription_model` and `transcription.selected_model`. A machine that already has Whisper Base installed keeps using it as "Whisper Base". Any other machine gets the starter model the first-run download installs. Returns True when anything changed so the caller can persist the file. Only the exact legacy values "base" and an empty string are rewritten, so a real selection is never touched, and running it again changes nothing.
    """
    stale_fields = []
    for section, field in _LEGACY_TRANSCRIPTION_MODEL_FIELDS:
        section_data = data.get(section)
        if not isinstance(section_data, dict):
            continue
        current = section_data.get(field)
        if isinstance(current, str) and current.strip() in ("base", ""):
            stale_fields.append((section, section_data, field, current))
    if not stale_fields:
        return False

    from .defaults import LEGACY_BASE_TRANSCRIPTION_MODEL_NAME, _get_default_transcription_model_name

    replacement = _get_default_transcription_model_name()
    try:
        from api.settings import get_models_dir

        base_dir = get_models_dir() / "whisper-base"
        if any((base_dir / marker).exists() for marker in ("config.json", ".downloaded")):
            replacement = LEGACY_BASE_TRANSCRIPTION_MODEL_NAME
    except Exception as exc:
        logger.debug(f"Could not check for an installed Whisper Base model: {exc}")

    for section, section_data, field, current in stale_fields:
        section_data[field] = replacement
        logger.info(f"📦 Transcription default: migrated {section}.{field} {current!r} -> {replacement!r}")
    return True


def _normalize_api_key_preference(value: Any):
    """Collapse legacy cloud preference values into the canonical Basil Cloud mode."""
    from .execution_and_connections import APIKeyPreference

    preference = value if isinstance(value, APIKeyPreference) else APIKeyPreference(value)
    if preference in {APIKeyPreference.APP_KEYS, APIKeyPreference.TRIAL}:
        return APIKeyPreference.BASIL_CLOUD
    return preference
