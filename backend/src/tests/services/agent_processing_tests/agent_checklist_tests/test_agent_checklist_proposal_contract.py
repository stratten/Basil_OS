"""The card contract for proposals the agent raises: say why only the user decides, and commit to a recommendation."""

import json

import pytest
import pytest_asyncio

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work.checklist_decisions import (
    MAX_PROPOSAL_WHY_CHARS,
    agent_proposal_gaps,
    normalize_proposal,
)
from api.services.agent_processing.lifecycle.runtime.agent_checklist_service import AgentChecklistService
from api.services.agent_processing.tools.internal_basil_tools.checklist_tool import create_checklist_tool

CONTEXT = {"agent_task_id": "root-1", "root_task_id": "root-1", "user_agent_task": "Inbox"}
WHY = "This sends a message to a client in the user's name."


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


def test_the_gaps_name_each_missing_field():
    bare = normalize_proposal({"prompt": "Send it?"})
    stated = normalize_proposal({"prompt": "Send it?", "suggested": {"selected": ["No"]}, "why_user_decides": WHY})
    text_only = normalize_proposal({"prompt": "What subject line?", "input_type": "text", "why_user_decides": WHY})

    assert [gap.split(":")[0] for gap in agent_proposal_gaps(bare)] == ["why_user_decides", "suggested"]
    assert agent_proposal_gaps(stated) == []
    assert agent_proposal_gaps(text_only) == []


def test_why_is_trimmed_collapsed_and_limited():
    proposal = normalize_proposal({"prompt": "Send it?", "why_user_decides": "  It   sends\nmail.  "})

    assert proposal["why_user_decides"] == "It sends mail."
    assert "why_user_decides" not in normalize_proposal({"prompt": "Send it?", "why_user_decides": "   "})
    with pytest.raises(ValueError, match="why_user_decides is"):
        normalize_proposal({"prompt": "Send it?", "why_user_decides": "x" * (MAX_PROPOSAL_WHY_CHARS + 1)})


@pytest.mark.asyncio
async def test_the_agent_tool_refuses_a_bare_proposal_and_creates_nothing(wired):
    tool = create_checklist_tool()

    bare = await _call(tool, action="add", title="Reply to Dana", proposal={"prompt": "Send it?"})
    no_why = await _call(tool, action="add", title="Reply to Dana", proposal={"prompt": "Send it?", "suggested": {"selected": ["Yes"]}})
    no_suggestion = await _call(tool, action="add", title="Reply to Dana", proposal={"prompt": "Send it?", "why_user_decides": WHY})
    listed = await _call(tool, action="list", include_closed=True)

    assert bare["success"] is False and "why_user_decides" in bare["error"] and "suggested" in bare["error"]
    assert no_why["success"] is False and "why_user_decides" in no_why["error"] and "suggested:" not in no_why["error"]
    assert no_suggestion["success"] is False and "suggested:" in no_suggestion["error"] and "why_user_decides:" not in no_suggestion["error"]
    assert listed["items"] == []


@pytest.mark.asyncio
async def test_a_stated_proposal_is_stored_with_its_reason_and_a_text_card_needs_no_suggestion(wired):
    tool = create_checklist_tool()

    choice = await _call(tool, action="add", title="Reply to Dana", proposal={"prompt": "Send it?", "suggested": {"selected": ["Yes"]}, "why_user_decides": WHY})
    text = await _call(tool, action="add", title="Pick a subject", proposal={"prompt": "What subject line?", "input_type": "text", "why_user_decides": WHY})
    session = await AgentChecklistService(wired).session_for_context(CONTEXT, create=False)
    stored = {item["title"]: item for item in await wired.agent_checklist_repository.list_items(session["id"], statuses=None, limit=50)}

    assert choice["success"] is True and text["success"] is True
    assert stored["Reply to Dana"]["proposal"]["why_user_decides"] == WHY and stored["Pick a subject"]["proposal"]["suggested"] == {"selected": [], "text": ""}


@pytest.mark.asyncio
async def test_a_batch_reports_the_entry_that_lacks_the_fields_and_adds_the_rest(wired):
    tool = create_checklist_tool()

    added = await _call(
        tool,
        action="add",
        items=[
            {"title": "Reply to Dana", "proposal": {"prompt": "Send it?", "suggested": {"selected": ["Yes"]}, "why_user_decides": WHY}},
            {"title": "Archive newsletter", "proposal": {"prompt": "Archive it?"}},
            {"title": "Plain item"},
        ],
    )

    assert added["created"] == 2 and len(added["errors"]) == 1 and "items[2]" in added["errors"][0] and "why_user_decides" in added["errors"][0]


@pytest.mark.asyncio
async def test_an_update_with_a_bare_proposal_is_refused_and_the_item_is_unchanged(wired):
    tool = create_checklist_tool()
    added = await _call(tool, action="add", title="Reply to Dana")
    item_id = added["item"]["id"]

    refused = await _call(tool, action="update", item=item_id, proposal={"prompt": "Send it?"})
    batch = await _call(tool, action="update", updates=[{"item": item_id, "proposal": {"prompt": "Send it?"}}])
    after = await _call(tool, action="get", item=item_id)

    assert refused["success"] is False and "why_user_decides" in refused["error"]
    assert batch["success"] is False or batch.get("errors")
    assert after["item"]["status"] != "waiting_user" and after["item"].get("proposal_state") in (None, "")


@pytest.mark.asyncio
async def test_the_service_used_by_the_routes_and_signoff_stays_lenient(wired):
    result = await AgentChecklistService(wired).model_add(CONTEXT, title="Reply to Dana", proposal={"prompt": "Send it?"})

    assert result["success"] is True


def test_the_tool_descriptions_state_the_contract():
    tool = create_checklist_tool()
    proposal_field = tool.args_schema.model_fields["proposal"].description

    assert "why_user_decides" in tool.description and "why_user_decides" in proposal_field and "suggested" in proposal_field


@pytest.mark.parametrize(
    ("proposal", "expected"),
    [
        ({"prompt": "Send it?", "suggested": {"selected": ["Yes"]}}, {"selected": ["Yes"], "text": ""}),
        ({"prompt": "Send it?", "suggested": {"selected": ["no"]}}, {"selected": ["No"], "text": ""}),
        ({"prompt": "Pick", "input_type": "choice", "options": ["A", "B"], "suggested": {"selected": ["B"]}}, {"selected": ["B"], "text": ""}),
        ({"prompt": "Pick", "input_type": "selection", "options": ["A", "B"], "suggested": {"text": "A"}}, {"selected": ["A"], "text": ""}),
        ({"prompt": "Pick", "input_type": "selection", "options": ["A", "B"], "suggested": {"selected": ["C"]}}, {"selected": [], "text": ""}),
        ({"prompt": "Subject?", "input_type": "text", "suggested": {"text": "Quarterly update"}}, {"selected": [], "text": "Quarterly update"}),
        ({"prompt": "Subject?", "input_type": "text", "suggested": {"selected": ["Yes"]}}, {"selected": [], "text": ""}),
        ({"prompt": "Send it?", "suggested": "yes"}, {"selected": ["Yes"], "text": ""}),
    ],
)
def test_the_suggestion_is_kept_in_the_shape_the_tool_documents_and_in_the_older_bare_shape(proposal, expected):
    assert normalize_proposal(proposal)["suggested"] == expected
