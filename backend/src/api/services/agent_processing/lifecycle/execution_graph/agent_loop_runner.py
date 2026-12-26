"""Run Basil's inner agent loop as one LangChain ``create_agent`` conversation."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from typing import Any, Optional, Sequence

from langchain.agents import create_agent
from langchain_core.callbacks import AsyncCallbackHandler
from langchain_core.messages import BaseMessage, HumanMessage

from api.core.logging.api_logger import api_logger

from ...shared.agent_runtime_context import (
    AGENT_RUN_STARTED_AT_KEY,
    reset_current_agent_context,
    set_current_agent_context,
)
from ...shared.agent_run_control import clear_run_ended, discard_run_control, mark_run_ended, run_control_for
from ...shared.workflow_budget_pause import current_pausable_deadline
from ..runtime.activity_phase_notifier import emit_activity_phase
from ..runtime.connection_status_events import (
    notify_connection_state_cleared,
    register_connection_control,
    unregister_connection_control,
)
from ..planning.agent_context_assembler import CONVERSATION_THREAD_SEEDED_KEY
from .agent_conversation_thread import normalize_messages, prepare_thread_for_model
from .agent_execution_core import format_chain_context
from .agent_executor_factory import CLOUD_STREAM_READ_TIMEOUT_SECONDS, _log_prompt_tool_surface_telemetry
from .agent_loop_connection import FIRST_CALL_CONNECTION_WAIT_SECONDS, RESUME_MODEL_SWITCH_KEY, ConnectionWait
from .agent_loop_messages import (
    count_ai_messages,
    final_agent_output,
    is_pause_request,
    messages_to_intermediate_steps,
    seed_resumed_messages,
    serialize_agent_messages,
)
from .agent_loop_model_recovery import AgentRunFlags, ModelRecoveryMiddleware
from .agent_loop_checklist_gate import ChecklistGateMiddleware
from .agent_loop_delegation_gate import DelegationGateMiddleware, is_delegation_gated
from .agent_loop_standing_rules import StandingRulesMiddleware
from .agent_loop_nudges import CompletionNudgeMiddleware, ProgressBridgeMiddleware
from .agent_loop_run_control import RunControlMiddleware, record_undelivered_notes
from .agent_loop_tool_surface import ToolSurfaceMiddleware, ToolSurfaceTracker
from .provider_stream_watchdog import bind_stream_activity_recorder
from .chain_thread_budget import fit_prior_messages, history_budget_tokens
from .context_window_budget import model_display_label, prompt_budget_tokens, resolve_context_window_tokens
from .run_note_limits import remember_prompt_budget
from .conversation_turns import (
    current_turn_messages,
    mark_turn_input,
    render_thread_recap,
    turn_input_index,
    turn_input_text,
)
from .execution_limits import (
    active_time_limit_message,
    agent_run_idle_timeout_seconds,
    agent_run_max_active_seconds,
    idle_time_limit_message,
    is_local_model_id,
)
from .service_tooling.tool_call_repetition_guard import (
    RepeatedInvalidToolCallStop,
    wrap_tools_with_repetition_guard,
)
from .service_tooling.tool_input_normalization import normalize_structured_tool_args_schemas
from .system_prompts import build_turn_runtime_context, get_agent_system_prompt, strip_runtime_context
from .workflow_deadline import deadline_evidence, deadline_from_context

logger = api_logger.getChild("agent_loop_runner")

AGENT_LOOP_GRAPH_NAME = "basil_inner_loop"
AGENT_LOOP_RECURSION_LIMIT = 10_000
_BUDGET_POLL_SECONDS = 1.0


@dataclass(frozen=True)
class AgentRunRequest:
    """Inputs for one run of the inner agent loop."""

    langchain_llm: Any
    state: Any
    user_profile_context: str
    communication_context_section: str
    custom_instructions_section: str
    selected_skill_section: str
    live_callbacks: Any
    cancel_event: Any
    prior_thread: Any = None
    fallback_model_label: Optional[str] = None
    standing_rules_section: str = ""
    standing_rules_fingerprint: Optional[str] = None


class _ModelStreamActivityCallback(AsyncCallbackHandler):
    """Records the latest token, raw stream chunk, or LLM start timestamp so the inner-loop silence watchdog resets on every chunk or keepalive."""

    def __init__(self) -> None:
        self._last_activity_at = time.monotonic()

    def touch(self) -> None:
        self._last_activity_at = time.monotonic()

    def last_activity(self) -> float:
        return self._last_activity_at

    async def on_llm_start(self, serialized: Any, prompts: Any, **kwargs: Any) -> None:
        self.touch()

    async def on_chat_model_start(self, serialized: Any, messages: Any, **kwargs: Any) -> None:
        self.touch()

    async def on_llm_new_token(self, token: str, **kwargs: Any) -> None:
        self.touch()


def _is_cloud_model(langchain_llm: Any, model_id: Optional[Any]) -> bool:
    if is_local_model_id(model_id):
        return False
    llm_type = str(getattr(langchain_llm, "_llm_type", "") or "").lower()
    if llm_type == "llama_cpp_langchain":
        return False
    if llm_type == "openai_compatible_langchain" and str(getattr(langchain_llm, "server_type", "") or "").lower() == "ollama":
        return False
    return True


@dataclass
class AgentRunResult:
    """Outputs consumed by synthesis, finalization, and finalizer recovery."""

    result: dict[str, Any]
    loaded_families: list[str]
    intermediate_steps: list[Any]
    agent_output: str
    final_input: str
    messages: list[BaseMessage]
    surface_tools: list[Any]
    system_prompt_text: str


@dataclass
class AgentDriveOutcome:
    messages: list[BaseMessage]
    budget_exhausted: bool = False
    idle_timeout_exhausted: bool = False
    active_seconds: float = 0.0
    idle_seconds: float = 0.0
    guard_stop: Optional[RepeatedInvalidToolCallStop] = None


def build_system_prompt(request: AgentRunRequest, budget_tokens: Optional[int] = None) -> str:
    return get_agent_system_prompt(
        user_profile_context=request.user_profile_context,
        custom_instructions_section=request.custom_instructions_section,
        prompt_budget_tokens=budget_tokens,
    )


def build_runtime_context(
    request: AgentRunRequest,
    checklist_section: str = "",
    standing_rules_section: str = "",
    work_ledger_section: str = "",
    surface_context_section: str = "",
    authority_section: str = "",
    independence_section: str = "",
) -> str:
    """The per-turn block (clock, communication context, preselected skill, standing rules, what the user already authorized, the independence setting, task checklist, passive work overlaps, active UI surface context) that stays out of the cached system prompt."""
    return build_turn_runtime_context(
        communication_context_section=request.communication_context_section,
        preloaded_skill_section=request.selected_skill_section,
        standing_rules_section=standing_rules_section or request.standing_rules_section,
        authority_section=authority_section,
        independence_section=independence_section,
        checklist_section=checklist_section,
        work_ledger_section=work_ledger_section,
        surface_context_section=surface_context_section,
    )


def resolve_system_prompt_text(request: AgentRunRequest, budget_tokens: Optional[int] = None) -> str:
    """Reuse the prompt saved at pause when resuming so the provider's cached prefix still matches; otherwise build it for the model's prompt budget.

    The budget only picks the full or compact prompt, so the choice is made once, when the task first builds its prompt, and a resumed task keeps it."""
    state = request.state
    stored = getattr(state, "agent_system_prompt_text", None)
    if getattr(state, "agent_resume_input", None) is not None and isinstance(stored, str) and stored:
        return stored
    return build_system_prompt(request, budget_tokens)


def prepare_agent_tools(tools: Sequence[Any]) -> list[Any]:
    return wrap_tools_with_repetition_guard(normalize_structured_tool_args_schemas(list(tools)))


def build_agent_loop_graph(
    *,
    langchain_llm: Any,
    tools: Sequence[Any],
    system_prompt_text: str,
    middleware: Sequence[Any],
) -> Any:
    return create_agent(
        langchain_llm,
        tools=list(tools),
        system_prompt=system_prompt_text,
        middleware=list(middleware),
        checkpointer=False,
        name=AGENT_LOOP_GRAPH_NAME,
    )


def _is_canceled(cancel_event: Any) -> bool:
    return bool(cancel_event is not None and hasattr(cancel_event, "is_set") and cancel_event.is_set())


def _stop_live_tool_runs(callbacks: Sequence[Any]) -> None:
    for callback in callbacks or ():
        stop = getattr(callback, "stop_active_tool_runs", None)
        if callable(stop):
            stop()


def _budget_deadline(workflow_deadline: Any) -> Any:
    if callable(getattr(workflow_deadline, "paused_seconds", None)):
        return workflow_deadline
    return current_pausable_deadline()


def _paused_seconds(deadline: Any) -> float:
    if not callable(getattr(deadline, "paused_seconds", None)):
        return 0.0
    try:
        return float(deadline.paused_seconds())
    except Exception:
        return 0.0


async def drive_agent_loop(
    graph: Any,
    messages: Sequence[BaseMessage],
    *,
    callbacks: Any,
    cancel_event: Any,
    budget_seconds: Optional[float],
    idle_timeout_seconds: Optional[float] = None,
    workflow_deadline: Any = None,
    attach_messages_on_pause: bool = True,
) -> AgentDriveOutcome:
    """Stream one graph run under a pause-aware active-time ceiling, no-progress idle timeout, and cooperative cancellation."""
    snapshot: list[BaseMessage] = list(messages)
    config: dict[str, Any] = {"recursion_limit": AGENT_LOOP_RECURSION_LIMIT}
    if callbacks:
        config["callbacks"] = list(callbacks)

    budget_deadline = _budget_deadline(workflow_deadline)
    started_at = time.monotonic()
    paused_at_start = _paused_seconds(budget_deadline)
    last_activity_at = started_at
    paused_at_last_activity = paused_at_start

    async def _consume() -> None:
        nonlocal last_activity_at, paused_at_last_activity
        async for mode, data in graph.astream(
            {"messages": list(messages)},
            config=config,
            stream_mode=["values", "messages"],
        ):
            last_activity_at = time.monotonic()
            paused_at_last_activity = _paused_seconds(budget_deadline)
            if mode == "values" and isinstance(data, dict) and isinstance(data.get("messages"), list):
                snapshot[:] = data["messages"]

    def _active_seconds() -> float:
        paused_during_run = max(0.0, _paused_seconds(budget_deadline) - paused_at_start)
        return max(0.0, (time.monotonic() - started_at) - paused_during_run)

    def _idle_seconds() -> float:
        paused_since_activity = max(0.0, _paused_seconds(budget_deadline) - paused_at_last_activity)
        return max(0.0, (time.monotonic() - last_activity_at) - paused_since_activity)

    if _is_canceled(cancel_event):
        raise asyncio.CancelledError()
    run_task = asyncio.create_task(_consume())
    cancel_task = (
        asyncio.create_task(cancel_event.wait())
        if cancel_event is not None and hasattr(cancel_event, "wait")
        else None
    )
    waiters = {run_task} if cancel_task is None else {run_task, cancel_task}
    try:
        while True:
            remaining = None if budget_seconds is None else float(budget_seconds) - _active_seconds()
            if remaining is not None and remaining <= 0:
                run_task.cancel()
                await asyncio.gather(run_task, return_exceptions=True)
                return AgentDriveOutcome(
                    messages=list(snapshot),
                    budget_exhausted=True,
                    active_seconds=_active_seconds(),
                    idle_seconds=_idle_seconds(),
                )
            idle_remaining = (
                None if idle_timeout_seconds is None else float(idle_timeout_seconds) - _idle_seconds()
            )
            if idle_remaining is not None and idle_remaining <= 0:
                run_task.cancel()
                await asyncio.gather(run_task, return_exceptions=True)
                return AgentDriveOutcome(
                    messages=list(snapshot),
                    idle_timeout_exhausted=True,
                    active_seconds=_active_seconds(),
                    idle_seconds=_idle_seconds(),
                )
            caps = [c for c in (remaining, idle_remaining) if c is not None]
            wait_timeout = None if not caps else min(min(caps), _BUDGET_POLL_SECONDS)
            done, _pending = await asyncio.wait(waiters, timeout=wait_timeout, return_when=asyncio.FIRST_COMPLETED)
            if cancel_task is not None and cancel_task in done:
                run_task.cancel()
                await asyncio.gather(run_task, return_exceptions=True)
                raise asyncio.CancelledError()
            if run_task not in done:
                continue
            try:
                run_task.result()
            except RepeatedInvalidToolCallStop as guard_stop:
                return AgentDriveOutcome(
                    messages=list(snapshot),
                    active_seconds=_active_seconds(),
                    idle_seconds=_idle_seconds(),
                    guard_stop=guard_stop,
                )
            except Exception as error:
                if attach_messages_on_pause and is_pause_request(error):
                    error.basil_agent_messages = serialize_agent_messages(
                        [*snapshot, *getattr(error, "basil_pending_messages", ())]
                    )
                raise
            return AgentDriveOutcome(
                messages=list(snapshot),
                active_seconds=_active_seconds(),
                idle_seconds=_idle_seconds(),
            )
    except asyncio.CancelledError:
        run_task.cancel()
        await asyncio.gather(run_task, return_exceptions=True)
        raise
    finally:
        if cancel_task is not None and not cancel_task.done():
            cancel_task.cancel()
            await asyncio.gather(cancel_task, return_exceptions=True)


def _initial_families(context: Optional[dict[str, Any]]) -> list[str]:
    supervision = context.get("delegated_supervision") if isinstance(context, dict) else None
    if isinstance(supervision, dict) and str(supervision.get("delegated_agent_run_id") or "").strip():
        return ["delegation"]
    return []


def _initial_messages(
    state: Any,
    prior_thread: Any = None,
    langchain_llm: Any = None,
    runtime_context: str = "",
    history_budget: Optional[int] = None,
) -> list[BaseMessage]:
    resume_input = getattr(state, "agent_resume_input", None)
    if resume_input is not None:
        seeded = seed_resumed_messages(
            getattr(state, "agent_messages", None),
            resume_input,
            getattr(state, "agent_pending_tool_call_id", None),
        )
        if seeded:
            context = getattr(state, "context", None)
            if isinstance(context, dict) and context.pop(RESUME_MODEL_SWITCH_KEY, False):
                # Another model continues this conversation, so it gets the provider-neutral form: plain text and tool calls only
                seeded = normalize_messages(seeded)
                logger.info("🔀 Continuing the interrupted conversation with a different model")
            logger.info("🔁 Resuming the paused agent conversation with %s message(s)", len(seeded))
            return seeded
    prior_messages = prepare_thread_for_model(prior_thread, langchain_llm)
    if prior_messages and history_budget:
        prior_messages = fit_prior_messages(prior_messages, history_budget).messages
    if prior_messages:
        context = getattr(state, "context", None)
        if isinstance(context, dict):
            context[CONVERSATION_THREAD_SEEDED_KEY] = True
        logger.info("🧵 Continuing the previous turn's conversation with %s message(s)", len(prior_messages))
    turn_text = format_chain_context(state)
    if runtime_context:
        turn_text = f"{runtime_context}\n\n{turn_text}"
    return [*prior_messages, mark_turn_input(HumanMessage(content=turn_text))]


def _synthesis_input(messages: Sequence[BaseMessage]) -> str:
    """The current request, preceded by a short recap when earlier turns are in the conversation."""
    text = strip_runtime_context(turn_input_text(messages))
    index = turn_input_index(messages)
    if not index:
        return text
    recap = render_thread_recap(messages[:index])
    return f"{recap}\n\n{text}" if recap else text


async def _checklist_section(context: Optional[dict[str, Any]], budget_tokens: Optional[int]) -> str:
    """The bounded checklist block for this turn; empty when the chain has no checklist or the store is unavailable."""
    if context is None:
        return ""
    try:
        from api.dependencies import get_sqlite_knowledge_service

        from ..runtime.agent_checklist_service import AgentChecklistService

        return await AgentChecklistService(get_sqlite_knowledge_service()).prompt_section(context, prompt_budget_tokens=budget_tokens)
    except Exception as checklist_error:
        logger.debug("Skipping the checklist block: %s", checklist_error)
        return ""


async def _authority_section(context: Optional[dict[str, Any]], budget_tokens: Optional[int]) -> str:
    """What the user already told the agent on this chain, for a turn that a schedule or the agent started; empty for every other turn or when the store is unavailable."""
    if context is None:
        return ""
    try:
        from api.dependencies import get_sqlite_knowledge_service

        from ..runtime.agent_authority_prompt import authority_section

        return await authority_section(get_sqlite_knowledge_service(), context, prompt_budget_tokens=budget_tokens)
    except Exception as authority_error:
        logger.debug("Skipping the authority block: %s", authority_error)
        return ""


async def _independence_section(context: Optional[dict[str, Any]], budget_tokens: Optional[int]) -> str:
    """The user's independence setting for this chain; empty for Balanced or when the store is unavailable."""
    if context is None:
        return ""
    try:
        from api.dependencies import get_sqlite_knowledge_service

        from ..runtime.agent_independence_prompt import independence_section

        return await independence_section(get_sqlite_knowledge_service(), context, prompt_budget_tokens=budget_tokens)
    except Exception as independence_error:
        logger.debug("Skipping the independence section: %s", independence_error)
        return ""


