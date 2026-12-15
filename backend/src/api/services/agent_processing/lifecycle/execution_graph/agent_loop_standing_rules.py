"""In-loop middleware that injects updated standing rules immediately when a user edits, toggles, or undoes a rule mid-run."""

from __future__ import annotations

import logging
from typing import Any, Optional

from langchain.agents.middleware import AgentMiddleware
from langchain_core.messages import HumanMessage

from api.services.agent_processing.shared.agent_runtime_context import get_current_agent_context

from ..runtime.agent_standing_rules_prompt import build_mid_turn_rules_update_message
from .agent_loop_model_recovery import AgentRunFlags

logger = logging.getLogger(__name__)


class StandingRulesMiddleware(AgentMiddleware):
    """Compare the active rules fingerprint before each model call and inject a compact delta message when rules changed mid-run."""

    def __init__(
        self,
        flags: AgentRunFlags,
        *,
        initial_fingerprint: Optional[str] = None,
        prompt_budget_tokens: Optional[int] = None,
    ) -> None:
        super().__init__()
        self.flags = flags
        self.last_fingerprint: Optional[str] = initial_fingerprint
        self.prompt_budget_tokens = prompt_budget_tokens

    async def abefore_model(self, state: Any, runtime: Any) -> Optional[dict[str, Any]]:
        if self.flags.terminal():
            return None
        context = get_current_agent_context()
        if not context:
            return None
        try:
            from api.dependencies import get_sqlite_knowledge_service

            from ..runtime.agent_standing_rules_service import AgentStandingRulesService

            chain_rules, global_rules, current_fp = await AgentStandingRulesService(
                get_sqlite_knowledge_service()
            ).active_rules_and_fingerprint(context)
        except Exception:
            return None

        # On direct unit-test runs where load_standing_rules did not pre-populate initial_fingerprint,
        # record the baseline on the first check without injecting a redundant update unless rules exist and weren't preloaded.
        if self.last_fingerprint is None:
            self.last_fingerprint = current_fp
            return None
        if current_fp == self.last_fingerprint:
            return None

        self.last_fingerprint = current_fp
        logger.info("[AgentTelemetry] standing-rules mid-turn update injected chain=%s global=%s", len(chain_rules), len(global_rules))
        return {
            "messages": [
                HumanMessage(
                    content=build_mid_turn_rules_update_message(
                        chain_rules,
                        global_rules,
                        prompt_budget_tokens=self.prompt_budget_tokens,
                    )
                )
            ]
        }
