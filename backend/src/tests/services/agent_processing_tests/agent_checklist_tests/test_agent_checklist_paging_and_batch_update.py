"""A long checklist stays workable: list pages with filters, get reads one item in full, and update changes many items in one call."""

import json

import pytest
import pytest_asyncio

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.services.agent_processing.tools.internal_basil_tools.checklist_tool import create_checklist_tool

TOTAL = 120


@pytest_asyncio.fixture
async def wired(tmp_path, monkeypatch):
    service = SQLiteKnowledgeService(tmp_path / "knowledge.db")
    await service.store_agent_task(agent_task_id="root-1", original_prompt="Images", transcribed_prompt="Images", status="processing")
    monkeypatch.setattr("api.dependencies.get_sqlite_knowledge_service", lambda: service)
    published = []

    async def capture(self, message):
        published.append(message)

    monkeypatch.setattr(
        "api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster.AgentTaskEventBroadcaster.broadcast", capture
    )
    monkeypatch.setattr(
        "api.services.agent_processing.shared.get_current_agent_context",
        lambda: {"agent_task_id": "root-1", "root_task_id": "root-1", "user_agent_task": "Images"},
    )
    return service, published


async def _call(tool, **arguments):
    return json.loads(await tool.ainvoke(arguments))


def _entry(number):
    entry = {"title": f"Task {number:03d} widget", "detail": f"Detail for task {number:03d}", "required": number % 10 == 0}
    if number % 3 == 0:
        entry.update(status="waiting_user", waiting_on=f"You to check widget {number:03d}")
    return entry


async def _seed(tool, count=TOTAL):
    for start in range(1, count + 1, 25):
        added = await _call(tool, action="add", items=[_entry(number) for number in range(start, min(start + 25, count + 1))])
        assert added["success"] is True and not added.get("errors")


@pytest.mark.asyncio
async def test_paging_walks_every_item_exactly_once(wired):
    tool = create_checklist_tool()
    await _seed(tool)

    seen, offset, pages = [], 0, 0
    while True:
        page = await _call(tool, action="list", offset=offset, limit=25)
        pages += 1
        assert page["total"] == TOTAL and page["offset"] == offset and page["returned"] == len(page["items"])
        seen.extend(item["id"] for item in page["items"])
        if not page["has_more"]:
            assert "next_offset" not in page
            break
        assert page["next_offset"] == offset + 25 and f"offset={offset + 25}" in page["hint"]
        offset = page["next_offset"]

    assert pages == 5 and len(seen) == TOTAL and len(set(seen)) == TOTAL


@pytest.mark.asyncio
async def test_default_page_is_forty_brief_lines_and_limits_are_clamped(wired):
    tool = create_checklist_tool()
    await _seed(tool)

    default = await _call(tool, action="list")
    huge = await _call(tool, action="list", limit=500)
    full = await _call(tool, action="list", view="full", limit=500)
    default_full = await _call(tool, action="list", view="full")

    assert default["returned"] == 40 and default["has_more"] is True and default["next_offset"] == 40
    assert huge["returned"] == 50 and full["returned"] == 20 and default_full["returned"] == 10
    assert set(default["items"][0]) <= {"id", "title", "status", "required", "waiting_on", "recheck_at", "proposal_state", "has_detail"}
    assert default["items"][0]["has_detail"] is True and "detail" not in default["items"][0]
    assert full["items"][0]["detail"] == "Detail for task 001"
    assert default["counts"]["total"] == TOTAL


@pytest.mark.asyncio
async def test_status_filter_accepts_several_statuses_and_reports_the_matching_total(wired):
    tool = create_checklist_tool()
    await _seed(tool)

    waiting = await _call(tool, action="list", status="waiting_user", limit=50)
    both = await _call(tool, action="list", status="waiting_user, pending", limit=1)
    bad = await _call(tool, action="list", status="nonsense")

    assert waiting["total"] == 40 and all(item["status"] == "waiting_user" for item in waiting["items"])
    assert both["total"] == TOTAL and both["has_more"] is True
    assert bad["success"] is False and "status must be one of" in bad["error"]


