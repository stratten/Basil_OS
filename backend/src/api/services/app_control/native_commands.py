"""The closed list of things an agent can ask the Mac app to do, and the checks on what it may ask.

Each verb is defined here and again in the desktop host (desktop/src/main/backend/nativeCommandVerbs.ts). A test fails if the two lists differ. Verbs never take free-form text, file paths or commands, only a choice from a fixed list or, for open_task, one task id in a fixed safe shape.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Callable, Dict, Mapping, Tuple

# The Settings window's top-level tabs, as the Settings screen names them.
SETTINGS_TABS: Dict[str, str] = {
    "home": "Home",
    "hotkeys": "Hotkeys",
    "profile": "Profile",
    "memory-intelligence": "Personal Context",
    "writing-examples": "Writing Examples",
    "entity-types": "Entity Types",
    "models": "Models",
    "reasoning": "Automation & Agents",
    "transcription": "Transcription",
    "meetings": "Notetaker",
    "capture": "Capture",
    "connections": "Connections",
    "permissions": "Permissions",
    "phone-control": "Work from Anywhere",
    "account": "Account",
    "appearance": "Appearance & Format",
}


# The shape of a task id the Mac app will accept. The same pattern is in the Mac app's NativeCommandParser.
TASK_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$")


class NativeCommandError(ValueError):
    """The request is not an allowed verb with allowed parameters."""


@dataclass(frozen=True)
class NativeVerb:
    name: str
    description: str
    validate: Callable[[Mapping[str, Any]], Dict[str, Any]]


def _validate_open_settings(params: Mapping[str, Any]) -> Dict[str, Any]:
    unknown = set(params) - {"tab"}
    if unknown:
        raise NativeCommandError(f"open_settings takes only tab, not {sorted(unknown)}.")
    tab = params.get("tab")
    if tab is None or tab == "":
        return {}
    if not isinstance(tab, str) or tab not in SETTINGS_TABS:
        raise NativeCommandError(f"Unknown settings tab. Use one of: {', '.join(sorted(SETTINGS_TABS))}.")
    return {"tab": tab}


def _validate_open_task(params: Mapping[str, Any]) -> Dict[str, Any]:
    unknown = set(params) - {"task_id"}
    if unknown:
        raise NativeCommandError(f"open_task takes only task_id, not {sorted(unknown)}.")
    task_id = params.get("task_id")
    if not isinstance(task_id, str) or not TASK_ID_PATTERN.match(task_id):
        raise NativeCommandError("open_task needs the id of a task.")
    return {"task_id": task_id}


VERBS: Dict[str, NativeVerb] = {
    "open_settings": NativeVerb(
        name="open_settings",
        description="Bring the Settings window to the front, on a given tab when one is named.",
        validate=_validate_open_settings,
    ),
    "open_task": NativeVerb(
        name="open_task",
        description="Show an existing agent task in its window, or in the Board when the Board is the open surface.",
        validate=_validate_open_task,
    ),
}


def validate_native_command(verb: str, params: Mapping[str, Any] | None) -> Tuple[str, Dict[str, Any]]:
    """Return the verb and its cleaned parameters, or raise NativeCommandError."""
    definition = VERBS.get(verb)
    if definition is None:
        raise NativeCommandError(f"Unknown command {verb!r}. Use one of: {', '.join(sorted(VERBS))}.")
    return verb, definition.validate(dict(params or {}))
