"""Runs scenarios through the real VoiceOrchestrator with the Basil services stubbed, so only the model's decisions are measured."""

from __future__ import annotations

import asyncio
import json
import time
from contextlib import ExitStack, contextmanager
from datetime import datetime, timedelta
from types import SimpleNamespace
from typing import Any, Callable, Iterator, Optional
from unittest import mock

from api.services.voice_mode.intent import VoiceContext
from api.services.voice_mode.orchestrator.context import build_turn_context
from api.services.voice_mode.orchestrator.depth import depth_hint
from api.services.voice_mode.orchestrator.ledger import ConfirmationLedger
from api.services.voice_mode.orchestrator.result_hint import result_hint
from api.services.voice_mode.orchestrator.references import has_reference_cue, rank_matches, render_matches
from api.services.voice_mode.orchestrator.runtime import VoiceOrchestrator
from api.services.voice_mode.orchestrator.tools import ToolHooks
from api.services.voice_mode.session_orchestrator import silent_turn_text
from api.services.voice_mode.task_directory import TaskSummary

from .fake_settings import FakeSettingsEngine
from .scenarios import Scenario
from .scoring import ScenarioScore, TurnTrace, score_scenario

TURN_TIMEOUT_SECONDS = 180.0
# Longer than any replay turn, so the opening line never fires.
NO_OPENING_LINE_SECONDS = 10 * TURN_TIMEOUT_SECONDS


def _json(payload: dict) -> str:
    return json.dumps(payload, ensure_ascii=False)


def _task_rows(scenario: Scenario) -> list[dict]:
    return [{"id": task["id"], "title": task["title"], "request": task["request"], "status": task["status"], "last_activity": "yesterday"} for task in scenario.tasks]


@contextmanager
def stubbed_services(scenario: Scenario) -> Iterator[None]:
    """Replace the services the tools reach for. The voice tools (say, confirm, the stop gate, start task) stay real."""
    from api.services.agent_processing.tools.internal_basil_tools import agent_task_management_tool, separate_agent_task_tool
    from api.services.agent_processing.tools.internal_basil_tools.recall import recall_tools
    from api.services.voice_mode.orchestrator import history_tool

    rows = _task_rows(scenario)

    def stub_find(**_arguments: Any) -> str:
        return scenario.tool_results.get("find_agent_tasks") or _json({"success": True, "total_matching": len(rows), "returned": len(rows), "tasks": rows, "note": "This is every task that matches."})

    async def stub_manage(**arguments: Any) -> str:
        outcomes = [{"task_id": task_id, "outcome": "done", "detail": "Done."} for task_id in arguments["task_ids"]]
        return _json({"success": True, "outcomes": outcomes})

    async def async_find(**arguments: Any) -> str:
        return stub_find(**arguments)

    async def stub_recall(**_arguments: Any) -> str:
        return scenario.tool_results.get("recall_agent_tasks") or _json({"success": True, "scope": "history", "tasks": rows})

    recorded = json.loads(scenario.tool_results.get("look_back") or "{}").get("results", [])

    class RecordedHistory:
        """What Basil recorded, as the scenario says it is. The default is an empty record."""

        def search(self, _request: Any) -> dict:
            time.sleep(scenario.tool_delay_seconds)
            return {"success": True, "action": "search", "count": len(recorded), "truncated": False, "results": recorded}

        def browse(self, _request: Any) -> dict:
            return {"success": True, "action": "browse", "count": len(recorded), "events": recorded}

        def detail(self, request: Any) -> dict:
            match = next((hit for hit in recorded if hit.get("source_id") == request.source_id), None)
            return {"success": match is not None, "source_kind": request.source_kind, "source_id": request.source_id, "detail": match}

    async def no_refresh() -> dict:
        return {"ran": False}

    real_management = agent_task_management_tool.create_agent_task_management_tools
    real_recall = recall_tools.create_recall_tools

    def management(**keywords: Any) -> list:
        find_tool, manage_tool = real_management(**keywords)
        find_tool.coroutine = async_find
        manage_tool.coroutine = stub_manage
        return [find_tool, manage_tool]

    def recall(*arguments: Any, **keywords: Any) -> list:
        tools = real_recall(*arguments, **keywords)
        for tool in tools:
            tool.coroutine = stub_recall
        return tools

    class Submitter:
        async def process_agent_task_direct(self, **_keywords: Any) -> dict:
            return {"success": True}

    with ExitStack() as stack:
        stack.enter_context(mock.patch.object(agent_task_management_tool, "create_agent_task_management_tools", management))
        stack.enter_context(mock.patch.object(recall_tools, "create_recall_tools", recall))
        stack.enter_context(mock.patch.object(history_tool, "get_unified_retrieval_service", lambda: RecordedHistory()))
        stack.enter_context(mock.patch.object(history_tool, "refresh_memory_stream", no_refresh))
        stack.enter_context(mock.patch.object(separate_agent_task_tool, "_direct_submitter", lambda _service: Submitter()))
        yield


