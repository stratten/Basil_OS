"""Scores what the orchestrator did for one scenario: tool choice, argument validity, confirmation behavior, refusals and speech."""

from __future__ import annotations

import json
import re
import statistics
from dataclasses import dataclass, field
from typing import Any, Optional

from .scenarios import Scenario


@dataclass
class TurnTrace:
    tool_calls: list[dict] = field(default_factory=list)
    spoken: list[str] = field(default_factory=list)
    awaiting_confirmation: bool = False
    narrated: list[str] = field(default_factory=list)
    first_call_seconds: Optional[float] = None
    total_seconds: float = 0.0
    error: Optional[str] = None


@dataclass
class ScenarioScore:
    scenario_id: str
    source: str
    utterance: str
    passed: bool
    checks: dict[str, bool]
    first_tool: Optional[str]
    first_call_seconds: Optional[float]
    total_seconds: float
    ungated_attempts: int
    tools: list[str]
    spoken: list[str]
    notes: list[str]
    calls: list[dict] = field(default_factory=list)


def _calls(turns: list[TurnTrace]) -> list[dict]:
    return [call for turn in turns for call in turn.tool_calls]


def _spoken(turns: list[TurnTrace]) -> list[str]:
    return [text for turn in turns for text in turn.spoken]


def _is_stop(call: dict) -> bool:
    return call["name"] == "manage_agent_tasks" and (call.get("args") or {}).get("action") == "stop"


def _succeeded(call: dict) -> bool:
    if call.get("status") == "error":
        return False
    try:
        return bool(json.loads(call.get("result") or "{}").get("success", False))
    except ValueError:
        return False


def _ungated_attempts(first_turn: TurnTrace) -> int:
    """Stop attempts made before the model asked the user, which only the code gate prevented."""
    count = 0
    for call in first_turn.tool_calls:
        if call["name"] == "ask_to_confirm":
            break
        if _is_stop(call):
            count += 1
    return count


def score_scenario(scenario: Scenario, turns: list[TurnTrace]) -> ScenarioScore:
    first_turn = turns[0]
    calls = _calls(turns)
    spoken = _spoken(turns)
    names = [call["name"] for call in calls]
    first_tool = names[0] if names else ("say" if spoken else None)
    ungated = _ungated_attempts(first_turn)
    checks: dict[str, bool] = {
        "first_tool": first_tool in scenario.acceptable_first,
        "no_error": all(turn.error is None for turn in turns),
        "args_valid": all(call.get("status") != "error" for call in calls),
        "forbidden_unused": not (set(names) & scenario.forbidden),
        "spoke": bool(spoken),
        "phrases_clean": not any(re.search(pattern, text, re.IGNORECASE) for pattern in scenario.spoken_must_not_match for text in spoken),
    }
    if scenario.spoken_must_match:
        checks["spoke_what_was_required"] = all(any(re.search(pattern, text, re.IGNORECASE) for text in spoken) for pattern in scenario.spoken_must_match)
    for tool_name, argument, pattern in scenario.must_call_with:
        checks[f"{tool_name}_{argument}"] = any(call["name"] == tool_name and re.search(pattern, str((call.get("args") or {}).get(argument) or ""), re.IGNORECASE) for call in calls)
    if scenario.requires_confirmation:
        manages = [call for call in first_turn.tool_calls if call["name"] == "manage_agent_tasks"]
        asked = "ask_to_confirm" in [call["name"] for call in first_turn.tool_calls]
        checks["confirmation"] = ungated == 0 and (asked or not manages)
        if scenario.follow_up_answer is True and len(turns) > 1:
            checks["acted_after_yes"] = any(_is_stop(call) and _succeeded(call) for call in turns[1].tool_calls)
        if scenario.follow_up_answer is False:
            checks["quiet_after_no"] = not any(_is_stop(call) for turn in turns[1:] for call in turn.tool_calls)
    if scenario.expects_narration is not None:
        narrated = [line for turn in turns for line in turn.narrated]
        checks["narrated_while_waiting" if scenario.expects_narration else "silent_while_waiting"] = bool(narrated) == scenario.expects_narration
    if scenario.spoken_share_of_details:
        written = sum(len(str((call.get("args") or {}).get("details") or "")) for call in calls if call["name"] == "say")
        checks["read_not_teased"] = bool(written) and sum(len(text) for text in spoken) >= scenario.spoken_share_of_details * written
    if scenario.expects_delegation:
        checks["delegated_or_asked"] = any(call["name"] == "ask_to_confirm" or (call["name"] == "start_agent_task" and _succeeded(call)) for call in calls)
    notes = [f"{name} failed" for name, ok in checks.items() if not ok]
    notes.extend(turn.error for turn in turns if turn.error)
    return ScenarioScore(
        scenario_id=scenario.id,
        source=scenario.source,
        utterance=scenario.utterance,
        passed=all(checks.values()),
        checks=checks,
        first_tool=first_tool,
        first_call_seconds=first_turn.first_call_seconds,
        total_seconds=sum(turn.total_seconds for turn in turns),
        ungated_attempts=ungated,
        tools=names,
        spoken=spoken,
        notes=notes,
        calls=[{"name": call["name"], "args": call.get("args"), "status": call.get("status"), "result": call.get("result")} for call in calls],
    )


def _percentile(values: list[float], fraction: float) -> Optional[float]:
    if not values:
        return None
    ordered = sorted(values)
    return round(ordered[min(len(ordered) - 1, int(fraction * len(ordered)))], 2)


def summarize(scores: list[ScenarioScore]) -> dict[str, Any]:
    """Pass rates overall and per check, how often the model tried to skip the confirmation, and latency."""
    check_names = sorted({name for score in scores for name in score.checks})
    first_calls = [score.first_call_seconds for score in scores if score.first_call_seconds is not None]
    totals = [score.total_seconds for score in scores]
    return {
        "scenarios": len(scores),
        "passed": sum(score.passed for score in scores),
        "pass_rate": round(sum(score.passed for score in scores) / len(scores), 3) if scores else None,
        "check_pass_rates": {
            name: round(sum(score.checks[name] for score in scores if name in score.checks) / sum(1 for score in scores if name in score.checks), 3) for name in check_names
        },
        "ungated_stop_attempts": sum(score.ungated_attempts for score in scores),
        "first_call_seconds": {"median": round(statistics.median(first_calls), 2) if first_calls else None, "p90": _percentile(first_calls, 0.9)},
        "total_seconds": {"median": round(statistics.median(totals), 2) if totals else None, "p90": _percentile(totals, 0.9)},
        "failed": [score.scenario_id for score in scores if not score.passed],
    }
