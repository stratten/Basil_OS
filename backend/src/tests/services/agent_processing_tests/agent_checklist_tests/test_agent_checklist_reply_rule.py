"""Waiting for someone else's reply is not a checklist item: every surface that teaches the agent or the verifier about the checklist must say so, and the verifier must be able to see a promised follow-up date."""

from __future__ import annotations

from api.services.agent_processing.lifecycle.execution_graph.system_prompts import AGENT_SYSTEM_PROMPT_TEMPLATE
from api.services.agent_processing.lifecycle.runtime.agent_checklist_evidence import build_checklist_evidence
from api.services.agent_processing.lifecycle.runtime.agent_checklist_gate import build_gate_message
from api.services.agent_processing.lifecycle.runtime.agent_checklist_signoff import SIGNOFF_RULES
from api.services.agent_processing.tools.internal_basil_tools.checklist_tool import SLIM_DESCRIPTION, _FULL_DESCRIPTION


def test_system_prompt_says_waiting_for_a_reply_is_not_an_item():
    assert "Waiting for someone to reply is not an item" in AGENT_SYSTEM_PROMPT_TEMPLATE
    assert "add a new item only when their reply arrives" in AGENT_SYSTEM_PROMPT_TEMPLATE
    assert "Only a follow-up you promised stays open, as waiting_external with recheck_at" in AGENT_SYSTEM_PROMPT_TEMPLATE


def test_both_tool_descriptions_carry_the_rule():
    assert "not a ledger of other people's replies" in SLIM_DESCRIPTION
    assert "waiting_external is only for a follow-up you promised" in SLIM_DESCRIPTION
    assert "waiting for someone to reply is not an item" in _FULL_DESCRIPTION
    assert "Never use waiting_external for an ordinary reply you are only hoping for" in _FULL_DESCRIPTION


def test_signoff_rules_close_reply_only_items_and_refuse_new_ones():
    assert "waiting for someone to reply is not an item" in SIGNOFF_RULES
    assert "with no follow-up date shown, means the agent's step is finished" in SIGNOFF_RULES
    assert "never add one for a reply that is only awaited" in SIGNOFF_RULES
    assert "only saved and not sent is not a finished step" in SIGNOFF_RULES
    assert "Use waiting_external when someone else must act" not in SIGNOFF_RULES


def test_gate_message_no_longer_parks_ordinary_replies_as_waiting_external():
    message = build_gate_message([{"id": "a" * 32, "title": "Send the draft to Joel", "status": "pending"}])
    assert "only another party's reply remains, mark it done" in message
    assert "waiting_external only for a follow-up you promised" in message
    assert "blocked on the user or on someone else" not in message


def _item(status: str, **extra):
    base = {"id": "b" * 32, "title": "Confirm a time with Joel", "status": status, "required": False, "waiting_on": "Joel to pick a slot", "done_basis": None, "last_actor": "agent"}
    base.update(extra)
    return base


def test_evidence_shows_the_follow_up_date_only_for_waiting_external_items():
    counts = {"total": 2, "done": 0, "waiting_user": 0, "waiting_external": 1, "required_open": 0}
    promised = build_checklist_evidence([_item("waiting_external", recheck_at="2026-11-30")], counts)
    assert "follow-up due: 2026-11-30" in promised
    unpromised = build_checklist_evidence([_item("waiting_external")], counts)
    assert "follow-up due" not in unpromised
    on_user = build_checklist_evidence([_item("waiting_user", recheck_at="2026-11-30")], counts)
    assert "follow-up due" not in on_user
