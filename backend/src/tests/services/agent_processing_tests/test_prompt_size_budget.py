"""Guards for the system prompt size reduction: a size ceiling, the steers that must stay in the prompt, and the guidance that moved."""

from __future__ import annotations

import pytest

from api.services.agent_processing.lifecycle.execution_graph.discovery_handoff import DiscoveryHandoff
from api.services.agent_processing.lifecycle.execution_graph import system_prompts
from api.services.agent_processing.lifecycle.execution_graph.system_prompts import (
    AGENT_SYSTEM_PROMPT_TEMPLATE,
    COMPACT_AGENT_SYSTEM_PROMPT_TEMPLATE,
    COMPACT_PROMPT_BUDGET_TOKENS,
    get_agent_system_prompt,
    use_compact_agent_prompt,
)
from api.services.agent_processing.tools.internal_basil_tools.iterative_work_tool import (
    SLIM_DESCRIPTION as ITERATIVE_SLIM_DESCRIPTION,
    create_iterative_work_tool,
)

# The full template was 39,144 characters before the reduction, 30,128 after it, and about 32,300 once the guidance added since then was counted.
# The full prompt goes to API models and large local models, whose windows leave plenty of room, so its ceiling is a sanity check against pasting in thousands of characters by accident, not a budget.
# The budget that matters is the compact prompt below, which models with a small prompt budget get. Every character there is paid on every cold call by the models that can least afford it, so raising that ceiling needs a reason.
TEMPLATE_CHAR_CEILING = 48_000
# Raised from 21_500 to 21_700 for the suppressed-pipeline false-negative safety rule before data writes.
# Raised from 21_700 to 22_150 for the follow-through rule, which keeps the agent from ending a turn by recommending a step it was already authorized to take, and to 22_400 so that rule states that an explicit user goal (such as deploying to production) covers the steps that reach it instead of stopping to ask again.
COMPACT_TEMPLATE_CHAR_CEILING = 22_400

REMOVED_FROM_TEMPLATE = (
    "ITERATIVE WORK STRATEGY:",
    "TOOL FAILURES AND HONESTY:",
    "CHECKPOINTS VS WORK COMPLETE:",
    "INPUT DISCOVERY HANDOFF",
    "- Browser JavaScript automation permission failures",
    "If REFERENCE MATERIALS lists explicit",
)

SECTIONS_THAT_REMAIN = (
    "EXECUTION PRINCIPLES:",
    "ACTION OVER CLARIFICATION (CRITICAL):",
    "FOLLOW-UP AGENT TASK CONTEXT:",
    "FILE SYSTEM RECONNAISSANCE (CRITICAL FOR ACCURACY):",
    "SHELL USAGE RULES (SECURITY & RELIABILITY):",
    "OPTIONAL HELPER TOOLS AND LIBRARIES:",
    "VISION/IMAGE ANALYSIS:",
    "TASK CHECKLIST:",
    "PERMISSION HANDLING:",
    "PROGRESS REPORTING:",
    "SELF-HEALING MICRO-RETRY (OUTCOME-AGNOSTIC):",
    "FILE OPERATION REPORTING:",
    "PATH QUALITY REQUIREMENTS (CRITICAL):",
    "TOOL ETIQUETTE (CROSS-TOOL GUARDRAILS):",
    "CLEANUP REQUIREMENTS (SAFETY-CRITICAL):",
    "CRITICAL SYSTEM INFORMATION:",
    "REFLECTION CHECKPOINT (before you stop this turn):",
    "MATERIAL OUTCOME VERIFICATION",
    "REQUESTING USER INPUT (COLLABORATIVE FLOWS):",
    "BACKEND FINAL ANSWER",
    "LAST-RESORT SCRIPTING FLOOR",
)

STEERS_THAT_MUST_STAY_IN_THE_PROMPT = (
    # Routing decisions that happen before any family loads.
    "load the `browser` tool family before asking whether a website or browser tab is open",
    "browser_tabs first",
    "start with a simple bounded first pass",
    "file_service_edit_text_file",
    "- For email operations",
    "use `external_catalog` with the discover-then-call pattern",
    "use shell_service.start_background_job, not nohup or &",
    "reformulate",
    "load the `provider` family",
    "schedule_agent_follow_up",
    # Safety and honesty rules.
    "permission_blocked=true",
    "outcome_unknown",
    "do not treat an unverified empty result as clean success",
    "Never treat empty, `null`, or `exit_code: 0` output from a pipeline that suppresses errors",
    "say so plainly in your handoff",
    "you MUST call `request_user_input` with a clear prompt and then STOP",
    "name where it is saved and which tool call holds its final saved text",
    # Checklist behavior pinned by the checklist tests.
    "one item per record",
    "waiting_user",
    "does not complete an item",
    # Formats the backend parses.
    "STEP_START:",
    "STEP_COMPLETE:",
    "FAIL_NOTE:",
    "Successfully created file '[filename]' at '[path]'",
    "STEP_COMPLETE: Successfully deleted file '[filename]'",
)