@pytest.mark.asyncio
async def test_query_matches_every_word_in_title_detail_note_or_waiting_on(wired):
    tool = create_checklist_tool()
    await _seed(tool)
    await _call(tool, action="update", item=(await _call(tool, action="list", query="Task 005"))["items"][0]["id"], note="Needs the anima turbo path")

    by_detail = await _call(tool, action="list", query="Detail for task 007")
    by_waiting = await _call(tool, action="list", query="check widget 009")
    by_note = await _call(tool, action="list", query="anima turbo")
    both_words_needed = await _call(tool, action="list", query="anima zebra")

    assert [item["title"] for item in by_detail["items"]] == ["Task 007 widget"]
    assert [item["title"] for item in by_waiting["items"]] == ["Task 009 widget"]
    assert [item["title"] for item in by_note["items"]] == ["Task 005 widget"]
    assert both_words_needed["total"] == 0 and both_words_needed["items"] == []


@pytest.mark.asyncio
async def test_query_treats_percent_and_underscore_literally(wired):
    tool = create_checklist_tool()
    await _call(tool, action="add", title="Cut 50% of steps")
    await _call(tool, action="add", title="Cut 50 of steps")
    await _call(tool, action="add", title="Use a_b names")
    await _call(tool, action="add", title="Use axb names")

    percent = await _call(tool, action="list", query="50%")
    underscore = await _call(tool, action="list", query="a_b")

    assert [item["title"] for item in percent["items"]] == ["Cut 50% of steps"]
    assert [item["title"] for item in underscore["items"]] == ["Use a_b names"]


@pytest.mark.asyncio
async def test_required_and_proposal_filters(wired):
    tool = create_checklist_tool()
    await _seed(tool, count=30)
    first = (await _call(tool, action="list", query="Task 001"))["items"][0]["id"]
    await _call(tool, action="update", item=first, proposal={"prompt": "Keep this?", "input_type": "yes_no", "suggested": {"selected": ["Yes"]}, "why_user_decides": "Only the user can say whether to keep it."})

    required = await _call(tool, action="list", required=True)
    optional = await _call(tool, action="list", required=False, limit=50)
    with_proposal = await _call(tool, action="list", has_proposal=True)
    without_proposal = await _call(tool, action="list", has_proposal=False, limit=50)

    assert required["total"] == 3 and all(item["required"] for item in required["items"])
    assert optional["total"] == 27 and not any(item["required"] for item in optional["items"])
    assert [item["id"] for item in with_proposal["items"]] == [first] and with_proposal["items"][0]["proposal_state"] == "pending"
    assert without_proposal["total"] == 29


@pytest.mark.asyncio
async def test_long_titles_are_clipped_in_the_brief_view_only(wired):
    tool = create_checklist_tool()
    await _call(tool, action="add", title="long title " * 40)

    brief = await _call(tool, action="list")
    full = await _call(tool, action="list", view="full")

    assert len(brief["items"][0]["title"]) <= 160 and brief["items"][0]["title"].endswith("…")
    assert full["items"][0]["title"] == ("long title " * 40).strip() or len(full["items"][0]["title"]) > 160


@pytest.mark.asyncio
async def test_get_returns_the_full_item_and_reports_unknown_ids(wired):
    tool = create_checklist_tool()
    added = await _call(
        tool, action="add", title="Reply to the clinic", detail="Two slots offered", note="Checked Monday",
        refs=[{"ref_kind": "gmail_thread", "source_system": "gmail", "external_id": "thread-9", "label": "Clinic"}],
    )

    got = await _call(tool, action="get", item=added["item"]["id"])
    missing = await _call(tool, action="get", item="zzzzzzzz")
    blank = await _call(tool, action="get")

    assert got["success"] is True and got["item"]["detail"] == "Two slots offered" and got["item"]["note"] == "Checked Monday"
    assert got["item"]["refs"][0]["label"] == "Clinic"
    assert missing["success"] is False and "No checklist item matches" in missing["error"]
    assert blank["success"] is False and "item is required" in blank["error"]


@pytest.mark.asyncio
async def test_bad_view_offset_and_limit_are_reported_not_raised(wired):
    tool = create_checklist_tool()
    await _call(tool, action="add", title="One")

    bad_view = await _call(tool, action="list", view="huge")
    zero_limit = await _call(tool, action="list", limit=0)
    negative_offset = await _call(tool, action="list", offset=-5)
    past_the_end = await _call(tool, action="list", offset=50)

    assert bad_view["success"] is False and "view must be brief or full" in bad_view["error"]
    assert zero_limit["success"] is True and zero_limit["returned"] == 1
    assert negative_offset["success"] is True and negative_offset["offset"] == 0 and negative_offset["returned"] == 1
    assert past_the_end["success"] is True and past_the_end["items"] == [] and past_the_end["has_more"] is False and past_the_end["total"] == 1