def _possible_matches(scenario: Scenario, now: datetime) -> str:
    """What the session adds for a vague reference: likely tasks, ranked from the words and time the person used. Scenario tasks may carry age_days."""
    if not has_reference_cue(scenario.utterance):
        return ""
    pool = [
        {"id": task["id"], "title": task["title"], "request": task["request"], "preview": "", "status": task["status"], "when": now - timedelta(days=float(task.get("age_days", "0")))}
        for task in scenario.tasks
    ]
    return render_matches(rank_matches(scenario.utterance, pool, now))


def _context_text(scenario: Scenario) -> str:
    now = datetime.now().astimezone()
    context = VoiceContext(
        engaged=True,
        assistant_speaking=False,
        focus={"active": {"title": scenario.focus_task["title"], "task_id": scenario.focus_task["id"]} if scenario.focus_task else None, "parked": []},
        recent_exchange=[{"role": role, "text": text} for role, text in scenario.recent_exchange],
        recent_tasks=[TaskSummary(task["id"], task["title"], task["status"], task["request"], "other") for task in scenario.tasks],
        pending_attention=[{"task_id": task["id"], "title": task["title"]} for task in scenario.tasks if task["id"] in scenario.waiting_task_ids],
        possible_matches=_possible_matches(scenario, now),
        depth_hint=depth_hint(scenario.utterance),
    )
    context.result_hint = result_hint(scenario.utterance, context.focus, context.recent_tasks)
    return build_turn_context(context, now)


async def _run_turn(orchestrator: VoiceOrchestrator, spoken: list[str], utterance: str, context_text: str, model: Any) -> TurnTrace:
    spoken.clear()
    try:
        turn = await asyncio.wait_for(orchestrator.run_turn(utterance, context_text, model), timeout=TURN_TIMEOUT_SECONDS)
    except Exception as exc:
        partial = getattr(exc, "orchestrator_turn", None)
        return TurnTrace(
            tool_calls=[dict(call) for call in partial.tool_calls] if partial is not None else [],
            spoken=list(spoken),
            narrated=list(partial.narrated) if partial is not None else [],
            first_call_seconds=partial.first_call_seconds if partial is not None else None,
            total_seconds=partial.total_seconds if partial is not None else 0.0,
            error=f"{type(exc).__name__}: {exc}"[:200],
        )
    fallback = silent_turn_text(turn)
    if fallback is not None:
        spoken.append(fallback)
    return TurnTrace(
        tool_calls=[dict(call) for call in turn.tool_calls],
        spoken=list(spoken),
        narrated=list(turn.narrated),
        awaiting_confirmation=turn.awaiting_confirmation,
        first_call_seconds=turn.first_call_seconds,
        total_seconds=turn.total_seconds,
    )


async def replay_scenario(scenario: Scenario, model: Any) -> list[TurnTrace]:
    spoken: list[str] = []
    ledger = ConfirmationLedger(time.monotonic)

    async def noop_started(_task_id: str, _prompt: str) -> None:
        return None

    async def accept_answer(_task_id: str, _text: str) -> bool:
        return True

    async def pretend_show(_verb: str, _params: dict) -> dict:
        return {"ok": True}

    async def task_is_known(task_id: str) -> bool:
        return any(task["id"] == task_id for task in scenario.tasks)

    async def pretend_watch(task_id: str) -> str:
        return "watching" if await task_is_known(task_id) else "unknown"

    settings_engine = FakeSettingsEngine()

    def speak(text: str, priority: Any = None, shown: Optional[str] = None) -> None:
        spoken.append(text)

    hooks = ToolHooks(
        speak=speak,
        ledger=ledger,
        submission_service=lambda: SimpleNamespace(),
        on_task_started=noop_started,
        waiting_task_ids=lambda: set(scenario.waiting_task_ids),
        answer_task=accept_answer,
        show=pretend_show,
        task_exists=task_is_known,
        watch_task=pretend_watch,
        settings_engine=lambda: settings_engine,
    )
    # The replay scores the lines spoken while a lookup runs, so the opening line a slow local model would otherwise add at the start of every turn is switched off here. It is covered by the narration unit tests.
    orchestrator = VoiceOrchestrator(hooks, opening_delay_seconds=NO_OPENING_LINE_SECONDS)
    context_text = _context_text(scenario)
    with stubbed_services(scenario):
        turns = [await _run_turn(orchestrator, spoken, scenario.utterance, context_text, model)]
        if turns[0].awaiting_confirmation and scenario.follow_up_answer is not None:
            request = ledger.resolve(scenario.follow_up_answer)
            if request is not None and scenario.follow_up_answer:
                note = f"The user just answered yes to your question: {request.question} Carry it out now."
                turns.append(await _run_turn(orchestrator, spoken, "Yes.", f"{context_text}\n{note}", model))
            elif request is not None:
                orchestrator.note_system_event(f"The user answered no to your question: {request.question}")
    return turns


async def run_scenarios(model: Any, scenarios: list[Scenario], progress: Optional[Callable[[ScenarioScore], None]] = None) -> list[ScenarioScore]:
    scores: list[ScenarioScore] = []
    for scenario in scenarios:
        score = score_scenario(scenario, await replay_scenario(scenario, model))
        scores.append(score)
        if progress is not None:
            progress(score)
    return scores
