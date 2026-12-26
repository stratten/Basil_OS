"""The authority block: what the user already told the agent, given only to turns the user did not start."""

import pytest
import pytest_asyncio

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.agent_processing.lifecycle.runtime import agent_authority_prompt as authority
from api.services.agent_processing.lifecycle.runtime.agent_checklist_decision_messages import DECISIONS_MESSAGE_INTRO
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService

CONTEXT = {"agent_task_id": "follow-1", "root_task_id": "root-1", "user_agent_task": "Royal Care", "origin_type": "scheduled_follow_up"}
PROPOSAL = {"prompt": "Approve the sandbox test?", "input_type": "yes_no", "suggested": {"selected": ["Yes"]}}


def _instruction(sequence=3, text="Yes, do the things you suggested.", created_at="2026-12-23 13:30:11"):
    return {"sequence": sequence, "created_at": created_at, "text": text}


def _decision(prompt="Approve the sandbox test?", answer="Yes", submitted_at="2026-12-22 23:23:00"):
    return {"prompt": prompt, "answer": answer, "submitted_at": submitted_at}


def test_the_block_carries_the_latest_instruction_and_the_decisions_with_their_times():
    block = authority.build_authority_section([_instruction(), _instruction(1, "Look into Royal Care.")], [_decision()], prompt_budget_tokens=56000)

    assert block.startswith("\nAUTHORITY (what the user has already told you")
    assert 'You were told (turn 3, 2026-12-23 13:30 UTC): "Yes, do the things you suggested."' in block
    assert 'The user answered "Approve the sandbox test?": Yes (2026-12-22 23:23 UTC)' in block
    assert 'Earlier you were told (turn 1' in block and "A No, or an instruction to wait or stop, binds you." in block


def test_nothing_said_means_no_block():
    assert authority.build_authority_section([], []) == ""


def test_a_small_budget_keeps_only_the_latest_instruction_shortened():
    long_text = "Please do the obvious things. " * 40
    block = authority.build_authority_section([_instruction(text=long_text)], [_decision()], prompt_budget_tokens=12000)

    assert block.startswith("\nAUTHORITY (the user's latest words") and "The user answered" not in block
    assert len(block) < 700 and block.endswith('\u2026"')


def test_the_block_never_exceeds_a_mid_sized_budget_and_drops_whole_lines_first():
    decisions = [_decision(prompt=f"Question number {number}?" + " detail" * 30, answer="Yes " * 40) for number in range(3)]
    block = authority.build_authority_section([_instruction(text="x " * 400)], decisions, prompt_budget_tokens=20000)

    assert len(block) <= int(20000 * authority.CHARS_PER_TOKEN * authority.AUTHORITY_BUDGET_SHARE) + 1
    assert "You were told (turn 3" in block


def test_a_decision_without_an_instruction_still_produces_a_block():
    block = authority.build_authority_section([], [_decision()], prompt_budget_tokens=56000)

    assert "The user answered" in block and "You were told" not in block


def test_the_only_origins_that_get_a_block_are_the_agent_started_ones():
    assert set(authority.AGENT_STARTED_ORIGIN_TYPES) == {"scheduled_follow_up", "agent_follow_up", "agent_split", "scheduled_task"}


@pytest_asyncio.fixture
async def chain(tmp_path):
    service = SQLiteKnowledgeService(tmp_path / "knowledge.db")
    await service.store_agent_task(agent_task_id="root-1", original_prompt="Look into Royal Care.", transcribed_prompt="Look into Royal Care.", status="completed")
    await service.store_agent_task(
        agent_task_id="decided-1", original_prompt=DECISIONS_MESSAGE_INTRO + " Item abc: Reply?", transcribed_prompt="x", status="completed",
        root_task_id="root-1", previous_task_id="root-1", chain_sequence_number=1,
    )
    await service.store_agent_task(
        agent_task_id="user-2", original_prompt="Yes, do the things you suggested.", transcribed_prompt="Yes, do the things you suggested.", status="completed",
        root_task_id="root-1", previous_task_id="decided-1", chain_sequence_number=2,
    )
    await service.store_agent_task(
        agent_task_id="follow-1", original_prompt="Check the sandbox.", transcribed_prompt="Check the sandbox.", status="processing",
        root_task_id="root-1", previous_task_id="user-2", chain_sequence_number=3, origin_type="scheduled_follow_up", origin_id="user-2",
    )
    return service


