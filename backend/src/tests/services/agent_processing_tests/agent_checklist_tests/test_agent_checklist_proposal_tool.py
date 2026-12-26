"""The agent's side of checklist proposals: the tool accepts them on add, batch add and update, and the model sees their state."""

import json

import pytest
import pytest_asyncio

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.agent_processing.lifecycle.runtime.agent_checklist_prompt import build_checklist_prompt_section
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.agent_processing.tools.internal_basil_tools.checklist_tool import create_checklist_tool

EMPTY_NOTES = {"content": "", "revision": 0, "updated_by": None, "carried_from_task_id": None}
CONTEXT = {"agent_task_id": "root-1", "root_task_id": "root-1", "user_agent_task": "Inbox"}
PROPOSAL = {
    "prompt": "Send this reply to Dana?",
    "input_type": "yes_no",
    "details_markdown": "Hi Dana, Thursday works for me.",
    "suggested": {"selected": ["Yes"]},
    "why_user_decides": "Sending this reply puts words in the user's name that only they can approve.",
}
STATED = {"suggested": {"selected": ["Yes"]}, "why_user_decides": "Only the user can approve this."}


@pytest_asyncio.fixture
async def wired(tmp_path, monkeypatch):
    service = SQLiteKnowledgeService(tmp_path / "knowledge.db")
    await service.store_agent_task(agent_task_id="root-1", original_prompt="Inbox", transcribed_prompt="Inbox", status="processing")
    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: service)

    async def capture(self, message):
        return None

    monkeypatch.setattr(
        "api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster.AgentTaskEventBroadcaster.broadcast", capture
    )
    monkeypatch.setattr("api.services.agent_processing.shared.get_current_agent_context", lambda: CONTEXT)
    return service


async def _call(tool, **arguments):
    return json.loads(await tool.ainvoke(arguments))


async def _stored(service, short_id):
    session = await AgentChecklistService(service).session_for_context(CONTEXT, create=False)
    items = await service.agent_checklist_repository.list_items(session["id"], statuses=None, limit=50)
    return next(item for item in items if item["id"].startswith(short_id.removeprefix("item-")))


@pytest.mark.asyncio
async def test_add_with_a_proposal_stores_it_and_waits_on_the_user(wired):
    tool = create_checklist_tool()

    added = await _call(tool, action="add", title="Reply to Dana", proposal=PROPOSAL)

    assert added["success"] is True and added["created"] is True
    assert added["item"]["status"] == "waiting_user"
    assert added["item"]["proposal_state"] == "pending" and added["item"]["proposal_prompt"] == "Send this reply to Dana?"
    stored = await _stored(wired, added["item"]["id"])
    assert stored["proposal"]["details_markdown"] == "Hi Dana, Thursday works for me."
    assert stored["waiting_on"] == "Send this reply to Dana?"


@pytest.mark.asyncio
async def test_a_bad_proposal_on_add_creates_no_item_and_explains_the_fix(wired):
    tool = create_checklist_tool()

    empty = await _call(tool, action="add", title="Reply to Dana", proposal={"prompt": "  "})
    one_option = await _call(tool, action="add", title="Reply to Dana", proposal={"prompt": "Pick", "input_type": "choice", "options": ["Only"]})
    closed = await _call(tool, action="add", title="Reply to Dana", status="done", proposal=PROPOSAL)
    listed = await _call(tool, action="list", include_closed=True)

    assert empty["success"] is False and "needs a prompt" in empty["error"]
    assert one_option["success"] is False and "at least two options" in one_option["error"]
    assert closed["success"] is False and "open item" in closed["error"]
    assert listed["items"] == []


@pytest.mark.asyncio
async def test_batch_add_attaches_proposals_per_entry_and_reports_bad_ones(wired):
    tool = create_checklist_tool()

    added = await _call(
        tool,
        action="add",
        items=[
            {"title": "Reply to Dana", "proposal": PROPOSAL},
            {"title": "Archive newsletter", "proposal": {"prompt": "Archive it?", **STATED}},
            {"title": "Bad one", "proposal": {"prompt": ""}},
            {"title": "Plain item"},
        ],
    )

    assert added["created"] == 3 and len(added["errors"]) == 1 and "items[3]" in added["errors"][0]
    states = {item["title"]: item.get("proposal_state") for item in added["items"]}
    assert states == {"Reply to Dana": "pending", "Archive newsletter": "pending", "Plain item": None}


@pytest.mark.asyncio
async def test_update_can_attach_and_replace_a_proposal_without_other_changes(wired):
    tool = create_checklist_tool()
    added = await _call(tool, action="add", title="Reply to Dana")
    item_id = added["item"]["id"]

    first = await _call(tool, action="update", item=item_id, proposal=PROPOSAL)
    second = await _call(tool, action="update", item=item_id, proposal={"prompt": "Send the shorter reply instead?", **STATED})

    assert first["success"] is True and first["item"]["status"] == "waiting_user"
    assert second["item"]["proposal_prompt"] == "Send the shorter reply instead?"
    stored = await _stored(wired, item_id)
    assert stored["proposal"]["revision"] == 2
    assert (await _call(tool, action="update", item=item_id))["success"] is False


@pytest.mark.asyncio
async def test_proposal_on_a_duplicate_reference_attaches_to_the_existing_item(wired):
    tool = create_checklist_tool()
    ref = [{"ref_kind": "gmail_thread", "source_system": "gmail", "external_id": "thread-1", "label": "Thread 1"}]
    await _call(tool, action="add", title="Reply to Dana", refs=ref)

    again = await _call(tool, action="add", title="Reply to Dana", refs=ref, proposal=PROPOSAL)

    assert again["success"] is True and again["created"] is False
    assert again["item"]["proposal_state"] == "pending"


