"""The checklist ids are for tool calls only; every surface the model reads says so."""

from api.core.models.reasoning.model_runtime_profile import TOOL_RENDERING_SLIM_SCHEMA
from api.services.agent_processing.lifecycle.execution_graph.system_prompts import AGENT_SYSTEM_PROMPT_TEMPLATE
from api.services.agent_processing.lifecycle.runtime.agent_checklist_prompt import build_checklist_prompt_section
from api.services.agent_processing.tools.internal_basil_tools.checklist_tool import create_checklist_tool

EMPTY_NOTES = {"content": "", "revision": 0, "updated_by": None, "carried_from_task_id": None}
COUNTS = {"total": 1, "done": 0, "open": 1, "waiting_user": 0, "waiting_external": 0, "required_open": 0}


class _SlimProfile:
    tool_rendering = TOOL_RENDERING_SLIM_SCHEMA


def _items():
    return [{"id": "3debdfcb-aaaa", "title": "Confirm the venue", "status": "pending", "required": False, "sort_order": 1}]


def test_turn_block_still_shows_the_id_and_says_it_is_for_tool_calls_only():
    section = build_checklist_prompt_section(_items(), COUNTS, EMPTY_NOTES, prompt_budget_tokens=20000)
    assert "(id item-3debdfcb)" in section
    assert "Ids are for tool calls only" in section
    assert "never write an id" in section


def test_system_prompt_and_both_tool_descriptions_carry_the_rule():
    assert "never show its id" in AGENT_SYSTEM_PROMPT_TEMPLATE
    assert "never show its id" in create_checklist_tool().description
    assert "never show its id" in create_checklist_tool(profile=_SlimProfile()).description


def test_compact_block_for_small_windows_is_unchanged_and_still_short():
    items = [{"id": f"{index:08d}-aaaa", "title": f"Item {index}", "status": "pending", "required": False, "sort_order": index} for index in range(1, 40)]
    counts = {**COUNTS, "total": 39, "open": 39}
    section = build_checklist_prompt_section(items, counts, EMPTY_NOTES, prompt_budget_tokens=4000)
    assert len(section) <= 560
    assert "tell the user items by title" in section


def test_gate_message_tells_the_model_not_to_write_the_bracketed_ids_to_the_user():
    from api.services.agent_processing.lifecycle.runtime.agent_checklist_gate import build_gate_message

    message = build_gate_message([{"id": "3debdfcb-aaaa", "title": "Confirm the venue", "status": "pending"}])
    assert "- [item-3debdfcb] Confirm the venue" in message
    assert "never write its id" in message
