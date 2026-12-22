"""Hard tool gate for surface requests that must not start agents or other work until the user agrees."""

from __future__ import annotations

from typing import Any, Awaitable, Callable, Dict, Optional

from langchain.agents.middleware import AgentMiddleware, ToolCallRequest
from langchain_core.messages import ToolMessage

# The only tools a gated surface run may call: the work ledger (view steering, queries, proposals, drafts), tool-family loading so the ledger stays reachable, and stored results.
GATED_ALLOWED_TOOL_NAMES = frozenset({"work_ledger", "load_tool_family", "stored_result"})

GATE_REFUSAL = (
    "The user asked to approve before Basil starts agents or uses other tools from this view, so {tool} was not run. "
    "If this request needs that work, call work_ledger(action='propose_delegation', delegation_prompt=<a complete, self-contained instruction for the agent>, reason=<one sentence>) so the user can start it, "
    "then tell the user in one sentence that you offered to start it. Otherwise answer from the view with work_ledger."
)


def is_delegation_gated(execution_options: Optional[Dict[str, Any]]) -> bool:
    """True when a surface request asked to confirm before delegating and the user has not yet confirmed."""
    if not isinstance(execution_options, dict):
        return False
    surface_context = execution_options.get("surface_context")
    if not isinstance(surface_context, dict) or not surface_context:
        return False
    return bool(execution_options.get("confirm_before_delegating")) and not bool(execution_options.get("delegation_confirmed"))


class DelegationGateMiddleware(AgentMiddleware):
    """Refuses every tool call outside GATED_ALLOWED_TOOL_NAMES with a message that points the model at propose_delegation."""

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[Any]],
    ) -> Any:
        call_name = str(request.tool_call.get("name") or "")
        if call_name in GATED_ALLOWED_TOOL_NAMES:
            return await handler(request)
        return ToolMessage(
            content=GATE_REFUSAL.format(tool=call_name or "that tool"),
            tool_call_id=str(request.tool_call.get("id") or ""),
            name=call_name,
            status="error",
        )
