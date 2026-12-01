"""The orchestrator graph: one tool-calling turn per spoken request, with history kept for the whole voice session."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from typing import Any, Callable, Optional

from langchain.agents import create_agent
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from langgraph.errors import GraphRecursionError

from ..model_budget import FLOOR_HISTORY_CHARS, VoiceBudget, voice_budget
from .narration import TURN_START_DELAY_SECONDS, Composer, ToolNarrator, model_composer
from .prompt import ORCHESTRATOR_SYSTEM_PROMPT
from .tools import ToolHooks, TurnState, create_orchestrator_tools

logger = logging.getLogger(__name__)

RECURSION_LIMIT = 12
MAX_IDENTICAL_CALLS = 3
_THINK_BLOCK = re.compile(r"<think>.*?</think>", re.DOTALL)
TERMINAL_TOOL_NAMES = frozenset({"say"})


def _ends_the_turn(message: ToolMessage) -> bool:
    """Whether a tool result is the last thing the turn needs. A say that was refused with an error, such as a table in the spoken text, leaves the model to say it again properly."""
    if message.name not in TERMINAL_TOOL_NAMES:
        return False
    try:
        parsed = json.loads(str(message.content))
    except ValueError:
        return True
    return not (isinstance(parsed, dict) and "error" in parsed)


def _plain_text(message: AIMessage) -> str:
    content = message.content
    if isinstance(content, list):
        content = " ".join(str(part.get("text", "")) if isinstance(part, dict) else str(part) for part in content)
    return _THINK_BLOCK.sub("", str(content or "")).strip()


def _message_chars(message: BaseMessage) -> int:
    calls = getattr(message, "tool_calls", None) or []
    return len(str(message.content)) + sum(len(json.dumps(call.get("args", {}), default=str)) for call in calls)


def _trim_history(messages: list[BaseMessage], max_chars: int) -> list[BaseMessage]:
    """Keep as many of the newest messages as fit the model's history budget, always the newest one, starting on a user message so no tool result is left without its call."""
    kept = 0
    used = 0
    for index in range(len(messages) - 1, -1, -1):
        used += _message_chars(messages[index])
        if kept and used > max_chars:
            break
        kept = len(messages) - index
    trimmed = messages[len(messages) - kept :]
    while trimmed and not isinstance(trimmed[0], HumanMessage):
        trimmed = trimmed[1:]
    return trimmed


