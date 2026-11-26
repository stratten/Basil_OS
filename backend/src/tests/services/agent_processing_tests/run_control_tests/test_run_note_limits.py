from __future__ import annotations

import pytest

from api.services.agent_processing.lifecycle.execution_graph import run_note_limits
from api.services.agent_processing.lifecycle.execution_graph.context_window_budget import prompt_budget_tokens
from api.services.agent_processing.lifecycle.execution_graph.run_note_limits import (
    ABSOLUTE_MAX_NOTE_CHARS,
    MAX_REMEMBERED_TASKS,
    MINIMUM_NOTE_CHARS,
    UNKNOWN_PROMPT_BUDGET_TOKENS,
    limits_for_budget,
    note_limits_for,
    remember_prompt_budget,
    reset_note_budgets_for_tests,
    too_long_message,
)


@pytest.fixture(autouse=True)
def _clean():
    reset_note_budgets_for_tests()
    yield
    reset_note_budgets_for_tests()


@pytest.mark.parametrize(
    ("window", "expected_max"),
    [(2_048, 768), (40_960, 26_112), (262_144, 183_705), (1_000_000, ABSOLUTE_MAX_NOTE_CHARS)],
)
def test_the_note_limit_is_a_quarter_of_the_runs_prompt_budget(window, expected_max):
    budget = prompt_budget_tokens(None, window)

    limits = limits_for_budget(budget)

    assert limits.known is True
    assert limits.max_chars == max(MINIMUM_NOTE_CHARS, expected_max)
    assert limits.warn_chars == int(limits.max_chars * 0.4)


def test_an_unknown_budget_uses_the_default_and_says_it_is_a_guess():
    limits = limits_for_budget(None)

    assert limits.known is False
    assert limits.max_chars == limits_for_budget(UNKNOWN_PROMPT_BUDGET_TOKENS).max_chars
    assert limits_for_budget(0).known is False and limits_for_budget(True).known is False  # type: ignore[arg-type]


def test_a_tiny_window_still_allows_a_short_note():
    assert limits_for_budget(100).max_chars == MINIMUM_NOTE_CHARS


def test_a_run_is_found_by_its_turn_id_or_its_chain_root_and_the_first_recorded_id_wins():
    remember_prompt_budget(["turn-1", "root-1"], 40_000)
    remember_prompt_budget(["turn-2"], 2_000)

    assert note_limits_for("turn-1").max_chars == limits_for_budget(40_000).max_chars
    assert note_limits_for("missing", "root-1").max_chars == limits_for_budget(40_000).max_chars
    assert note_limits_for("turn-2", "root-1").max_chars == limits_for_budget(2_000).max_chars
    assert note_limits_for("nothing", "").known is False


def test_a_run_that_reports_no_budget_forgets_the_old_one_and_blank_ids_are_ignored():
    remember_prompt_budget(["turn-1", "", "  "], 40_000)
    remember_prompt_budget(["turn-1"], None)

    assert note_limits_for("turn-1").known is False


def test_only_the_most_recent_runs_are_remembered():
    for number in range(MAX_REMEMBERED_TASKS + 5):
        remember_prompt_budget([f"turn-{number}"], 40_000)

    assert len(run_note_limits._budgets) == MAX_REMEMBERED_TASKS
    assert note_limits_for("turn-0").known is False
    assert note_limits_for(f"turn-{MAX_REMEMBERED_TASKS + 4}").known is True


def test_the_refusal_names_both_lengths():
    text = too_long_message(31_234, limits_for_budget(40_000))

    assert "31,234" in text and "30,000" in text and "attach the text as a file" in text
