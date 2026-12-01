"""A stand-in for the settings engine so the replay measures the model's choices without touching real preferences."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any, Optional

ENTRIES = {
    "appearance.text_size": SimpleNamespace(key="appearance.text_size", label="Text size", description="How large text is across Basil.", tier="cosmetic", where_in_settings="Settings, Appearance", current="medium", allowed=["small", "medium", "large"]),
    "appearance.primary_color": SimpleNamespace(key="appearance.primary_color", label="Primary color", description="The main accent color, as a hex color such as #FF69B4.", tier="cosmetic", where_in_settings="Settings, Appearance", current="#1D4ED8", allowed=[]),
    "privacy.keep_screen_history": SimpleNamespace(key="privacy.keep_screen_history", label="Keep screen history", description="Whether Basil keeps what was on your screen.", tier="privacy", where_in_settings="Settings, Privacy", current=True, allowed=[]),
}


def _describe(entry: Any) -> dict:
    described = {"key": entry.key, "label": entry.label, "description": entry.description, "tier": entry.tier, "changeable": True, "where_in_settings": entry.where_in_settings, "current": entry.current}
    if entry.allowed:
        described["allowed"] = list(entry.allowed)
    return described


class FakeSettingsEngine:
    def __init__(self) -> None:
        self.registry = SimpleNamespace(get=lambda key: ENTRIES.get(key))
        self.journal = SimpleNamespace(get=lambda _change_id: None, latest_undoable=lambda: None)
        self.applied: list[dict] = []

    def list_entries(self, query: str = "", limit: int = 40) -> dict:
        words = [word for word in query.lower().split() if word]
        shown = [entry for entry in ENTRIES.values() if not words or any(word in f"{entry.key} {entry.label} {entry.description}".lower() for word in words)]
        return {"ok": True, "count": len(shown), "settings": [_describe(entry) for entry in shown]}

    def get_entries(self, keys: list[str]) -> dict:
        known = [ENTRIES[key] for key in keys if key in ENTRIES]
        return {"ok": len(known) == len(keys), "settings": [_describe(entry) for entry in known]}

    async def apply(self, requested: list[dict], reason: str, agent_task_id: Optional[str], websocket_manager: Any) -> dict:
        self.applied.extend(requested)
        return {"ok": True, "applied": True, "changes": [{"key": item["key"], "value": item["value"]} for item in requested]}

    async def undo(self, change_id: Optional[str] = None) -> dict:
        return {"ok": False, "error": "There is no change to undo."}