@pytest.mark.asyncio
async def test_prompt_block_shows_the_proposal_state_but_not_the_staged_answer(wired):
    tool = create_checklist_tool()
    checklist = AgentChecklistService(wired)
    added = await _call(tool, action="add", title="Reply to Dana", proposal=PROPOSAL)
    item_id = added["item"]["id"]
    session = await checklist.session_for_context(CONTEXT, create=False)

    async def block():
        items = await wired.agent_checklist_repository.list_items(session["id"], statuses=None, limit=50)
        state = await wired.agent_checklist_repository.get_state(session["id"])
        return build_checklist_prompt_section(items, state["counts"], EMPTY_NOTES, prompt_budget_tokens=20000)

    assert "your proposal is awaiting the user's decision" in await block()

    stored = await _stored(wired, item_id)
    await wired.agent_checklist_repository.stage_decision(
        session_id=session["id"], item_id=stored["id"], answer={"selected": ["No"]}, proposal_revision=stored["proposal"]["revision"],
    )
    staged_block = await block()
    assert "the user is deciding on your proposal" in staged_block and "No" not in staged_block.split("deciding")[-1]
    listed = await _call(tool, action="list")
    assert listed["items"][0]["proposal_state"] == "staged" and "decision" not in listed["items"][0]

    await wired.agent_checklist_repository.submit_decisions(session_id=session["id"], item_ids=[stored["id"]])
    submitted_block = await block()
    assert "decision was sent to you" in submitted_block
    assert "UNACTED USER DECISIONS (1):" in submitted_block


@pytest.mark.asyncio
async def test_submitted_decision_is_readable_via_get_and_list_and_marked_acted_on_agent_update(wired):
    tool = create_checklist_tool()
    checklist = AgentChecklistService(wired)
    added = await _call(tool, action="add", title="Reply to Dana", proposal=PROPOSAL)
    item_id = added["item"]["id"]
    session = await checklist.session_for_context(CONTEXT, create=False)
    stored = await _stored(wired, item_id)

    # Staged decision must remain hidden from both brief list and full get.
    await wired.agent_checklist_repository.stage_decision(
        session_id=session["id"],
        item_id=stored["id"],
        answer={"selected": ["No"], "text": "Hold off until Friday"},
        proposal_revision=stored["proposal"]["revision"],
    )
    staged_get = await _call(tool, action="get", item=item_id)
    staged_brief = await _call(tool, action="list")
    assert "decision" not in staged_get["item"]
    assert "unacted_decision" not in staged_brief["items"][0]

    # Once submitted, the decision is durably readable via get, list full, and brief list summary.
    await wired.agent_checklist_repository.submit_decisions(session_id=session["id"], item_ids=[stored["id"]])
    submitted_get = await _call(tool, action="get", item=item_id)
    submitted_full = await _call(tool, action="list", view="full")
    submitted_brief = await _call(tool, action="list")

    decision = submitted_get["item"]["decision"]
    assert decision["state"] == "submitted"
    assert decision["selected"] == ["No"]
    assert decision["text"] == "Hold off until Friday"
    assert decision["acted"] is False
    assert submitted_full["items"][0]["decision"]["text"] == "Hold off until Friday"
    assert submitted_brief["items"][0]["unacted_decision"] is True
    assert "Hold off until Friday" in submitted_brief["items"][0]["decision_summary"]

    # Acting on the item via agent update stamps acted_at and clears the unacted flag.
    await _call(tool, action="update", item=item_id, status="in_progress", note="Deferred per user instruction")
    acted_get = await _call(tool, action="get", item=item_id)
    acted_brief = await _call(tool, action="list")
    assert acted_get["item"]["decision"]["acted"] is True
    assert acted_get["item"]["decision"]["acted_at"]
    assert "unacted_decision" not in acted_brief["items"][0]

    items = await wired.agent_checklist_repository.list_items(session["id"], statuses=None, limit=50)
    state = await wired.agent_checklist_repository.get_state(session["id"])
    after_block = build_checklist_prompt_section(items, state["counts"], EMPTY_NOTES, prompt_budget_tokens=20000)
    assert "UNACTED USER DECISIONS" not in after_block


def test_legacy_unacted_decision_detection_handles_interrupted_and_already_moved_rows():
    from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_decisions import (
        has_unacted_submitted_decision,
    )

    proposal = {"prompt": "Approve?", "revision": 1}
    submitted = {
        "state": "submitted",
        "proposal_revision": 1,
        "answer": {"selected": ["Yes"], "text": ""},
        "submitted_at": "2026-12-13T16:17:04Z",
    }
    stranded_waiting = {
        "status": "waiting_user",
        "updated_at": "2026-12-13 16:17:04",
        "proposal": proposal,
        "decision": submitted,
    }
    moved_earlier = {
        "status": "in_progress",
        "updated_at": "2026-12-13 16:25:00",
        "proposal": proposal,
        "decision": submitted,
    }
    closed_item = {
        "status": "done",
        "updated_at": "2026-12-13 16:17:04",
        "proposal": proposal,
        "decision": submitted,
    }

    assert has_unacted_submitted_decision(stranded_waiting) is True
    assert has_unacted_submitted_decision(moved_earlier) is False
    assert has_unacted_submitted_decision(closed_item) is False


def test_tool_descriptions_teach_proposals_in_both_variants():
    from api.core.models.reasoning.model_runtime_profile import TOOL_RENDERING_SLIM_SCHEMA

    class SlimProfile:
        tool_rendering = TOOL_RENDERING_SLIM_SCHEMA

    full = create_checklist_tool().description
    slim = create_checklist_tool(profile=SlimProfile()).description

    assert "details_markdown" in full and "Decisions view" in full and "replaces the old one" in full
    assert "proposal" in slim and "details_markdown" in slim