class VoiceOrchestrator:
    """Runs orchestrator turns. One instance per voice session; turns run one at a time."""

    def __init__(self, hooks: ToolHooks, narration_composer: Optional[Callable[[Any, VoiceBudget], Composer]] = None, opening_delay_seconds: float = TURN_START_DELAY_SECONDS) -> None:
        """`narration_composer` builds the function that writes the lines spoken while a lookup runs, from the model and its budget. Left as None, the model itself writes them. `opening_delay_seconds` is how long a turn works with nothing said or started before Basil says it is getting on with it."""
        self._hooks = hooks
        self._opening_delay_seconds = opening_delay_seconds
        self._narration_composer = narration_composer or model_composer
        self._history: list[BaseMessage] = []
        self._history_chars = FLOOR_HISTORY_CHARS
        # The turn being worked on right now, so the session can tell whether it has done anything yet.
        self.current_turn: Optional[TurnState] = None
        self._lock = asyncio.Lock()

    def _settings_requested(self, turn: TurnState) -> bool:
        from .settings_tool import looks_like_settings_request

        earlier = [str(message.content) for message in self._history if isinstance(message, HumanMessage)]
        return looks_like_settings_request(turn.utterance, earlier)

    def _build_agent(self, model: Any, turn: TurnState, budget: VoiceBudget) -> Any:
        from api.core.models.reasoning.model_runtime_profile import resolve_runtime_model_profile
        from api.services.agent_processing.lifecycle.execution_graph.agent_executor_factory import create_langchain_llm_from_model
        from api.services.agent_processing.lifecycle.execution_graph.agent_loop_model_recovery import AgentRunFlags, ModelRecoveryMiddleware

        profile = resolve_runtime_model_profile(model)
        return create_agent(
            create_langchain_llm_from_model(model),
            tools=create_orchestrator_tools(self._hooks, turn, profile, include_settings=self._settings_requested(turn), budget=budget),
            system_prompt=ORCHESTRATOR_SYSTEM_PROMPT,
            middleware=[ModelRecoveryMiddleware(AgentRunFlags(), empty_reply_is_failure=False)],
            checkpointer=False,
            name="basil_voice_orchestrator",
        )

    async def run_turn(self, utterance: str, context_text: str, model: Any) -> TurnState:
        """Handle one spoken request. Raises on a model failure so the session can apologize."""
        async with self._lock:
            return await self._run_turn_locked(utterance, context_text, model)

    async def _run_turn_locked(self, utterance: str, context_text: str, model: Any) -> TurnState:
        turn = TurnState(utterance=utterance)
        self.current_turn = turn
        budget = voice_budget(model)
        self._history_chars = budget.history_chars
        agent = self._build_agent(model, turn, budget)
        started = time.perf_counter()
        prompt = HumanMessage(content=f"{context_text}\n\nThe user said: \"{utterance}\"")
        produced: list[BaseMessage] = []
        stream = agent.astream({"messages": [*self._history, prompt]}, {"recursion_limit": RECURSION_LIMIT}, stream_mode="updates")
        narrator = ToolNarrator(self._narration_composer(model, budget), self._hooks, turn, self._opening_delay_seconds)
        narrator.turn_started()
        try:
            await self._consume(stream, turn, produced, started, narrator)
        except GraphRecursionError:
            # The model kept calling tools without finishing. End the turn quietly; the session tells the user it did not get anywhere.
            turn.looped = True
            while produced and isinstance(produced[-1], AIMessage) and produced[-1].tool_calls:
                produced.pop()
        except Exception as failure:
            turn.total_seconds = time.perf_counter() - started
            failure.orchestrator_turn = turn  # type: ignore[attr-defined]
            raise
        finally:
            self.current_turn = None
            await narrator.cancel_all()
            await stream.aclose()
        last_ai = next((message for message in reversed(produced) if isinstance(message, AIMessage)), None)
        if not turn.said and not turn.awaiting_confirmation and last_ai is not None and not last_ai.tool_calls:
            # A model that answered in plain text instead of calling say. The speech queue turns tables, code and formatting into words and "it is on screen" notes, so all of it can be spoken.
            fallback = _plain_text(last_ai)[: budget.answer_chars]
            if fallback:
                turn.said.append(fallback)
                self._hooks.speak(fallback)
        self._history = _trim_history([*self._history, HumanMessage(content=utterance), *produced], self._history_chars)
        turn.total_seconds = time.perf_counter() - started
        logger.info(
            "Voice orchestrator turn finished in %.1f seconds: %d said, %d tasks started, awaiting confirmation=%s",
            turn.total_seconds,
            len(turn.said),
            len(turn.started_task_ids),
            turn.awaiting_confirmation,
        )
        return turn

    def _emit(self, kind: str, record: dict) -> None:
        """Tell the session about a tool call so the panel can show it. A failure here never affects the turn."""
        if self._hooks.on_tool_event is None:
            return
        try:
            self._hooks.on_tool_event(kind, dict(record))
        except Exception:
            logger.warning("Voice orchestrator tool event hook failed", exc_info=True)

    async def _consume(self, stream: Any, turn: TurnState, produced: list[BaseMessage], started: float, narrator: Optional[ToolNarrator] = None) -> None:
        """Read the graph's updates until the turn is over, recording every tool call and result on the turn."""
        signatures: dict[str, int] = {}
        async for update in stream:
            finished = False
            tool_results_seen = False
            for node_output in update.values():
                for message in (node_output or {}).get("messages", []):
                    produced.append(message)
                    if isinstance(message, AIMessage):
                        for requested in message.tool_calls:
                            if turn.first_call_seconds is None:
                                turn.first_call_seconds = time.perf_counter() - started
                            record = {"id": requested.get("id"), "name": requested["name"], "args": requested.get("args", {}), "status": None, "result": ""}
                            turn.tool_calls.append(record)
                            self._emit("requested", record)
                            if narrator is not None:
                                narrator.tool_requested(record)
                            signature = f"{requested['name']}:{json.dumps(requested.get('args', {}), sort_keys=True, default=str)}"
                            signatures[signature] = signatures.get(signature, 0) + 1
                            if signatures[signature] >= MAX_IDENTICAL_CALLS:
                                turn.looped = True
                    elif isinstance(message, ToolMessage):
                        tool_results_seen = True
                        for recorded in turn.tool_calls:
                            if recorded["id"] == message.tool_call_id:
                                recorded["status"] = message.status
                                recorded["result"] = str(message.content)[:500]
                                self._emit("finished", recorded)
                                if narrator is not None:
                                    narrator.tool_finished(recorded["id"])
                        if _ends_the_turn(message):
                            finished = True
            if finished or turn.awaiting_confirmation or (turn.looped and tool_results_seen):
                break

    def note_system_event(self, text: str) -> None:
        """Record something that happened outside a turn, such as a confirmed question, so the next turn can see it."""
        self._history = _trim_history([*self._history, HumanMessage(content=text)], self._history_chars)

    def reset(self) -> None:
        self._history = []
