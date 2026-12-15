"""In-loop completion nudges and progress callbacks for Basil's inner agent loop."""

from __future__ import annotations

import inspect
import re
from typing import Any, Callable, Optional, Sequence

from langchain.agents.middleware import AgentMiddleware, hook_config
from langchain_core.messages import AIMessage, HumanMessage, RemoveMessage

from api.core.logging.api_logger import api_logger

from .agent_loop_messages import ai_message_text, messages_to_intermediate_steps, tool_call_action
from .agent_loop_model_recovery import AgentRunFlags
from .agent_loop_tool_surface import ToolSurfaceTracker
from .conversation_turns import current_turn_messages, request_text, turn_input_text
from .discovery_handoff import build_discovery_handoff
from .service_tooling.staged_tool_loading_repair import scripting_floor_owed

logger = api_logger.getChild("agent_loop_nudges")

SCRIPTING_FLOOR_PROMPT = (
    "MANDATORY LAST-RESORT SCRIPTING FLOOR:\n"
    "- The specialized tools tried so far did not accomplish the request "
    "(a tool or method failed or could not do it) and no script has been attempted yet.\n"
    "- AppleScript (applescript_service_*) and shell/Python (shell_service_*) are bound and available right now.\n"
    "- You MUST now attempt to accomplish the user's actual intent directly with a script before this can be "
    "reported as not possible. Inspect the needed app/file/system/email state and perform the work via scripting.\n"
    "- Only after a real scripting attempt has genuinely failed may you conclude it cannot be done; then report "
    "exactly what you tried and what happened."
)
INVALID_TOOL_CALL_REPAIR_PROMPT = (
    "Your last response tried to call a tool, but the call could not be parsed ({details}). "
    "Call the tool again with valid JSON arguments that match its schema, or answer without calling a tool."
)
HANDOFF_CHECK_PROMPT = (
    "HANDOFF CHECK (asked once, before your final answer):\n"
    "- List every explicit requirement in the user's request, including anything they attached or pointed to.\n"
    "- Compare each one with what you actually delivered and verified in this turn.\n"
    "- Unless the user asked only for a quick high-level scan, check whether you left any in-scope email, thread, record, calendar, or `stored_result` payload unread, or asked permission to do read-only research you can run right now — if so, read it now.\n"
    "- Check whether you asked the user to decide or approve something in prose that should be a `checklist` `proposal`, or left a relevant open `pending`/`in_progress` checklist item unworked or uncleaned — if so, act or update the checklist now.\n"
    "- If a requirement is unmet and you have a tool or approach that could meet it, do that work now instead of answering.\n"
    "- If you truly cannot meet it (blocked on a missing tool, failure, or genuinely user-owned decision), say so plainly in your answer and name what is missing. Do not present a simpler substitute as the requested result."
)
HANDS_BACK_PROMPT = (
    "You answered without calling any tool, and your answer tells the user to run the commands themselves or says you cannot run them.\n"
    "- The user asked you to do the work, and shell and script tools are bound and available right now.\n"
    "- Run the commands yourself with the shell tool, one step at a time, and report what actually happened.\n"
    "- Only after a real attempt fails may you say it cannot be done; then name the exact command you ran and its error."
)
MAX_INVALID_TOOL_CALL_REPAIRS = 2
_SCRIPTING_TOOL_PREFIXES = ("applescript_service_", "shell_service_")
# Answers that give the work back to the user: "you'll need to run ...", "to run this app, you would need to ...", "I cannot execute these commands".
_HANDS_BACK_REPLY = re.compile(
    r"\byou(?:'ll|\s+will|\s+would)\s+need\s+to\b"
    r"|\byou\s+(?:need|have)\s+to\s+(?:run|install|execute|navigate)\b"
    r"|\b(?:i|we)\s+(?:cannot|can't|can\s+not|am\s+unable\s+to|am\s+not\s+able\s+to)\s+(?:directly\s+)?(?:run|execute)\b",
    re.IGNORECASE,
)
# A request that asks a question or for an explanation wants words, not actions, so a how-to answer is not a hand-back.
_INFORMATION_REQUEST = re.compile(
    r"^(?:(?:okay|ok|yeah|yes|so|and|hey|please|now)\b[\s,.!-]*)*(?:how|what|why|when|where|which|who|whom|whose|explain|describe|tell\s+me|show\s+me)\b",
    re.IGNORECASE,
)