def test_template_stays_under_its_size_ceiling():
    assert len(AGENT_SYSTEM_PROMPT_TEMPLATE) <= TEMPLATE_CHAR_CEILING


@pytest.mark.parametrize("text", REMOVED_FROM_TEMPLATE)
def test_relocated_or_deleted_text_is_gone_from_the_template(text):
    assert text not in AGENT_SYSTEM_PROMPT_TEMPLATE


@pytest.mark.parametrize("heading", SECTIONS_THAT_REMAIN)
def test_sections_that_should_remain_are_still_present(heading):
    assert heading in AGENT_SYSTEM_PROMPT_TEMPLATE


@pytest.mark.parametrize("phrase", STEERS_THAT_MUST_STAY_IN_THE_PROMPT)
def test_pre_load_steers_and_parsed_formats_stay_in_the_prompt(phrase):
    assert phrase in AGENT_SYSTEM_PROMPT_TEMPLATE


def test_template_keeps_one_identity_placeholder_and_no_runs_of_blank_lines():
    assert AGENT_SYSTEM_PROMPT_TEMPLATE.count("{user_identity}") == 1
    assert "\n\n\n" not in AGENT_SYSTEM_PROMPT_TEMPLATE


def test_browser_permission_rules_live_in_exactly_one_place():
    assert AGENT_SYSTEM_PROMPT_TEMPLATE.count("foreground_blocked") == 1
    assert AGENT_SYSTEM_PROMPT_TEMPLATE.count("browser_native_input") == 1
    assert "do not open browser settings" in AGENT_SYSTEM_PROMPT_TEMPLATE


def test_ledger_strategy_moved_into_the_iterative_work_description():
    description = create_iterative_work_tool().description
    for phrase in (
        "Strategy:",
        "Do not force batching for small jobs",
        "`iterative_work` is a durable ledger, not the strategy itself",
        "Do not blindly walk backwards from today",
        "ledger every discovered item",
        "not hardcoded string matching",
        "coverage is ambiguous or unresolved",
        "discovered, reviewed, expanded, acted_on, skipped, failed, and unresolved",
    ):
        assert phrase in description


def test_ledger_strategy_essentials_reach_slim_rendering_profiles():
    for phrase in (
        "Do not force batching for small jobs",
        "do not blindly walk backwards from today",
        "Ledger every discovered item",
        "acted_on",
    ):
        assert phrase in ITERATIVE_SLIM_DESCRIPTION


def test_input_discovery_handoff_block_carries_its_own_guidance():
    block = DiscoveryHandoff(prepared_files=(), source_catalog=()).render()
    assert block.startswith("\n\nINPUT DISCOVERY HANDOFF:")
    for phrase in (
        "user-provided files are claims to compare",
        "a record marked primary is its Basil-owned authority",
        "a scheduled calendar event is not proof that an event occurred",
        "rather than silently substituting another source",
    ):
        assert phrase in block


# What the compact prompt must still say. These are the routing steers that are made before any tool family loads, the safety and honesty rules, and the formats the backend parses.
STEERS_THAT_MUST_STAY_IN_THE_COMPACT_PROMPT = (
    "load_tool_family",
    "load the `browser` tool family before asking whether a website or browser tab is open",
    "browser_tabs first",
    "outcome_unknown",
    "permission_blocked=true",
    "start with a simple bounded first pass",
    "file_service_edit_text_file",
    "- For email operations",
    "use `external_catalog` with the discover-then-call pattern",
    "reformulate",
    "use shell_service.start_background_job, not nohup or &",
    "load the `provider` family",
    "schedule_agent_follow_up",
    "do not treat an unverified empty result as clean success",
    "Never treat empty or `null` output from an error-suppressing pipeline",
    "say so plainly in your handoff",
    "you MUST call `request_user_input` with a clear prompt and then STOP",
    "name where it is saved and which tool call holds its final saved text",
    "FILE DELETION SAFETY",
    "ASYNCHRONOUS WORK IS NOT A PARTIAL RESULT",
    "one item per record",
    "waiting_user",
    "does not complete an item",
    "STEP_START:",
    "STEP_COMPLETE:",
    "FAIL_NOTE:",
    "Successfully created file '[filename]' at '[path]'",
    "STEP_COMPLETE: Successfully deleted file '[filename]'",
    "{user_identity}",
    "LAST-RESORT SCRIPTING FLOOR",
)


def test_compact_template_is_smaller_than_the_full_one_and_under_its_own_ceiling():
    assert len(COMPACT_AGENT_SYSTEM_PROMPT_TEMPLATE) <= COMPACT_TEMPLATE_CHAR_CEILING
    assert len(COMPACT_AGENT_SYSTEM_PROMPT_TEMPLATE) < len(AGENT_SYSTEM_PROMPT_TEMPLATE) * 0.75


