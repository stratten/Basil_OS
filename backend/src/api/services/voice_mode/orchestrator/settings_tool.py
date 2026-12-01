"""The orchestrator's settings tool: look up Basil's settings and change the cosmetic ones by voice. Anything that needs an approval stays with the on-screen Settings window, because a spoken turn must never wait on, or create, an approval prompt."""

from __future__ import annotations

import logging
import re
from typing import Any, List, Literal, Optional, Sequence

from langchain_core.tools import StructuredTool
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .tools import ToolHooks, TurnState, _as_list, _json

logger = logging.getLogger(__name__)

VOICE_CHANGEABLE_TIER = "cosmetic"
RECENT_TURNS_CONSIDERED = 2

SETTINGS_CUES = re.compile(
    r"\b(settings?|preferences?|appearance|theme|dark mode|light mode|colors?|fonts?|text size|bigger|smaller|larger|contrast|accent|"
    r"turn (?:on|off)|enable|disable|undo that|change it back|revert)\b",
    re.IGNORECASE,
)


def looks_like_settings_request(utterance: str, earlier_utterances: Sequence[str] = ()) -> bool:
    """Whether this turn, or one of the last couple before it, sounds like a request about Basil's settings. A follow-up such as "a bit more" keeps the tool for a turn or two."""
    recent = list(earlier_utterances)[-RECENT_TURNS_CONSIDERED:]
    return any(SETTINGS_CUES.search(text or "") for text in [*recent, utterance])


class SettingChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str = Field(min_length=1, max_length=120, description="A setting key from list, such as appearance.primary_color.")
    value: Any = Field(description="The new value: a hex color string, a number, a true or false, or one of the allowed words.")


class VoiceSettingsInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["list", "get", "set", "undo"] = Field(description="list finds settings, get reads exact keys, set changes cosmetic settings, undo reverses the latest cosmetic change.")
    query: Optional[str] = Field(default=None, max_length=120, description="For list: words to search for, such as color or text size.")
    keys: Optional[List[str]] = Field(default=None, max_length=12, description="For get: the setting keys to read.")
    changes: Optional[List[SettingChange]] = Field(default=None, max_length=12, description="For set: the changes to make together, as a list of key and value items.")
    change_id: Optional[str] = Field(default=None, max_length=80, description="For undo: a specific earlier change. Omit to undo the latest.")

    @field_validator("keys", "changes", mode="before")
    @classmethod
    def _accept_text_lists(cls, value: Any) -> Any:
        return _as_list(value)


def _engine(hooks: ToolHooks) -> Any:
    if hooks.settings_engine is not None:
        return hooks.settings_engine()
    from api.services.app_control.engine import get_app_control_engine

    return get_app_control_engine()


def _needs_approval(entry: Any) -> bool:
    return str(getattr(entry.tier, "value", entry.tier)) != VOICE_CHANGEABLE_TIER


def _refusal(entry: Any) -> str:
    return _json(
        {
            "ok": False,
            "refused": True,
            "error": (
                f"{entry.label} is not a setting voice can change, because changing it needs the user's approval on screen and voice never asks for approvals. "
                f"Tell the user, and offer to open Settings: it is in {entry.where_in_settings}. Use show with surface settings if they say yes."
            ),
        }
    )


def create_settings_tool(hooks: ToolHooks, turn: TurnState) -> StructuredTool:
    async def app_settings(
        action: str,
        query: Optional[str] = None,
        keys: Optional[List[str]] = None,
        changes: Optional[List[Any]] = None,
        change_id: Optional[str] = None,
    ) -> str:
        try:
            engine = _engine(hooks)
            if action == "list":
                return _json(engine.list_entries(query or ""))
            if action == "get":
                if not keys:
                    return _json({"ok": False, "error": "get needs keys. Use list to find them."})
                return _json(engine.get_entries(list(keys)))
            if action == "set":
                requested = [item.model_dump() if isinstance(item, BaseModel) else item for item in (changes or [])]
                for item in requested:
                    entry = engine.registry.get(item.get("key", "")) if isinstance(item, dict) else None
                    if entry is None:
                        # A key the model made up. Nothing is changed, and it is told to look the real one up, as a person would check before changing something.
                        return _json({"ok": False, "error": f"No setting has the key {item.get('key', '') if isinstance(item, dict) else item!r}. Call app_settings with action list and a query to find the real key, then set it."})
                    if _needs_approval(entry):
                        return _refusal(entry)
                outcome = await engine.apply(requested, reason="The user asked for this by voice.", agent_task_id=None, websocket_manager=None)
                if isinstance(outcome, dict) and outcome.get("applied"):
                    turn.actions.append({"kind": "changed_settings", "keys": [change.get("key") for change in outcome.get("changes", [])]})
                return _json(outcome)
            if action == "undo":
                record = engine.journal.get(change_id) if change_id else engine.journal.latest_undoable()
                if record is None:
                    return _json({"ok": False, "error": "There is no change to undo."})
                for change in record.get("changes") or []:
                    entry = engine.registry.get(change.get("key", ""))
                    if entry is not None and _needs_approval(entry):
                        return _refusal(entry)
                outcome = await engine.undo(change_id)
                if isinstance(outcome, dict) and outcome.get("ok"):
                    turn.actions.append({"kind": "undid_settings_change"})
                return _json(outcome)
        except Exception as exc:
            logger.warning("Voice orchestrator settings request failed: %s", exc, exc_info=True)
            return _json({"ok": False, "error": "The settings request failed, and nothing is known to have changed. Tell the user."})
        return _json({"ok": False, "error": "Unknown action. Use list, get, set or undo."})

    return StructuredTool.from_function(
        coroutine=app_settings,
        name="app_settings",
        description=(
            "Look up Basil's own settings and change how it looks, such as colors, text size and font. Call list first to learn the exact keys and allowed values; colors are hex such as #FF69B4. "
            "Only look-and-feel settings can be changed by voice; for any other setting, offer to open Settings. undo reverses the latest look-and-feel change. Tell the user exactly what changed."
        ),
        args_schema=VoiceSettingsInput,
    )
