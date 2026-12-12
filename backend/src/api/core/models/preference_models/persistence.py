"""Persistence helpers for the public Preferences model."""

import json
import logging
from pathlib import Path
from typing import Any, Type

from .defaults import (
    _get_anthropic_model_defaults,
    _get_gemini_model_defaults,
    _get_openai_model_defaults,
    _get_openai_transcription_model_defaults,
)
from .hotkeys import HotkeySettings
from .migrations import (
    _migrate_legacy_keys_for_team_identity_rename,
    _normalize_api_key_preference,
    migrate_assistant_output_paste_mode_in_data,
    migrate_legacy_transcription_model_in_data,
    migrate_retired_cloud_model_ids_in_data,
    migrate_zettel_source_catalog_in_data,
    normalize_auth_preference_in_data,
)
from api.core.utc_time import utc_now_naive

from .atomic_json_io import atomic_write_text
from .connection_cache import PREFERENCES_EXCLUDE, hydrate_connection_caches, write_connection_caches


def _remove_non_reasoning_model_entries(provider_models: dict) -> list:
    """Drop registry models that are not reasoning models (such as transcription) from a provider's reasoning preferences, returning the removed ids."""
    from ..models_registry import get_model

    removed = []
    for model_id in list(provider_models):
        config = get_model(model_id)
        if config is not None and "reasoning" not in config.get("capabilities", ["reasoning"]):
            del provider_models[model_id]
            removed.append(model_id)
    return removed


def initialize_default_hotkeys(preferences: Any, logger: logging.Logger) -> None:
    """Ensure hotkeys are populated with defaults if empty."""
    if not preferences.hotkeys:
        logger.info("🔑 HOTKEY INIT: Empty hotkeys detected, populating with defaults")
        default_hotkeys = HotkeySettings()
        for field in HotkeySettings.model_fields:
            preferences.hotkeys[field] = getattr(default_hotkeys, field)
        logger.info(f"🔑 HOTKEY INIT: Populated {len(preferences.hotkeys)} default hotkey bindings")