@pytest.mark.asyncio
async def test_an_empty_checklist_pages_cleanly(wired):
    page = await _call(create_checklist_tool(), action="list", offset=10, limit=5)

    assert page["success"] is True and page["items"] == [] and page["total"] == 0 and page["has_more"] is False


@pytest.mark.asyncio
async def test_find_by_text_now_searches_detail_and_note(wired):
    tool = create_checklist_tool()
    await _call(tool, action="add", title="Plain title", detail="mentions the inpaint blend")

    found = await _call(tool, action="find", query="inpaint blend")

    assert [item["title"] for item in found["items"]] == ["Plain title"]


@pytest.mark.asyncio
async def test_updates_change_many_items_in_one_call_and_publish_once(wired):
    service, published = wired
    tool = create_checklist_tool()
    await _seed(tool, count=30)
    ids = [item["id"] for item in (await _call(tool, action="list", limit=50))["items"]]
    published.clear()

    result = await _call(
        tool, action="update",
        updates=[
            {"item": ids[0], "status": "done", "event_text": "checked by hand"},
            {"item": ids[1], "status": "dropped", "event_text": "duplicate of the first"},
            {"item": ids[2], "note": "now blocked on the model download", "waiting_on": "the download"},
        ],
    )
    after = await _call(tool, action="list", include_closed=True, limit=50)
    states = {item["id"]: item["status"] for item in after["items"]}

    assert result["success"] is True and result["updated"] == 3 and "errors" not in result
    assert [item["id"] for item in result["items"]] == ids[:3]
    assert states[ids[0]] == "done" and states[ids[1]] == "dropped"
    assert len([message for message in published if message["event_type"] == "agent_checklist_updated"]) == 1


@pytest.mark.asyncio
async def test_updates_report_bad_entries_but_still_apply_the_rest(wired):
    tool = create_checklist_tool()
    await _seed(tool, count=5)
    ids = [item["id"] for item in (await _call(tool, action="list"))["items"]]

    result = await _call(
        tool, action="update",
        updates=[
            {"item": "zzzzzzzz", "status": "done"},
            {"item": ids[0], "color": "red"},
            {"item": ids[1]},
            {"item": ids[2], "status": "not_a_status"},
            {"item": ids[3], "status": "done"},
        ],
    )

    assert result["success"] is True and result["updated"] == 1 and result["items"][0]["id"] == ids[3]
    errors = "\n".join(result["errors"])
    assert "updates[0]" in errors and "No checklist item matches" in errors
    assert "updates[1]" in errors and "unknown fields: color" in errors
    assert "updates[2]" in errors and "needs at least one field" in errors
    assert "updates[3]" in errors and "status must be one of" in errors


@pytest.mark.asyncio
async def test_updates_with_nothing_applied_is_a_failure_and_publishes_nothing(wired):
    service, published = wired
    tool = create_checklist_tool()
    await _call(tool, action="add", title="One")
    published.clear()

    result = await _call(tool, action="update", updates=[{"item": "zzzzzzzz", "status": "done"}])

    assert result["success"] is False and result["updated"] == 0 and result["errors"]
    assert not [message for message in published if message["event_type"] == "agent_checklist_updated"]


@pytest.mark.asyncio
async def test_updates_cannot_be_combined_with_a_single_item_update_or_exceed_the_batch_limit(wired):
    tool = create_checklist_tool()
    added = await _call(tool, action="add", title="One")

    combined = await _call(tool, action="update", item=added["item"]["id"], status="done", updates=[{"item": added["item"]["id"], "status": "done"}])
    too_many = await _call(tool, action="update", updates=[{"item": added["item"]["id"], "note": str(number)} for number in range(26)])
    empty = await _call(tool, action="update", updates=[])
    listed = await _call(tool, action="list")

    assert combined["success"] is False and "either item with fields, or updates" in combined["error"]
    assert too_many["success"] is False and "at most 25 entries" in too_many["error"]
    assert empty["success"] is False
    assert listed["items"][0]["status"] == "pending"


@pytest.mark.asyncio
async def test_updates_resolve_short_ids_and_a_repeated_item_applies_in_order(wired):
    tool = create_checklist_tool()
    added = await _call(tool, action="add", title="One")
    short = added["item"]["id"]

    result = await _call(tool, action="update", updates=[{"item": short, "status": "in_progress"}, {"item": short, "status": "done"}])
    got = await _call(tool, action="get", item=short)

    assert result["updated"] == 2 and got["item"]["status"] == "done"
