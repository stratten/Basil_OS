"""How much the agent should do on its own, as the user set it.

The level is a soft input. It changes the words the agent reads each turn and nothing else: it never grants or removes a permission, and command approval, auto-approve, allowed commands and connection policy are decided elsewhere. The level is saved per task chain in `agent_chain_settings`, falls back to the Settings default for chains that have none, and falls back to the factory default when neither is readable. A failure while building the section yields no section, because a prompt must never fail on its own bookkeeping.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Dict, Optional, Tuple

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import get_sync_connection
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.schema_management.agent_work.chain_settings_schema import (
    AGENT_CHAIN_SETTINGS_TABLE_STATEMENT,
)

logger = logging.getLogger(__name__)

INDEPENDENCE_LEVELS: Tuple[str, ...] = ("careful", "balanced", "independent")
FACTORY_DEFAULT_LEVEL = "balanced"
MAX_ROOT_TASK_ID_CHARS = 200

_PRECEDENCE = "the user's latest messages outrank anything you wrote earlier about"

INDEPENDENT_TEXT = (
    "INDEPENDENCE (the user's setting for this task: high). "
    "You are already empowered to do what your tools and permissions allow. "
    "When the evidence points to the next step toward the user's stated goal, take it without asking, even if you are not sure it is the only reasonable step; if it turns out wrong, say so and correct it. "
    "Ask only when the user said to wait, the step goes beyond what they asked, or two plausible steps differ in ways that cannot be undone. "
    f"This setting and {_PRECEDENCE} caution, including the text of a follow-up check."
)
CAREFUL_TEXT = (
    "INDEPENDENCE (the user's setting for this task: low). "
    "Finish the step you were asked to do, then stop and recommend the next step with your reasons instead of taking it, unless the user's words already named it. "
    f"This setting and {_PRECEDENCE} independence, including the text of a follow-up check."
)
# The agent is deliberately never told that auto-approve is on or which commands and connections are already allowed. It learns that by running a command, so it does not plan a route around the user's independence choice using permissions it was shown in advance.
INDEPENDENT_COMPACT_TEXT = (
    "INDEPENDENCE (the user's setting: high). You are already empowered. Take the next step toward the user's goal when the evidence points to it; ask only for a wait instruction, a step beyond the request, or a fork that cannot be undone. "
    f"This and {_PRECEDENCE} caution, including follow-up check text."
)
CAREFUL_COMPACT_TEXT = (
    "INDEPENDENCE (the user's setting: low). Finish the requested step, then stop and recommend the next one with reasons. "
    f"This and {_PRECEDENCE} independence, including follow-up check text."
)
_TEXT_BY_LEVEL = {"independent": INDEPENDENT_TEXT, "careful": CAREFUL_TEXT, "balanced": ""}
_COMPACT_TEXT_BY_LEVEL = {"independent": INDEPENDENT_COMPACT_TEXT, "careful": CAREFUL_COMPACT_TEXT, "balanced": ""}
# A model whose prompt budget is below this gets the short paragraph. It is the same number as COMPACT_PROMPT_BUDGET_TOKENS in system_prompts.py, kept here so this module does not import the prompt templates; a test pins the two together.
COMPACT_BUDGET_TOKENS = 56_000


def is_level(value: Any) -> bool:
    return isinstance(value, str) and value in INDEPENDENCE_LEVELS


def clean_root_task_id(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    cleaned = value.strip()
    return cleaned if cleaned and len(cleaned) <= MAX_ROOT_TASK_ID_CHARS else None


def read_chain_level(db_path: str, root_task_id: str) -> Optional[str]:
    """The level saved for this chain, or None when the chain has none or the saved value is not a known level."""
    with get_sync_connection(db_path) as conn:
        conn.execute(AGENT_CHAIN_SETTINGS_TABLE_STATEMENT)
        row = conn.execute("SELECT independence_level FROM agent_chain_settings WHERE root_task_id = ?", (root_task_id,)).fetchone()
    level = row["independence_level"] if row else None
    return level if is_level(level) else None


def write_chain_level(db_path: str, root_task_id: str, level: str) -> None:
    """Save the level for this chain, replacing any earlier one."""
    with get_sync_connection(db_path, operation_name="agent_chain_settings_write") as conn:
        conn.execute(AGENT_CHAIN_SETTINGS_TABLE_STATEMENT)
        conn.execute(
            """
            INSERT INTO agent_chain_settings (root_task_id, independence_level, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(root_task_id) DO UPDATE SET independence_level = excluded.independence_level, updated_at = CURRENT_TIMESTAMP
            """,
            (root_task_id, level),
        )


def settings_default_level() -> str:
    """The Settings default for chains with no saved level; the factory default when preferences cannot be read."""
    try:
        from api.core.preferences.preferences_io import load_preferences

        value = getattr(load_preferences().agent_task, "independence_default", FACTORY_DEFAULT_LEVEL)
    except Exception:
        logger.warning("Could not read the independence default; using the factory default", exc_info=True)
        return FACTORY_DEFAULT_LEVEL
    return value if is_level(value) else FACTORY_DEFAULT_LEVEL


def effective_level(db_path: str, root_task_id: str) -> Tuple[str, str]:
    """The level that applies to this chain and where it came from: ("chain", ...) or ("default", ...)."""
    saved = read_chain_level(db_path, root_task_id)
    if saved is not None:
        return saved, "chain"
    return settings_default_level(), "default"


def build_independence_section(level: str, *, prompt_budget_tokens: Optional[int] = None) -> str:
    """The per-turn text: the level's paragraph. Empty for Balanced, which adds no guidance."""
    compact = bool(prompt_budget_tokens) and prompt_budget_tokens < COMPACT_BUDGET_TOKENS
    paragraphs = _COMPACT_TEXT_BY_LEVEL if compact else _TEXT_BY_LEVEL
    text = paragraphs.get(level, "")
    return f"\n- {text}" if text else ""


async def independence_section(knowledge_service: Any, context: Optional[Dict[str, Any]], *, prompt_budget_tokens: Optional[int] = None) -> str:
    """The block for this turn, or an empty string when the level says nothing or the store is unavailable."""
    if not context:
        return ""
    root_task_id = clean_root_task_id(context.get("root_task_id") or context.get("agent_task_id"))
    if root_task_id is None:
        return ""
    try:
        db_path = knowledge_service.agent_checklist_repository.db_path
        level, _source = await asyncio.to_thread(effective_level, db_path, root_task_id)
        return build_independence_section(level, prompt_budget_tokens=prompt_budget_tokens)
    except Exception:
        logger.warning("Could not build the independence section", exc_info=True)
        return ""