def load_preferences_model(
    preferences_cls: Type,
    settings_dir: Path,
    settings_file: Path,
    logger: logging.Logger,
):
    """Load preferences from file or return defaults. Ensures all hotkey fields are present."""
    try:
        # The file is read again on every call, so a call that finds nothing to change logs only the one summary line at the end. Lines that report a migration, a missing entry, or a save stay.
        settings_dir.mkdir(parents=True, exist_ok=True)
        if settings_file.exists():
            data = json.loads(settings_file.read_text())

            # Team identity rename on-read migration. Old preference files
            # written before the rename use the legacy key names; map them
            # to the new durable capability names in-place so model_validate
            # sees the new shape and existing user customizations survive.
            # Idempotent: if the new name is already present, the legacy
            # entry is dropped without overwriting.
            _migrate_legacy_keys_for_team_identity_rename(data)
            migrate_assistant_output_paste_mode_in_data(data)
            normalize_auth_preference_in_data(data)
            zettel_catalog_updated = migrate_zettel_source_catalog_in_data(data)
            retired_models_migrated = migrate_retired_cloud_model_ids_in_data(data)
            retired_models_migrated = migrate_legacy_transcription_model_in_data(data) or retired_models_migrated
            models_data = data.get("models")
            vision_model_migrated = (
                isinstance(models_data, dict)
                and models_data.get("vision_model") == "vikhyatk/moondream2"
            )
            if vision_model_migrated:
                models_data["vision_model"] = ""
                logger.info("🤖 VISION MODEL MIGRATE: Cleared obsolete Moondream default")

            if 'hotkeys' not in data:
                logger.info("🔑 HOTKEY LOAD: No hotkeys section found in preferences file")

            preferences = preferences_cls.model_validate(data)

            # The cached data of each MCP connection lives in its own file; the record is filled from it. Inline data from an older preferences file is moved out by one save.
            if hydrate_connection_caches(preferences, settings_dir, logger):
                _back_up_before_connection_cache_split(settings_file, logger)
                logger.info("💾 CONNECTION CACHE SPLIT: Moving cached MCP server data out of preferences.json")
                save_preferences_model(preferences, settings_dir, settings_file, logger)

            if zettel_catalog_updated:
                logger.info("💾 ZETTEL SAVE: Saving preferences with updated source catalog")
                preferences.save()

            # Ensure all hotkey fields are present (dict key check)
            default_hotkeys = HotkeySettings()
            hotkeys_updated = False
            missing_hotkeys = []
            for field in HotkeySettings.model_fields:
                if field not in preferences.hotkeys:
                    preferences.hotkeys[field] = getattr(default_hotkeys, field)
                    hotkeys_updated = True
                    missing_hotkeys.append(field)
                    logger.debug(f"🔑 Added missing hotkey: {field}")

            if missing_hotkeys:
                logger.info(f"🔑 HOTKEY POPULATE: Added {len(missing_hotkeys)} missing hotkeys: {missing_hotkeys}")

            # If we added any hotkeys, save the updated preferences
            if hotkeys_updated:
                logger.info("💾 HOTKEY SAVE: Saving preferences with populated hotkey defaults")
                preferences.save()
                logger.info("✅ HOTKEY SAVE: Successfully saved preferences with hotkey defaults")

            # Ensure all model fields are present (for API models).
            # Uses helper functions that merge registry + legacy defaults.
            models_updated = vision_model_migrated or retired_models_migrated
            missing_anthropic_models = []
            missing_openai_models = []
            missing_gemini_models = []

            # Get merged defaults (registry overrides legacy).
            anthropic_defaults = _get_anthropic_model_defaults()
            openai_defaults = _get_openai_model_defaults()
            gemini_defaults = _get_gemini_model_defaults()

            # Check for missing Anthropic models.
            for model_id, default_enabled in anthropic_defaults.items():
                if model_id not in preferences.models.anthropic_models:
                    preferences.models.anthropic_models[model_id] = default_enabled
                    models_updated = True
                    missing_anthropic_models.append(model_id)
                    logger.debug(f"🤖 Added missing Anthropic model: {model_id}")

            # Check for missing OpenAI models.
            for model_id, default_enabled in openai_defaults.items():
                if model_id not in preferences.models.openai_models:
                    preferences.models.openai_models[model_id] = default_enabled
                    models_updated = True
                    missing_openai_models.append(model_id)
                    logger.debug(f"🤖 Added missing OpenAI model: {model_id}")

            # Check for missing Gemini models.
            for model_id, default_enabled in gemini_defaults.items():
                if model_id not in preferences.models.gemini_models:
                    preferences.models.gemini_models[model_id] = default_enabled
                    models_updated = True
                    missing_gemini_models.append(model_id)
                    logger.debug(f"🤖 Added missing Gemini model: {model_id}")

            # Earlier versions seeded these dicts with every registry model for the provider, including cloud transcription models that belong in openai_transcription_models.
            for provider_label, provider_models in (
                ("Anthropic", preferences.models.anthropic_models),
                ("OpenAI", preferences.models.openai_models),
                ("Gemini", preferences.models.gemini_models),
            ):
                removed_models = _remove_non_reasoning_model_entries(provider_models)
                if removed_models:
                    models_updated = True
                    logger.info(f"🤖 MODEL CLEANUP: Removed {len(removed_models)} non-reasoning {provider_label} entries: {removed_models}")

            if missing_anthropic_models:
                logger.info(f"🤖 MODEL POPULATE: Added {len(missing_anthropic_models)} missing Anthropic models: {missing_anthropic_models}")

            if missing_openai_models:
                logger.info(f"🤖 MODEL POPULATE: Added {len(missing_openai_models)} missing OpenAI models: {missing_openai_models}")

            if missing_gemini_models:
                logger.info(f"🤖 MODEL POPULATE: Added {len(missing_gemini_models)} missing Gemini models: {missing_gemini_models}")

            # Check for missing OpenAI transcription API models.
            missing_openai_transcription_models = []
            openai_transcription_defaults = _get_openai_transcription_model_defaults()
            for model_id, default_enabled in openai_transcription_defaults.items():
                if model_id not in preferences.models.openai_transcription_models:
                    preferences.models.openai_transcription_models[model_id] = default_enabled
                    models_updated = True
                    missing_openai_transcription_models.append(model_id)
                    logger.debug(f"🤖 Added missing OpenAI transcription model: {model_id}")

            if missing_openai_transcription_models:
                logger.info(f"🤖 MODEL POPULATE: Added {len(missing_openai_transcription_models)} missing OpenAI transcription models: {missing_openai_transcription_models}")

            # If we added any models, save the updated preferences.
            if models_updated:
                logger.info("💾 MODEL SAVE: Saving preferences with populated model defaults")
                preferences.save()
                logger.info("✅ MODEL SAVE: Successfully saved preferences with model defaults")

            logger.debug(f"📂 Loaded preferences from {settings_file} ({len(preferences.hotkeys)} hotkey bindings)")
            return preferences
        logger.info("ℹ️ No existing preferences found, using defaults")
        new_prefs = preferences_cls()
        logger.info(f"🔑 NEW PREFS: Created new preferences with {len(new_prefs.hotkeys)} hotkey bindings")
        return new_prefs
    except Exception as e:
        logger.error(f"❌ Error loading preferences: {e}", exc_info=True)
        _preserve_unreadable_preferences_file(settings_file, logger)
        fallback_prefs = preferences_cls()
        logger.info(f"🔑 FALLBACK: Created fallback preferences with {len(fallback_prefs.hotkeys)} hotkey bindings")
        return fallback_prefs