async def _submit_decision(service, answer):
    checklist = AgentChecklistService(service)
    context = {"agent_task_id": "root-1", "root_task_id": "root-1", "user_agent_task": "Royal Care"}
    await checklist.model_add(context, title="Sandbox test", proposal=PROPOSAL)
    session = await checklist.session_for_context(context, create=False)
    stored = (await service.agent_checklist_repository.list_items(session["id"], statuses=None, limit=50))[0]
    await service.agent_checklist_repository.stage_decision(
        session_id=session["id"], item_id=stored["id"], answer=answer, proposal_revision=stored["proposal"]["revision"],
    )
    await service.agent_checklist_repository.submit_decisions(session_id=session["id"], item_ids=[stored["id"]])


@pytest.mark.asyncio
async def test_an_agent_started_turn_gets_the_users_instruction_and_submitted_decision(chain):
    await _submit_decision(chain, {"selected": ["Yes"], "text": "Use the sandbox mailbox"})

    block = await authority.authority_section(chain, CONTEXT, prompt_budget_tokens=56000)

    assert 'You were told (turn 2' in block and "Yes, do the things you suggested." in block
    assert 'The user answered "Approve the sandbox test?": Yes; Use the sandbox mailbox' in block
    assert "Look into Royal Care." in block and "Item abc: Reply?" not in block and "Check the sandbox." not in block


@pytest.mark.asyncio
async def test_a_user_started_turn_and_a_conversation_turn_get_no_block(chain):
    for origin in (None, "conversation", "todo"):
        assert await authority.authority_section(chain, {**CONTEXT, "origin_type": origin}, prompt_budget_tokens=56000) == ""


@pytest.mark.asyncio
async def test_a_missing_context_or_chain_or_failing_store_yields_no_block(chain, monkeypatch):
    assert await authority.authority_section(chain, None, prompt_budget_tokens=None) == ""
    assert await authority.authority_section(chain, {"origin_type": "agent_follow_up"}, prompt_budget_tokens=None) == ""
    assert await authority.authority_section(chain, {**CONTEXT, "root_task_id": "unknown-root"}, prompt_budget_tokens=None) == ""

    def broken(*_args):
        raise RuntimeError("store unavailable")

    monkeypatch.setattr(authority, "_read_user_turns", broken)
    assert await authority.authority_section(chain, CONTEXT, prompt_budget_tokens=None) == ""


@pytest.mark.asyncio
async def test_a_decision_the_agent_acted_on_still_counts_and_a_staged_one_does_not(chain):
    checklist = AgentChecklistService(chain)
    context = {"agent_task_id": "root-1", "root_task_id": "root-1", "user_agent_task": "Royal Care"}
    await checklist.model_add(context, title="Staged only", proposal=PROPOSAL)
    session = await checklist.session_for_context(context, create=False)
    stored = (await chain.agent_checklist_repository.list_items(session["id"], statuses=None, limit=50))[0]
    await chain.agent_checklist_repository.stage_decision(
        session_id=session["id"], item_id=stored["id"], answer={"selected": ["No"]}, proposal_revision=stored["proposal"]["revision"],
    )

    block = await authority.authority_section(chain, CONTEXT, prompt_budget_tokens=56000)

    assert "The user answered" not in block and "You were told (turn 2" in block


def test_the_block_sits_between_the_standing_rules_and_the_checklist_in_the_runtime_context():
    from api.services.agent_processing.lifecycle.execution_graph.system_prompts import build_turn_runtime_context

    block = build_turn_runtime_context(standing_rules_section="\nRULES", authority_section="\nAUTH", checklist_section="\nCHECK", work_ledger_section="\nLEDGER")

    assert block.index("RULES") < block.index("AUTH") < block.index("CHECK") < block.index("LEDGER")
    assert "AUTH" not in build_turn_runtime_context(standing_rules_section="\nRULES", checklist_section="\nCHECK")
