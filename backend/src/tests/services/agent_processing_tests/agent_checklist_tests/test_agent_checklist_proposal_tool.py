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
}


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
    return next(item for item in items if item["id"].startswith(short_id))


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
            {"title": "Archive newsletter", "proposal": {"prompt": "Archive it?"}},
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
    second = await _call(tool, action="update", item=item_id, proposal={"prompt": "Send the shorter reply instead?"})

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
    assert "decision was sent to you" in await block()


def test_tool_descriptions_teach_proposals_in_both_variants():
    from api.core.models.reasoning.model_runtime_profile import TOOL_RENDERING_SLIM_SCHEMA

    class SlimProfile:
        tool_rendering = TOOL_RENDERING_SLIM_SCHEMA

    full = create_checklist_tool().description
    slim = create_checklist_tool(profile=SlimProfile()).description

    assert "details_markdown" in full and "Decisions view" in full and "replaces the old one" in full
    assert "proposal" in slim and "details_markdown" in slim