def test_the_follow_through_rule_is_in_both_templates_and_adds_no_format_braces():
    full_rule = "- Follow through after new facts:"
    compact_rule = "- After new facts, take the next step in the same turn"

    assert full_rule in AGENT_SYSTEM_PROMPT_TEMPLATE and compact_rule in COMPACT_AGENT_SYSTEM_PROMPT_TEMPLATE
    start = AGENT_SYSTEM_PROMPT_TEMPLATE.index(full_rule)
    full_text = AGENT_SYSTEM_PROMPT_TEMPLATE[start : AGENT_SYSTEM_PROMPT_TEMPLATE.index("\n", start)]
    assert "{" not in full_text and "}" not in full_text
    assert "AUTHORITY block" in full_text
    assert "deployed to production" in full_text and "Do not end a turn by asking the user to confirm a step they already asked for" in full_text
    assert "touches production or leave" not in full_text.split("Raise a checklist")[-1]


def test_every_compact_rule_matches_a_line_or_block_of_the_full_template():
    _, unmatched = system_prompts._apply_compact_rules(AGENT_SYSTEM_PROMPT_TEMPLATE)

    assert unmatched == []


@pytest.mark.parametrize("phrase", STEERS_THAT_MUST_STAY_IN_THE_COMPACT_PROMPT)
def test_compact_prompt_keeps_the_pre_load_steers_and_parsed_formats(phrase):
    assert phrase in COMPACT_AGENT_SYSTEM_PROMPT_TEMPLATE


@pytest.mark.parametrize(
    "removed",
    (
        "OPTIONAL HELPER TOOLS AND LIBRARIES:",
        "VISION/IMAGE ANALYSIS:",
        "PERMISSION HANDLING:",
        "EXAMPLES:",
        "Before running a recursive scan",
        "For a history review spanning more than one day",
        "`checklist_notes` holds",
        "ARBITRARY SCRIPT OUTCOMES",
    ),
)
def test_compact_prompt_leaves_out_what_the_tool_descriptions_already_carry(removed):
    assert removed not in COMPACT_AGENT_SYSTEM_PROMPT_TEMPLATE
    assert removed in AGENT_SYSTEM_PROMPT_TEMPLATE


def test_compact_template_keeps_one_identity_placeholder_and_no_runs_of_blank_lines():
    assert COMPACT_AGENT_SYSTEM_PROMPT_TEMPLATE.count("{user_identity}") == 1
    assert "\n\n\n" not in COMPACT_AGENT_SYSTEM_PROMPT_TEMPLATE
    assert COMPACT_AGENT_SYSTEM_PROMPT_TEMPLATE.startswith("You are an AI assistant that executes tasks using available tools.")


def test_compact_prompt_is_chosen_only_for_a_known_small_prompt_budget():
    assert use_compact_agent_prompt(30_000) is True
    assert use_compact_agent_prompt(COMPACT_PROMPT_BUDGET_TOKENS - 1) is True
    assert use_compact_agent_prompt(COMPACT_PROMPT_BUDGET_TOKENS) is False
    assert use_compact_agent_prompt(170_000) is False
    # An unknown, zero, negative, or non-number budget keeps the full prompt: shrinking by guess is worse than not shrinking.
    for unknown in (None, 0, -5, True, "30000"):
        assert use_compact_agent_prompt(unknown) is False


def test_the_built_prompt_follows_the_budget_and_stays_stable_for_a_given_model():
    small = get_agent_system_prompt(user_profile_context="Test User", prompt_budget_tokens=30_000)
    large = get_agent_system_prompt(user_profile_context="Test User", prompt_budget_tokens=170_000)
    unknown = get_agent_system_prompt(user_profile_context="Test User")

    assert "OPTIONAL HELPER TOOLS AND LIBRARIES:" not in small
    assert "OPTIONAL HELPER TOOLS AND LIBRARIES:" in large
    assert large == unknown
    assert len(small) < len(large)
    assert "Test User" in small and "{user_identity}" not in small
    assert small == get_agent_system_prompt(user_profile_context="Test User", prompt_budget_tokens=30_000)


def test_the_loop_builds_the_prompt_for_the_budget_and_a_resumed_task_keeps_its_stored_prompt():
    from types import SimpleNamespace

    from api.services.agent_processing.lifecycle.execution_graph.agent_loop_runner import (
        build_system_prompt,
        resolve_system_prompt_text,
    )

    def request(state):
        return SimpleNamespace(user_profile_context="Test User", custom_instructions_section="", state=state)

    fresh = request(SimpleNamespace(agent_system_prompt_text=None, agent_resume_input=None))
    assert "OPTIONAL HELPER TOOLS AND LIBRARIES:" not in resolve_system_prompt_text(fresh, 30_000)
    assert "OPTIONAL HELPER TOOLS AND LIBRARIES:" in resolve_system_prompt_text(fresh, 170_000)
    assert resolve_system_prompt_text(fresh) == build_system_prompt(fresh)

    resumed = request(SimpleNamespace(agent_system_prompt_text="STORED PROMPT", agent_resume_input={"answer": "yes"}))
    assert resolve_system_prompt_text(resumed, 30_000) == "STORED PROMPT"
    assert resolve_system_prompt_text(resumed, 170_000) == "STORED PROMPT"