async def _work_ledger_section(state: Any, context: Optional[dict[str, Any]]) -> str:
    """Passive, bounded cross-session overlap summary; returns '' when no active work in other sessions overlaps."""
    if context is None:
        return ""
    try:
        from api.dependencies import get_sqlite_knowledge_service
        from api.services.entity_graph.turn_context import build_work_ledger_prompt_section

        root_task_id = context.get("root_task_id") or context.get("agent_task_id")
        prompt = str(getattr(state, "original_prompt", "") or getattr(state, "transcribed_prompt", "") or "")
        refs = context.get("reference_paths") or []
        return await build_work_ledger_prompt_section(
            get_sqlite_knowledge_service(),
            root_task_id=str(root_task_id) if root_task_id else None,
            user_prompt=prompt,
            reference_paths=refs if isinstance(refs, (list, tuple)) else (),
        )
    except Exception as ledger_error:
        logger.debug("Skipping passive work ledger context: %s", ledger_error)
        return ""


async def run_agent_loop(request: AgentRunRequest) -> AgentRunResult:
    """Run the whole task as one conversation and return the aggregate outcome."""
    state = request.state
    context = state.context if isinstance(state.context, dict) else None
    deadline = deadline_from_context(state.context)
    if context is not None:
        context.setdefault(AGENT_RUN_STARTED_AT_KEY, time.time())

    tracker = ToolSurfaceTracker(
        state.available_tools.tools,
        initial_families=_initial_families(context),
        context=context,
    )
    window_tokens = await resolve_context_window_tokens(request.langchain_llm, context)
    budget_tokens = prompt_budget_tokens(request.langchain_llm, window_tokens)
    system_prompt_text = resolve_system_prompt_text(request, budget_tokens)
    if context is not None and window_tokens:
        # The context assembler sizes the turn text from the window of the model that is about to run, not from its fixed default.
        context["context_window"] = window_tokens
    from_schedule = context is not None and context.get("origin_type") == "scheduled_task"
    from .execution_options import (
        build_surface_context_prompt_section,
        extract_execution_options,
        extract_surface_context,
    )

    exec_opts = extract_execution_options(context)
    skip_rules_active = bool(exec_opts.get("skip_standing_rules")) and not bool(
        getattr(state, "escalated_to_full_pipeline", False)
        or (isinstance(context, dict) and context.get("escalated_to_full_pipeline"))
    )
    standing_rules_section = request.standing_rules_section
    standing_rules_fingerprint = request.standing_rules_fingerprint
    if not skip_rules_active and not standing_rules_section and standing_rules_fingerprint is None:
        try:
            from api.dependencies import get_sqlite_knowledge_service
            from ..runtime.agent_standing_rules_service import AgentStandingRulesService

            standing_rules_section, standing_rules_fingerprint = await AgentStandingRulesService(
                get_sqlite_knowledge_service()
            ).load_for_turn(context, prompt_budget_tokens=budget_tokens)
        except Exception:
            standing_rules_section, standing_rules_fingerprint = "", None
    checklist_section = await _checklist_section(context, budget_tokens)
    authority_section = await _authority_section(context, budget_tokens)
    independence_section = await _independence_section(context, budget_tokens)
    work_ledger_section = await _work_ledger_section(state, context)
    delegation_gated = is_delegation_gated(exec_opts)
    surface_context_section = build_surface_context_prompt_section(
        extract_surface_context(context), delegation_gated=delegation_gated
    )
    messages = _initial_messages(
        state,
        request.prior_thread,
        request.langchain_llm,
        runtime_context=build_runtime_context(
            request,
            checklist_section,
            standing_rules_section,
            work_ledger_section,
            surface_context_section,
            authority_section=authority_section,
            independence_section=independence_section,
        ),
        history_budget=history_budget_tokens(budget_tokens, scheduled=from_schedule),
    )
    final_input = _synthesis_input(messages)
    await emit_activity_phase(
        state,
        phase="staged_tool_loading",
        lifecycle_state="in_progress",
        title="Loading execution tools",
        source="agent_loop_runner",
    )

    model_id = context.get("model_id") if context is not None else None
    max_active_seconds = agent_run_max_active_seconds(model_id)
    idle_timeout_seconds = float(agent_run_idle_timeout_seconds(model_id))
    budget_seconds = float(max_active_seconds)
    can_start = True
    if deadline is not None:
        if deadline.can_start_execution(per_pass_cap_seconds=max_active_seconds):
            budget_seconds = deadline.execution_seconds_available(per_pass_cap_seconds=max_active_seconds)
        else:
            can_start = False
            if context is not None:
                context["workflow_deadline_evidence"] = deadline_evidence(
                    deadline,
                    reason="insufficient_remaining_time_for_agent_run",
                )
            logger.warning("Skipping the agent run due to workflow deadline")

    flags = AgentRunFlags()

    def _report_surface(surface_tools: list[Any]) -> None:
        stage = "expanded" if tracker.loaded_families else "core"
        logger.info(
            "[AgentTelemetry] staged-tool-surface "
            f"stage={stage} loaded_families={tracker.loaded_families} "
            f"initial_tool_count={tracker.core_tool_count} expanded_tool_count={len(surface_tools)} "
            f"all_tool_count={len(tracker.all_tools)} expansion_count={len(tracker.loaded_families)}"
        )
        _log_prompt_tool_surface_telemetry(
            langchain_llm=request.langchain_llm,
            tools=surface_tools,
            system_prompt_text=system_prompt_text,
            staged_tool_metadata={
                "stage": stage,
                "loaded_families": list(tracker.loaded_families),
                "family_count": len(tracker.loaded_families),
                "initial_tool_count": tracker.core_tool_count,
                "expanded_tool_count": len(surface_tools),
                "expansion_count": len(tracker.loaded_families),
            },
        )

    async def _announce_connection(lifecycle_state: str, title: str) -> None:
        await emit_activity_phase(
            state,
            phase="model_connection",
            lifecycle_state=lifecycle_state,
            title=title,
            source="agent_loop_runner",
        )

    nudge_middleware: Optional[CompletionNudgeMiddleware] = None
    checklist_gate_middleware: Optional[ChecklistGateMiddleware] = None
    if can_start:
        if budget_tokens:
            logger.info("📏 Prompt budget %s tokens for a %s-token context window", budget_tokens, window_tokens)
        agent_task_id = str((context or {}).get("agent_task_id") or "").strip()
        # The routes that take a note or a message of decisions size it to this run's model, and look the budget up by the turn's id or its chain root's.
        remember_prompt_budget((agent_task_id, str((context or {}).get("root_task_id") or "")), budget_tokens)
        run_control = run_control_for(agent_task_id) if agent_task_id else None
        if agent_task_id:
            clear_run_ended(agent_task_id)
        broadcast = getattr((context or {}).get("websocket_manager"), "broadcast", None)
        nudge_middleware = CompletionNudgeMiddleware(tracker, flags)
        checklist_gate_middleware = ChecklistGateMiddleware(flags)
        standing_rules_middleware = StandingRulesMiddleware(
            flags,
            initial_fingerprint=standing_rules_fingerprint,
            prompt_budget_tokens=budget_tokens,
        )
        display_label = model_display_label(request.langchain_llm, context)
        is_cloud = _is_cloud_model(request.langchain_llm, model_id)
        stream_activity = _ModelStreamActivityCallback()
        connection_control = register_connection_control(agent_task_id) if agent_task_id else None
        connection_wait = ConnectionWait(
            notify=_announce_connection,
            agent_task_id=agent_task_id or None,
            model_label=display_label,
            control=connection_control,
        )
        run_callbacks = [*(list(request.live_callbacks) if request.live_callbacks else []), stream_activity]
        graph = build_agent_loop_graph(
            langchain_llm=request.langchain_llm,
            tools=prepare_agent_tools(tracker.registered_tools()),
            system_prompt_text=system_prompt_text,
            middleware=[
                *([RunControlMiddleware(run_control, agent_task_id, broadcast)] if run_control is not None else []),
                ProgressBridgeMiddleware(request.live_callbacks),
                *([DelegationGateMiddleware()] if delegation_gated else []),
                ToolSurfaceMiddleware(tracker, on_surface_change=_report_surface),
                ModelRecoveryMiddleware(
                    flags,
                    completed_model_calls=count_ai_messages(current_turn_messages(messages)),
                    prompt_budget_tokens=budget_tokens,
                    context_window_tokens=window_tokens,
                    model_label=display_label,
                    connection=connection_wait,
                    pause_when_connection_lost=True,
                    summarize_history=True,
                    stream_activity=stream_activity.last_activity,
                    stream_idle_timeout_seconds=CLOUD_STREAM_READ_TIMEOUT_SECONDS if is_cloud else None,
                    first_call_connection_wait_seconds=FIRST_CALL_CONNECTION_WAIT_SECONDS if is_cloud else None,
                    fallback_model_label=request.fallback_model_label if is_cloud else None,
                ),
                nudge_middleware,
                checklist_gate_middleware,
                standing_rules_middleware,
            ],
        )
        runtime_context_token = set_current_agent_context(state.context)
        undelivered_notes: list[Any] = []
        if run_control is not None:
            run_control.attach()
        try:
            with bind_stream_activity_recorder(stream_activity.touch):
                outcome = await drive_agent_loop(
                    graph,
                    messages,
                    callbacks=run_callbacks,
                    cancel_event=request.cancel_event,
                    budget_seconds=budget_seconds,
                    idle_timeout_seconds=idle_timeout_seconds,
                    workflow_deadline=deadline,
                )
        except Exception as pause_error:
            if is_pause_request(pause_error):
                pause_error.basil_system_prompt_text = system_prompt_text
            raise
        finally:
            # Whatever ended the run (finished, canceled, out of time, a guard stop, a pause, or an error), no tool call of it is running any more. A tool call that was cut off never reports its own end, because cancellation skips the tool callbacks, so its heartbeat would otherwise keep announcing "Still working" long after the run moved on.
            _stop_live_tool_runs(request.live_callbacks)
            if agent_task_id:
                unregister_connection_control(agent_task_id, connection_control)
                await notify_connection_state_cleared(agent_task_id)
            reset_current_agent_context(runtime_context_token)
            if run_control is not None:
                undelivered_notes = run_control.detach()
                discard_run_control(agent_task_id, run_control)
                mark_run_ended(agent_task_id)
        if undelivered_notes:
            await record_undelivered_notes(agent_task_id, undelivered_notes, broadcast)
    else:
        outcome = AgentDriveOutcome(messages=list(messages))

    turn_messages = current_turn_messages(outcome.messages)
    steps = messages_to_intermediate_steps(turn_messages)
    exit_reason = "completed"
    if not can_start:
        exit_reason = "workflow_deadline_skipped"
        result: dict[str, Any] = {"output": "", "intermediate_steps": steps, "execution_timed_out": True}
    elif outcome.guard_stop is not None:
        exit_reason = "tool_repetition_guard"
        logger.warning(
            "🛑 Tool repetition guard stopped the run: tool=%s repeat_count=%s",
            outcome.guard_stop.tool_name,
            outcome.guard_stop.repeat_count,
        )
        result = {
            "output": outcome.guard_stop.agent_output,
            "intermediate_steps": steps,
            "tool_repetition_guard_stop": outcome.guard_stop.diagnostic,
        }
    elif outcome.idle_timeout_exhausted:
        exit_reason = "idle_timeout"
        logger.warning(
            "⏱️ Agent run stopped after %.1fs with no progress (limit %.1fs, active %.1fs)",
            outcome.idle_seconds,
            idle_timeout_seconds,
            outcome.active_seconds,
        )
        result = {
            "output": idle_time_limit_message(idle_timeout_seconds),
            "intermediate_steps": steps,
            "execution_timed_out": True,
            "idle_timeout_exhausted": {
                "idle_timeout_seconds": idle_timeout_seconds,
                "idle_seconds": round(outcome.idle_seconds, 1),
                "active_seconds": round(outcome.active_seconds, 1),
            },
        }
    elif outcome.budget_exhausted:
        exit_reason = "active_budget_exhausted"
        logger.warning(
            "⏱️ Agent run budget exhausted: %.1fs active of %.1fs allowed",
            outcome.active_seconds,
            budget_seconds,
        )
        result = {
            "output": active_time_limit_message(budget_seconds),
            "intermediate_steps": steps,
            "execution_timed_out": True,
            "pass_budget_exhausted": {
                "budget_seconds": budget_seconds,
                "active_seconds": round(outcome.active_seconds, 1),
            },
        }
    else:
        result = {
            "output": final_agent_output(turn_messages),
            "intermediate_steps": steps,
            **flags.as_result_fields(),
        }

    logger.info(
        "[AgentTelemetry] run-exit exit_reason=%s active_s=%.1f idle_s=%.1f tool_steps=%s "
        "handoff_check_triggered=%s handoff_check_acted=%s checklist_gate_rejections=%s",
        exit_reason,
        outcome.active_seconds,
        outcome.idle_seconds,
        len(steps),
        bool(nudge_middleware.handoff_check_used) if nudge_middleware is not None else False,
        bool(nudge_middleware.handoff_check_acted) if nudge_middleware is not None else False,
        int(checklist_gate_middleware.gate.rejections) if checklist_gate_middleware is not None else 0,
    )

    # If an ephemeral surface-steering run invoked any mutating or external tool, promote it to a visible task chain.
    if exec_opts.get("ephemeral_if_read_only") and steps:
        _READ_ONLY_WORK_LEDGER_ACTIONS = {
            "steer_view", "query_view", "list_schema", "find_related_work", "propose_delegation", "draft_reply",
        }
        did_mutate_or_external = False
        for step in steps:
            action_obj = step[0] if isinstance(step, (tuple, list)) and step else None
            tool_name = str(getattr(action_obj, "tool", "") or "")
            tool_input = getattr(action_obj, "tool_input", None)
            if tool_name != "work_ledger":
                # A gated run could not execute any other tool, so a refused call is not work that happened.
                if delegation_gated:
                    continue
                did_mutate_or_external = True
                break
            wl_action = str(tool_input.get("action") or "") if isinstance(tool_input, dict) else ""
            if wl_action not in _READ_ONLY_WORK_LEDGER_ACTIONS:
                did_mutate_or_external = True
                break
        if did_mutate_or_external:
            try:
                from api.dependencies import get_sqlite_knowledge_service
                from .execution_options import promote_ephemeral_task_sync

                ks = get_sqlite_knowledge_service()
                promote_ephemeral_task_sync(
                    ks.db_path,
                    agent_task_id=context.get("agent_task_id") if isinstance(context, dict) else None,
                    root_task_id=context.get("root_task_id") if isinstance(context, dict) else None,
                )
            except Exception:
                pass

    await emit_activity_phase(
        state,
        phase="staged_tool_loading",
        lifecycle_state="completed",
        title="Execution tools ready",
        source="agent_loop_runner",
    )
    if _is_canceled(request.cancel_event):
        raise asyncio.CancelledError()

    return AgentRunResult(
        result=result,
        loaded_families=list(tracker.loaded_families),
        intermediate_steps=steps,
        agent_output=str(result.get("output") or ""),
        final_input=final_input,
        messages=list(outcome.messages),
        surface_tools=tracker.surface_tools(),
        system_prompt_text=system_prompt_text,
    )


