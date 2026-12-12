"""Shared preference persistence helpers.

API key lookups live in ``config.api_keys`` (OS-native credential store);
this module no longer reads or writes plaintext key material.
"""

import threading
from pathlib import Path
from typing import Callable, TypeVar

from api.core.logging.api_logger import api_logger
from api.core.models.preferences import Preferences

SETTINGS_DIR = Path.home() / ".config" / "basil"
SETTINGS_FILE = SETTINGS_DIR / "preferences.json"

_ResultType = TypeVar("_ResultType")

# Serializes update_preferences callers. A plain Lock, not an RLock: the mutator must be synchronous, so the lock is never held across an await.
_preferences_update_lock = threading.Lock()


def load_preferences() -> Preferences:
    """Load preferences from file or return defaults."""
    try:
        # Use the new consolidated Preferences.load() method which handles migration
        return Preferences.load()
    except Exception as e:
        api_logger.error(f"❌ Error loading preferences: {e}", exc_info=True)
        return Preferences()


def save_preferences(preferences: Preferences) -> None:
    """Save preferences to file."""
    try:
        # Use the new consolidated Preferences.save() method
        preferences.save()
        api_logger.info("✅ Successfully saved preferences to file")
    except Exception as e:
        api_logger.error(f"❌ Error saving preferences: {e}", exc_info=True)
        raise


def update_preferences(mutator: Callable[[Preferences], _ResultType]) -> _ResultType:
    """Load the current preferences, let the mutator change them, and save, as one step no other update_preferences caller can interleave with.

    The mutator is a plain synchronous function that receives the freshly loaded Preferences and edits only the fields it owns. If it raises, nothing is saved and the exception propagates. The value it returns is returned to the caller. Other code that loads and saves preferences without this helper is not blocked by the lock; moving those callers here is a later phase.
    """
    with _preferences_update_lock:
        preferences = load_preferences()
        result = mutator(preferences)
        save_preferences(preferences)
        return result