def _back_up_before_connection_cache_split(settings_file: Path, logger: logging.Logger) -> None:
    """Keep one copy of the preferences file as it was before the cached MCP data was split out of it. Never overwrites an existing backup."""
    backup_path = settings_file.with_name(f"{settings_file.name}.pre-connection-cache-split.bak")
    if backup_path.exists() or not settings_file.exists():
        return
    try:
        backup_path.write_bytes(settings_file.read_bytes())
        logger.info(f"🗂️ Kept the pre-split preferences file at {backup_path}")
    except Exception as backup_error:
        logger.error(f"❌ Could not keep the pre-split preferences file: {backup_error}", exc_info=True)


def _preserve_unreadable_preferences_file(settings_file: Path, logger: logging.Logger) -> None:
    """Back up a preferences file that failed to load instead of letting the
    in-memory fallback silently overwrite it on the next save.

    Without this, a single transient read/parse failure (for example a
    backend crash mid-write truncating the JSON, or one malformed field)
    causes ``load_preferences_model`` to return brand-new defaults; the very
    next unrelated settings write then persists those defaults over the
    original file, permanently losing every previously-saved preference
    (this is how a set of registered remote MCP connections disappeared in
    practice). Preserving the original bytes under a timestamped ``.bak``
    sibling makes a load failure recoverable instead of silently
    destructive, without changing the fallback-to-defaults behavior itself.
    """
    if not settings_file.exists():
        return
    timestamp = utc_now_naive().strftime("%Y%m%dT%H%M%SZ")
    backup_path = settings_file.with_name(f"{settings_file.name}.unreadable-{timestamp}.bak")
    try:
        backup_path.write_bytes(settings_file.read_bytes())
        logger.error(f"🛑 Preserved unreadable preferences file at {backup_path} before falling back to defaults")
    except Exception as backup_error:
        logger.error(
            f"❌ Could not preserve unreadable preferences file {settings_file}: {backup_error}",
            exc_info=True,
        )


def save_preferences_model(preferences: Any, settings_dir: Path, settings_file: Path, logger: logging.Logger) -> None:
    """Save preferences to file."""
    try:
        logger.debug(f"💾 Saving preferences to {settings_file}")
        settings_dir.mkdir(parents=True, exist_ok=True)
        preferences.auth.api_key_preference = _normalize_api_key_preference(preferences.auth.api_key_preference)

        # Convert to JSON, leaving out the cached MCP server data, which is kept in one file per connection (see connection_cache.py). Only the size is logged: the file is saved again on every widget move or resize, so logging the content would fill the log.
        json_data = preferences.model_dump_json(exclude=PREFERENCES_EXCLUDE)
        logger.debug(f"📄 Preferences data to save: {len(json_data.encode('utf-8'))} bytes")

        # Cache files first: if the process stops between the two writes, the old preferences.json still carries the inline cache data and loads correctly.
        write_connection_caches(preferences, settings_dir, logger)
        # Replace the file atomically so a concurrent load never reads a half-written file.
        atomic_write_text(settings_file, json_data)
        logger.info("✅ Successfully saved preferences to file")
    except Exception as e:
        logger.error(f"❌ Error saving preferences: {e}", exc_info=True)
        raise
