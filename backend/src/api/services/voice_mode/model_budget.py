"""What a model can take in and give back, and every Voice Mode size that follows from it. Nothing in Voice Mode caps results, history or answers at a number picked for one machine: each size is a share of the chosen model's own prompt budget or output budget, the way the agent loop sizes notes, with the smallest values this feature has always used as the floor for a model with a small window."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from api.core.models.reasoning.model_runtime_profile import get_langchain_max_output_tokens, resolve_runtime_model_profile
from api.core.models.structured_call_budget import structured_call_seconds, structured_output_tokens
from api.services.agent_processing.lifecycle.execution_graph.context_window_budget import CHARS_PER_TOKEN_ESTIMATE, prompt_budget_tokens
from api.services.agent_processing.lifecycle.execution_graph.run_note_limits import ABSOLUTE_MAX_NOTE_CHARS, UNKNOWN_PROMPT_BUDGET_TOKENS

# The most of the prompt budget one lookup result, and the kept conversation history, may each take. The rest is left for the system prompt, the tools, the turn context and the model's own work. Same share the agent loop gives one note.
TOOL_RESULT_SHARE = 0.25
HISTORY_SHARE = 0.25
# What one lookup record costs once it is slimmed to a title, a date, an open value and an excerpt, which sets how many records a result can carry.
RECORD_CHARS = 700
# Prompt tokens that pay for one recent task in the turn context, and for one earlier spoken line.
TOKENS_PER_CONTEXT_TASK = 1_500
TOKENS_PER_EXCHANGE_LINE = 1_000
# The values Voice Mode used before sizes followed the model. A small local window still gets these, and a larger one only ever gets more.
FLOOR_TOOL_RESULT_CHARS = 4_000
FLOOR_HISTORY_CHARS = 6_000
FLOOR_LOOKUP_RESULTS = 8
FLOOR_EXCERPT_CHARS = 280
FLOOR_CONTEXT_TASKS = 8
FLOOR_EXCHANGE_LINES = 6
FLOOR_EXCHANGE_LINE_CHARS = 200
# Bounds on what is drawn on screen or sent over the local connection, however large the model.
CEILING_LOOKUP_RESULTS = 100
CEILING_CONTEXT_TASKS = 60
CEILING_EXCHANGE_LINES = 40
CEILING_EXCERPT_CHARS = 1_200


def model_output_budget(model: Any) -> int:
    """The most the model itself can emit, from its registry entry, or the repository's conservative default when it declares none. A reasoning model spends part of its output on thinking before it answers, so a budget sized for the answer alone fails the call. A model stops when it is done, so the ceiling costs nothing for one that answers directly, and the time limit on each call bounds a long think."""
    return structured_output_tokens(model)


def _between(value: int, floor: int, ceiling: int) -> int:
    return max(floor, min(ceiling, value))


@dataclass(frozen=True)
class VoiceBudget:
    """The sizes one orchestrator turn works to, all from the model it runs on."""

    output_tokens: int
    # How long one call to this model may take, from the time it needs to write its whole output budget.
    call_seconds: float
    prompt_tokens: int
    # The longest written answer one turn can produce, which is all the model can emit.
    answer_chars: int
    # One lookup result, and how many records and how much excerpt per record it carries.
    tool_result_chars: int
    lookup_results: int
    excerpt_chars: int
    # The conversation history kept between turns.
    history_chars: int
    # How many recent tasks and earlier spoken lines the turn context lists, and how much of each line.
    context_tasks: int
    exchange_lines: int
    exchange_line_chars: int


def default_voice_budget() -> VoiceBudget:
    """The budget for a caller that has no model in hand: the unknown-window default, which is still derived and never a fixed list of numbers."""
    return voice_budget(None)


def voice_budget(model: Any) -> VoiceBudget:
    """Derive every Voice Mode size from the model's own context window and output limit. A model that declares no window gets the repository's unknown-window default, so it is never sized from nothing."""
    profile = resolve_runtime_model_profile(model)
    output_tokens = get_langchain_max_output_tokens(profile, model)
    prompt_tokens = prompt_budget_tokens(model, profile.context_window) or UNKNOWN_PROMPT_BUDGET_TOKENS
    prompt_chars = prompt_tokens * CHARS_PER_TOKEN_ESTIMATE
    tool_result_chars = _between(int(prompt_chars * TOOL_RESULT_SHARE), FLOOR_TOOL_RESULT_CHARS, ABSOLUTE_MAX_NOTE_CHARS)
    lookup_results = _between(tool_result_chars // RECORD_CHARS, FLOOR_LOOKUP_RESULTS, CEILING_LOOKUP_RESULTS)
    history_chars = _between(int(prompt_chars * HISTORY_SHARE), FLOOR_HISTORY_CHARS, ABSOLUTE_MAX_NOTE_CHARS)
    exchange_lines = _between(prompt_tokens // TOKENS_PER_EXCHANGE_LINE, FLOOR_EXCHANGE_LINES, CEILING_EXCHANGE_LINES)
    return VoiceBudget(
        output_tokens=output_tokens,
        call_seconds=structured_call_seconds(output_tokens),
        prompt_tokens=prompt_tokens,
        answer_chars=_between(int(output_tokens * CHARS_PER_TOKEN_ESTIMATE), FLOOR_TOOL_RESULT_CHARS, ABSOLUTE_MAX_NOTE_CHARS),
        tool_result_chars=tool_result_chars,
        lookup_results=lookup_results,
        excerpt_chars=_between(tool_result_chars // lookup_results - 150, FLOOR_EXCERPT_CHARS, CEILING_EXCERPT_CHARS),
        history_chars=history_chars,
        context_tasks=_between(prompt_tokens // TOKENS_PER_CONTEXT_TASK, FLOOR_CONTEXT_TASKS, CEILING_CONTEXT_TASKS),
        exchange_lines=exchange_lines,
        exchange_line_chars=_between(history_chars // exchange_lines, FLOOR_EXCHANGE_LINE_CHARS, tool_result_chars),
    )
