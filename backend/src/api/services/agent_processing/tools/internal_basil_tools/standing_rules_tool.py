"""Core agent tool (`task_rules`) for Task-Chain and Global Standing Rules."""

from __future__ import annotations

import json
import logging
from typing import Literal, Optional

from langchain_core.tools import StructuredTool
from pydantic import BaseModel, Field

from api.core.models.reasoning.model_runtime_profile import select_description_for_profile

logger = logging.getLogger(__name__)

SLIM_DESCRIPTION = (
    "Manage durable standing rules for this task chain and suggest global rules for the user. "
    "Active Task-Chain Rules and Global Standing Rules are already preloaded at the start of every turn under STANDING RULES. "
    "Actions: list (all active and suggested chain and global rules), "
    "add (auto-add an active chain rule ONLY when the user explicitly states a recurring operational or behavioral directive for how Basil itself should work across future turns, e.g. 'from now on', 'always', 'never touch X' — requires body and reason quoting/anchoring the user's directive; NEVER add one-off turn instructions or product/code/domain requirements you are implementing into software, config, or files), "
    "suggest (draft an inactive suggested chain rule when an ongoing agent-workflow rule would help but the user did not explicitly ask to make it permanent), "
    "propose_promotion (draft an inactive suggested global standing rule for the user to approve; global rules are NEVER auto-activated), "
    "update (refine an agent-created chain rule by rule_id; user-owned or user-edited rules cannot be modified by the agent)."
)

_FULL_DESCRIPTION = """Manage durable standing rules for this task chain and propose global standing rules for the user. Active Task-Chain Rules and Global Standing Rules are preloaded automatically at the start of every turn inside RUNTIME CONTEXT under STANDING RULES, so you do not need to call this tool just to read rules unless a compact model budget noted hidden overflow rules.

Scope and precedence:
- Current user turn > Task-Chain Rules > Global Standing Rules > Default system prompt.
- Task-Chain Rules apply to this task chain (and carry over to scheduled follow-up runs).
- Global Standing Rules apply across all future task chains and are NEVER auto-activated by the agent; you may only propose them via `propose_promotion`.

When to add vs suggest vs skip:
- Use `add` ONLY when the user explicitly gives a recurring operational or behavioral directive for how Basil itself should operate on future turns of this chain (for example "from now on, always...", "in this task never...", "don't remove folder X during any cleanup sweep", "always write drafts in bullet points here"). Always pass a concise `reason` anchored to what the user said. The user immediately sees an inline callout with one-click Undo.
- NEVER call `add` (or `suggest`) for product requirements, feature specs, business/domain logic, bug fixes, or implementation details that the user is asking you to build into code, config, or documents — even when the requirement describes ongoing behavior of the system being built (for example "a private folder makes any image added to it private"). Once implemented, the software or artifact itself enforces that behavior; it is NOT an agent standing rule. Also never call `add` for a one-off instruction that applies only to the current turn. When unsure whether a user statement is meant as a standing rule for Basil's own future behavior, do not call `add`.
- Use `suggest` when you notice a helpful recurring agent-workflow preference or guardrail that the user has not explicitly asked to make a standing rule. It stays inactive until the user clicks Add rule.
- Use `propose_promotion` when a rule or stated preference clearly applies to Basil's behavior across all future tasks, not just this chain. Pass either an existing chain `rule_id` or a `body` (with optional `title` and `reason`). It creates a suggested global rule that only becomes active if the user approves it.
- Use `update` only to clarify or refine a chain rule that the agent created. Rules created or edited by the user are protected and cannot be altered by the agent.

Actions:
- list: return all active and suggested chain and global rules with their short ids and state.
- add: create an active chain rule (`origin='agent_auto'`). Requires `body` and `reason`; optional short `title`.
- suggest: create a suggested chain rule (`state='suggested'`). Requires `body`; optional `title` and `reason`.
- propose_promotion: propose a global standing rule (`scope='global'`, `state='suggested'`). Pass `rule_id` (an existing chain rule) and/or `body`, plus optional `title` and `reason`.
- update: update `title`, `body`, or `reason` on an agent-owned chain rule identified by `rule_id`.
"""


class StandingRulesInput(BaseModel):
    """Input schema for the task_rules tool."""

    action: Literal["list", "add", "suggest", "propose_promotion", "update"] = Field(
        description="Standing rules action: list, add, suggest, propose_promotion, or update."
    )
    rule_id: Optional[str] = Field(
        default=None,
        description="Short or full rule id for update or propose_promotion.",
    )
    title: Optional[str] = Field(
        default=None,
        description="Optional short display label (up to 120 chars) for the rule.",
    )
    body: Optional[str] = Field(
        default=None,
        description="Full standing rule instruction (up to 2,000 chars). Required for add and suggest.",
    )
    reason: Optional[str] = Field(
        default=None,
        description="Short rationale anchored to what the user said. Required for add; recommended for suggest and propose_promotion.",
    )


async def _standing_rules_impl(
    action: str,
    rule_id: Optional[str] = None,
    title: Optional[str] = None,
    body: Optional[str] = None,
    reason: Optional[str] = None,
) -> str:
    """Dispatch a standing-rules action and return compact JSON."""
    from api.dependencies import get_sqlite_knowledge_service
    from api.services.agent_processing.lifecycle.runtime.agent_standing_rules_service import (
        AgentStandingRulesService,
        StandingRulesError,
    )
    from api.services.agent_processing.shared import get_current_agent_context

    try:
        service = AgentStandingRulesService(get_sqlite_knowledge_service())
        context = get_current_agent_context()
        if action == "list":
            result = await service.model_list(context)
        elif action == "add":
            result = await service.model_add_chain_rule(
                context,
                body=body or "",
                title=title or "",
                reason=reason or "",
            )
        elif action == "suggest":
            result = await service.model_suggest_chain_rule(
                context,
                body=body or "",
                title=title or "",
                reason=reason or "",
            )
        elif action == "propose_promotion":
            result = await service.model_propose_promotion(
                context,
                rule_id=rule_id,
                body=body,
                title=title,
                reason=reason or "",
            )
        elif action == "update":
            if not rule_id:
                raise StandingRulesError("rule_id is required for update.")
            result = await service.model_update_chain_rule(
                context,
                rule_id=rule_id,
                title=title,
                body=body,
                reason=reason,
            )
        else:
            result = {"success": False, "error": f"Unknown standing rules action: {action}"}
    except (StandingRulesError, ValueError) as exc:
        result = {"success": False, "error": str(exc)}
    except Exception:
        logger.warning("Standing rules tool call failed", exc_info=True)
        result = {"success": False, "error": "Standing rules operation failed."}
    return json.dumps(result, ensure_ascii=False)


def create_standing_rules_tool(profile=None) -> StructuredTool:
    """Create the task_rules core tool. Compact models receive the slim description."""
    return StructuredTool.from_function(
        func=_standing_rules_impl,
        name="task_rules",
        description=select_description_for_profile(profile, _FULL_DESCRIPTION, SLIM_DESCRIPTION),
        args_schema=StandingRulesInput,
        coroutine=_standing_rules_impl,
    )


__all__ = ["SLIM_DESCRIPTION", "StandingRulesInput", "create_standing_rules_tool"]