class FinalizerRecoveryAgent:
    """Run the finalizer-recovery prompt as its own short loop behind the ``ainvoke`` shape recovery expects."""

    def __init__(
        self,
        *,
        langchain_llm: Any,
        tools: Sequence[Any],
        system_prompt_text: str,
        cancel_event: Any,
        budget_seconds: Optional[float],
        workflow_deadline: Any = None,
    ) -> None:
        self.langchain_llm = langchain_llm
        self.tools = list(tools)
        self.system_prompt_text = system_prompt_text
        self.cancel_event = cancel_event
        self.budget_seconds = budget_seconds
        self.workflow_deadline = workflow_deadline

    async def ainvoke(self, inputs: dict[str, Any], config: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        callbacks = list((config or {}).get("callbacks") or [])
        graph = build_agent_loop_graph(
            langchain_llm=self.langchain_llm,
            tools=prepare_agent_tools(self.tools),
            system_prompt_text=self.system_prompt_text,
            middleware=[
                ProgressBridgeMiddleware(callbacks),
                ModelRecoveryMiddleware(AgentRunFlags(), completed_model_calls=1),
            ],
        )
        outcome = await drive_agent_loop(
            graph,
            [HumanMessage(content=str(inputs.get("input") or ""))],
            callbacks=callbacks,
            cancel_event=self.cancel_event,
            budget_seconds=self.budget_seconds,
            workflow_deadline=self.workflow_deadline,
            attach_messages_on_pause=False,
        )
        return {
            "output": final_agent_output(outcome.messages),
            "intermediate_steps": messages_to_intermediate_steps(outcome.messages),
        }