def default_source_catalog() -> list[dict[str, Any]]:
    from api.services.retrieval.factory import get_unified_retrieval_service

    catalog = get_unified_retrieval_service().catalog()
    sources = catalog.get("sources") if isinstance(catalog, dict) else None
    return list(sources or [])


async def _call_hook(hook: Any, *args: Any, **kwargs: Any) -> None:
    try:
        result = hook(*args, **kwargs)
        if inspect.isawaitable(result):
            await result
    except Exception as hook_error:
        logger.debug("Progress callback failed: %s", hook_error)


def _messages(state: Any) -> list[Any]:
    messages = state.get("messages") if hasattr(state, "get") else None
    return list(messages or [])


class CompletionNudgeMiddleware(AgentMiddleware):
    """Inject the discovery handoff, the scripting floor, and malformed-call repairs inside one run."""

    def __init__(
        self,
        tracker: ToolSurfaceTracker,
        flags: AgentRunFlags,
        *,
        source_catalog_loader: Callable[[], list[dict[str, Any]]] = default_source_catalog,
    ) -> None:
        super().__init__()
        self.tracker = tracker
        self.flags = flags
        self.source_catalog_loader = source_catalog_loader
        self.discovery_handoff_used = False
        self.scripting_floor_used = False
        self.handoff_check_used = False
        self.handoff_check_acted = False
        self.hands_back_used = False
        self.invalid_tool_call_repairs = 0

    async def abefore_model(self, state: Any, runtime: Any) -> Optional[dict[str, Any]]:
        if self.discovery_handoff_used:
            return None
        steps = messages_to_intermediate_steps(current_turn_messages(_messages(state)))
        if build_discovery_handoff(steps, []) is None:
            return None
        self.discovery_handoff_used = True
        try:
            handoff = build_discovery_handoff(steps, self.source_catalog_loader())
        except Exception as catalog_error:
            logger.warning("Could not build input discovery handoff: %s", catalog_error)
            return None
        if handoff is None:
            return None
        logger.info(
            "[AgentTelemetry] staged-input-discovery prepared_files=%s source_count=%s",
            len(handoff.prepared_files),
            len(handoff.source_catalog),
        )
        return {"messages": [HumanMessage(content=handoff.render().strip())]}

    @hook_config(can_jump_to=["model"])
    async def aafter_model(self, state: Any, runtime: Any) -> Optional[dict[str, Any]]:
        if self.flags.terminal():
            return None
        messages = _messages(state)
        last = messages[-1] if messages else None
        if not isinstance(last, AIMessage):
            return None
        if last.tool_calls:
            if self.handoff_check_used:
                self.handoff_check_acted = True
            return None
        invalid_calls = list(getattr(last, "invalid_tool_calls", None) or [])
        if invalid_calls and self.invalid_tool_call_repairs < MAX_INVALID_TOOL_CALL_REPAIRS and last.id:
            self.invalid_tool_call_repairs += 1
            details = "; ".join(
                f"{call.get('name') or 'unknown tool'}: {call.get('error') or 'invalid arguments'}"
                for call in invalid_calls
            )
            logger.warning("[AgentTelemetry] invalid-tool-call-repair attempt=%s details=%s", self.invalid_tool_call_repairs, details[:300])
            return {
                "messages": [
                    RemoveMessage(id=last.id),
                    HumanMessage(content=INVALID_TOOL_CALL_REPAIR_PROMPT.format(details=details)),
                ],
                "jump_to": "model",
            }
        steps = messages_to_intermediate_steps(current_turn_messages(messages))
        if not self.scripting_floor_used and self._scripting_tools_available() and scripting_floor_owed(steps):
            self.scripting_floor_used = True
            logger.info(
                "[AgentTelemetry] scripting-floor owed=True triggered=True loaded_families=%s",
                self.tracker.loaded_families,
            )
            return {"messages": [HumanMessage(content=SCRIPTING_FLOOR_PROMPT)], "jump_to": "model"}
        if not steps and self._hands_back_owed(messages, last):
            self.hands_back_used = True
            logger.info("[AgentTelemetry] hands-back-nudge triggered=True")
            return {"messages": [HumanMessage(content=HANDS_BACK_PROMPT)], "jump_to": "model"}
        if not self._handoff_check_owed(steps):
            return None
        self.handoff_check_used = True
        logger.info("[AgentTelemetry] handoff-check triggered=True tool_steps=%s", len(steps))
        return {"messages": [HumanMessage(content=await self._build_handoff_check_prompt())], "jump_to": "model"}

    async def _build_handoff_check_prompt(self) -> str:
        """Return HANDOFF_CHECK_PROMPT, enriched with any waiting_user items lacking a proposal so the model can judge whether structured decisions would help."""
        try:
            from api.dependencies import get_sqlite_knowledge_service
            from api.services.agent_processing.shared.agent_runtime_context import get_current_agent_context

            from ..runtime.agent_checklist_prompt import short_id
            from ..runtime.agent_checklist_service import AgentChecklistService

            context = get_current_agent_context()
            if not context:
                return HANDOFF_CHECK_PROMPT
            unproposed = await AgentChecklistService(get_sqlite_knowledge_service()).waiting_user_without_proposal(context)
        except Exception:
            return HANDOFF_CHECK_PROMPT
        if not unproposed:
            return HANDOFF_CHECK_PROMPT
        lines = []
        for item in unproposed:
            waiting = f" — waiting on: {' '.join(str(item.get('waiting_on') or '').split())[:80]}" if item.get("waiting_on") else ""
            lines.append(f"  - [{short_id(item['id'])}] {' '.join(str(item.get('title') or '').split())[:80]}{waiting}")
        return (
            f"{HANDOFF_CHECK_PROMPT}\n"
            "- Open `waiting_user` checklist items with no `proposal` attached:\n"
            + "\n".join(lines)
            + "\n  Use your judgment: for any item above that asks the user for a concrete decision, approval, choice, or draft review, attach a `proposal` via `checklist` update so it appears in the Decisions view; leave `proposal` off when the item is an open-ended user action outside the app (such as making a phone call)."
        )

    def _handoff_check_owed(self, steps: Sequence[Any]) -> bool:
        """The check is asked once, and only after work was done: an answer with no tool use has nothing to compare against its request."""
        return not self.handoff_check_used and bool(steps)

    def _hands_back_owed(self, messages: Sequence[Any], last: AIMessage) -> bool:
        """Asked once, when a turn that used no tool answers an instruction by handing the commands back to the user while shell or script tools are bound."""
        if self.hands_back_used or not self._scripting_tools_available():
            return False
        request = " ".join(request_text(turn_input_text(messages)).split())
        if not request or _INFORMATION_REQUEST.match(request):
            return False
        return bool(_HANDS_BACK_REPLY.search(ai_message_text(last)))

    def _scripting_tools_available(self) -> bool:
        return any(name.startswith(_SCRIPTING_TOOL_PREFIXES) for name in self.tracker.surface_names)


class ProgressBridgeMiddleware(AgentMiddleware):
    """Fire the per-iteration and per-action callbacks AgentExecutor used to fire."""

    def __init__(self, callbacks: Optional[Sequence[Any]]) -> None:
        super().__init__()
        self.callbacks = [callback for callback in (callbacks or []) if callback is not None]
        self.model_calls = 0

    async def abefore_model(self, state: Any, runtime: Any) -> Optional[dict[str, Any]]:
        self.model_calls += 1
        if self.model_calls == 1:
            return None
        for callback in self.callbacks:
            hook = getattr(callback, "on_chain_start", None)
            if callable(hook):
                await _call_hook(hook, {"name": "agent_iteration"}, None, name="agent_iteration")
        return None

    async def aafter_model(self, state: Any, runtime: Any) -> Optional[dict[str, Any]]:
        messages = _messages(state)
        last = messages[-1] if messages else None
        if not isinstance(last, AIMessage) or not last.tool_calls:
            return None
        text = ai_message_text(last)
        for call in last.tool_calls:
            action = tool_call_action(call, text)
            for callback in self.callbacks:
                hook = getattr(callback, "on_agent_action", None)
                if callable(hook):
                    await _call_hook(hook, action)
        return None
