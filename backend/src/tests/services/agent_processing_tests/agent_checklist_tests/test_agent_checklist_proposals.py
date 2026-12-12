"""Persistence coverage for proposals attached to checklist items and the decisions staged for them."""

import sqlite3

import pytest

from api.core.knowledge.sqlite.sqlite_knowledge_service import SQLiteKnowledgeService
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_work import checklist_decisions
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.schema_management.agent_work.migrations import (
    migrate_agent_work_session_tables,
)

REPLY_PROPOSAL = {
    "prompt": "Send this reply to Mariam?",
    "input_type": "yes_no",
    "details_markdown": "Hi Mariam, thanks.",
    "suggested": "yes",
}
CHOICE_PROPOSAL = {"prompt": "Which slot?", "input_type": "selection", "options": ["Tue 3pm", "Wed 10am"]}


async def _service_with_session(tmp_path, root="root-task"):
    service = SQLiteKnowledgeService(tmp_path / "knowledge.db")
    await service.store_agent_task(
        agent_task_id=root, original_prompt="Sort inbox", transcribed_prompt="Sort inbox", status="processing"
    )
    session = await service.agent_work_session_repository.get_or_create_root_session(
        root_task_id=root, goal="Sort inbox", collection_type="agent_work", agent_task_id=root
    )
    return service, session


async def _item(repo, session, title="Reply to Mariam"):
    return (await repo.add_item(session_id=session["id"], title=title, agent_task_id="root-task"))["item"]


def test_normalize_proposal_defaults_bounds_and_suggestion():
    proposal = checklist_decisions.normalize_proposal(REPLY_PROPOSAL)
    assert proposal["input_type"] == "yes_no" and proposal["options"] == []
    assert proposal["suggested"] == {"selected": ["Yes"], "text": ""}

    inferred = checklist_decisions.normalize_proposal({"prompt": "Pick", "options": ["A", "B", "A"]})
    assert inferred["input_type"] == "selection" and inferred["options"] == ["A", "B"]

    stray = checklist_decisions.normalize_proposal({**CHOICE_PROPOSAL, "suggested": "Thu 9am"})
    assert stray["suggested"] == {"selected": [], "text": ""}


@pytest.mark.parametrize(
    "raw, message",
    [
        ("not an object", "must be an object"),
        ({"prompt": "   "}, "needs a prompt"),
        ({"prompt": "Q", "input_type": "slider"}, "input_type must be one of"),
        ({"prompt": "Q", "input_type": "selection", "options": ["Only"]}, "at least two options"),
        ({"prompt": "Q", "details_markdown": "x" * 8001}, "limit is 8000"),
    ],
)
def test_normalize_proposal_rejects_with_a_message_the_model_can_act_on(raw, message):
    with pytest.raises(ValueError, match=message):
        checklist_decisions.normalize_proposal(raw)


def test_normalize_proposal_caps_the_total_size():
    with pytest.raises(ValueError, match="longer than 12000"):
        checklist_decisions.normalize_proposal(
            {"prompt": "Q" * 600, "input_type": "text", "details_markdown": "d" * 8000, "suggested": "s" * 4000}
        )


def test_normalize_answer_validates_against_the_proposal():
    choice = checklist_decisions.normalize_proposal(CHOICE_PROPOSAL)
    assert checklist_decisions.normalize_answer(choice, {"selected": ["Tue 3pm"]}) == {"selected": ["Tue 3pm"], "text": ""}
    assert checklist_decisions.normalize_answer(choice, {"text": "Friday works"})["text"] == "Friday works"
    for bad in ({"selected": ["Thu"]}, {"selected": ["Tue 3pm", "Wed 10am"]}, {}):
        with pytest.raises(ValueError):
            checklist_decisions.normalize_answer(choice, bad)

    yes_no = checklist_decisions.normalize_proposal(REPLY_PROPOSAL)
    assert checklist_decisions.normalize_answer(yes_no, "no")["selected"] == ["No"]
    with pytest.raises(ValueError):
        checklist_decisions.normalize_answer(yes_no, {"selected": ["Maybe"]})

    text = checklist_decisions.normalize_proposal({"prompt": "Reply wording?", "input_type": "text"})
    with pytest.raises(ValueError):
        checklist_decisions.normalize_answer(text, {"text": "  "})


def test_a_long_option_is_kept_whole_and_can_be_chosen():
    long_option = "Approve validating and then deploying the Usage Entry LWC, controller and tab to production (medium risk, tab placement is manual)"
    assert len(long_option) > 120
    proposal = checklist_decisions.normalize_proposal({"prompt": "Which?", "options": [long_option, "Brian tests it"]})
    assert proposal["options"][0] == long_option
    assert checklist_decisions.normalize_answer(proposal, {"selected": [long_option]})["selected"] == [long_option]


def test_a_long_question_is_kept_whole_and_one_beyond_the_limit_is_refused_instead_of_cut():
    long_question = "Which way should the walkthrough go? " * 30
    assert len(long_question) > 600
    assert checklist_decisions.normalize_proposal({"prompt": long_question, "input_type": "text"})["prompt"] == long_question.strip()
    with pytest.raises(ValueError, match="shorten the question"):
        checklist_decisions.normalize_proposal({"prompt": "x" * (checklist_decisions.MAX_PROPOSAL_PROMPT_CHARS + 1), "input_type": "text"})


def test_an_option_beyond_the_limit_is_refused_with_a_message_instead_of_cut():
    too_long = "x" * (checklist_decisions.MAX_OPTION_CHARS + 1)
    with pytest.raises(ValueError, match="shorten it"):
        checklist_decisions.normalize_proposal({"prompt": "Which?", "options": [too_long, "B"]})


def test_a_saved_option_that_ends_in_a_space_matches_the_trimmed_answer_and_keeps_its_spelling():
    saved = {"input_type": "selection", "allow_multiple": True, "options": ["Demo it", "Approve and deploy "]}
    answered = checklist_decisions.normalize_answer(saved, {"selected": ["Approve and deploy"]})
    assert answered["selected"] == ["Approve and deploy "]
    with pytest.raises(ValueError):
        checklist_decisions.normalize_answer(saved, {"selected": ["Approve and"]})


@pytest.mark.asyncio
async def test_set_proposal_waits_on_the_user_and_replacement_increments_the_revision(tmp_path):
    service, session = await _service_with_session(tmp_path)
    repo = service.agent_checklist_repository
    item = await _item(repo, session)

    first = await repo.set_proposal(session_id=session["id"], item_id=item["id"], proposal=REPLY_PROPOSAL, agent_task_id="root-task")
    assert first["status"] == "waiting_user" and first["waiting_on"] == REPLY_PROPOSAL["prompt"]
    assert first["proposal"]["revision"] == 1 and first["revision"] == item["revision"] + 1
    assert first["decision"] is None

    second = await repo.set_proposal(session_id=session["id"], item_id=item["id"], proposal=CHOICE_PROPOSAL, agent_task_id="root-task")
    assert second["proposal"]["revision"] == 2 and second["proposal"]["prompt"] == "Which slot?"

    events = await repo.list_events(session["id"], item["id"])
    assert [event["kind"] for event in events] == ["added", "proposal", "replaced"]


@pytest.mark.asyncio
async def test_set_proposal_rejects_a_closed_item_and_a_missing_item(tmp_path):
    service, session = await _service_with_session(tmp_path)
    repo = service.agent_checklist_repository
    item = await _item(repo, session)
    await repo.update_item(session_id=session["id"], item_id=item["id"], changes={"status": "done"}, actor="user")

    with pytest.raises(ValueError, match="already closed"):
        await repo.set_proposal(session_id=session["id"], item_id=item["id"], proposal=REPLY_PROPOSAL)
    assert await repo.set_proposal(session_id=session["id"], item_id="missing", proposal=REPLY_PROPOSAL) is None


@pytest.mark.asyncio
async def test_stage_unstage_submit_and_revert_round_trip(tmp_path):
    service, session = await _service_with_session(tmp_path)
    repo = service.agent_checklist_repository
    item = await _item(repo, session)
    await repo.set_proposal(session_id=session["id"], item_id=item["id"], proposal=REPLY_PROPOSAL)

    staged = await repo.stage_decision(
        session_id=session["id"], item_id=item["id"], answer={"selected": ["Yes"]}, proposal_revision=1
    )
    decision = staged["item"]["decision"]
    assert decision["state"] == "staged" and decision["answer"] == {"selected": ["Yes"], "text": ""}

    unstaged = await repo.unstage_decision(session_id=session["id"], item_id=item["id"])
    assert unstaged["changed"] is True and unstaged["item"]["decision"] is None
    assert (await repo.unstage_decision(session_id=session["id"], item_id=item["id"]))["changed"] is False

    await repo.stage_decision(session_id=session["id"], item_id=item["id"], answer={"selected": ["No"]}, proposal_revision=1)
    submitted = await repo.submit_decisions(session_id=session["id"], item_ids=[item["id"], item["id"]])
    assert [entry["id"] for entry in submitted["submitted"]] == [item["id"]] and submitted["skipped"] == []
    assert submitted["submitted"][0]["decision"]["state"] == "submitted"

    again = await repo.submit_decisions(session_id=session["id"], item_ids=[item["id"]])
    assert again["submitted"] == [] and again["skipped"] == [{"item_id": item["id"], "reason": "already_submitted"}]
    assert "already sent" in (await repo.unstage_decision(session_id=session["id"], item_id=item["id"]))["error"]
    assert "already sent" in (
        await repo.stage_decision(session_id=session["id"], item_id=item["id"], answer={"selected": ["Yes"]}, proposal_revision=1)
    )["error"]

    reverted = await repo.revert_decisions(session_id=session["id"], item_ids=[item["id"]])
    assert reverted["reverted"][0]["decision"]["state"] == "staged"
    assert "submitted_at" not in reverted["reverted"][0]["decision"]
    assert (await repo.revert_decisions(session_id=session["id"], item_ids=[item["id"]]))["skipped"][0]["reason"] == "not_submitted"

    kinds = [event["kind"] for event in await repo.list_events(session["id"], item["id"])]
    assert kinds == ["added", "proposal", "staged", "unstaged", "staged", "submitted", "reverted"]


@pytest.mark.asyncio
async def test_a_stale_proposal_revision_is_a_conflict_and_a_replaced_decision_is_not_submitted(tmp_path):
    service, session = await _service_with_session(tmp_path)
    repo = service.agent_checklist_repository
    item = await _item(repo, session)
    await repo.set_proposal(session_id=session["id"], item_id=item["id"], proposal=REPLY_PROPOSAL)
    await repo.stage_decision(session_id=session["id"], item_id=item["id"], answer={"selected": ["Yes"]}, proposal_revision=1)

    replaced = await repo.set_proposal(session_id=session["id"], item_id=item["id"], proposal=CHOICE_PROPOSAL)
    assert replaced["decision"]["state"] == "staged" and replaced["decision"]["proposal_revision"] == 1

    outcome = await repo.submit_decisions(session_id=session["id"], item_ids=[item["id"]])
    assert outcome["submitted"] == [] and outcome["skipped"] == [{"item_id": item["id"], "reason": "replaced"}]

    conflict = await repo.stage_decision(
        session_id=session["id"], item_id=item["id"], answer={"selected": ["Tue 3pm"]}, proposal_revision=1
    )
    assert conflict["conflict"] is True and conflict["current"]["proposal"]["revision"] == 2
    assert (await repo.get_item(session["id"], item["id"]))["decision"]["state"] == "staged"


@pytest.mark.asyncio
async def test_a_submitted_decision_is_consumed_when_the_agent_proposes_again(tmp_path):
    service, session = await _service_with_session(tmp_path)
    repo = service.agent_checklist_repository
    item = await _item(repo, session)
    await repo.set_proposal(session_id=session["id"], item_id=item["id"], proposal=REPLY_PROPOSAL)
    await repo.stage_decision(session_id=session["id"], item_id=item["id"], answer={"selected": ["Yes"]}, proposal_revision=1)
    await repo.submit_decisions(session_id=session["id"], item_ids=[item["id"]])

    replaced = await repo.set_proposal(session_id=session["id"], item_id=item["id"], proposal=CHOICE_PROPOSAL)
    assert replaced["decision"] is None and replaced["proposal"]["revision"] == 2


@pytest.mark.asyncio
async def test_submit_skips_unstaged_closed_and_foreign_items_and_still_submits_the_rest(tmp_path):
    service, session = await _service_with_session(tmp_path)
    repo = service.agent_checklist_repository
    ready = await _item(repo, session, "Ready")
    bare = await _item(repo, session, "No proposal")
    undecided = await _item(repo, session, "Undecided")
    closed = await _item(repo, session, "Closed")
    for target in (ready, undecided, closed):
        await repo.set_proposal(session_id=session["id"], item_id=target["id"], proposal=REPLY_PROPOSAL)
    for target in (ready, closed):
        await repo.stage_decision(session_id=session["id"], item_id=target["id"], answer={"selected": ["Yes"]}, proposal_revision=1)
    await repo.update_item(session_id=session["id"], item_id=closed["id"], changes={"status": "done"}, actor="user")

    outcome = await repo.submit_decisions(
        session_id=session["id"], item_ids=[ready["id"], bare["id"], undecided["id"], closed["id"], "missing"]
    )

    assert [entry["id"] for entry in outcome["submitted"]] == [ready["id"]]
    reasons = {entry["item_id"]: entry["reason"] for entry in outcome["skipped"]}
    assert reasons == {bare["id"]: "no_proposal", undecided["id"]: "not_staged", closed["id"]: "closed", "missing": "not_found"}


@pytest.mark.asyncio
async def test_staging_an_invalid_answer_changes_nothing(tmp_path):
    service, session = await _service_with_session(tmp_path)
    repo = service.agent_checklist_repository
    item = await _item(repo, session)
    after_proposal = await repo.set_proposal(session_id=session["id"], item_id=item["id"], proposal=REPLY_PROPOSAL)

    with pytest.raises(ValueError):
        await repo.stage_decision(session_id=session["id"], item_id=item["id"], answer={"selected": ["Maybe"]}, proposal_revision=1)

    current = await repo.get_item(session["id"], item["id"])
    assert current["decision"] is None and current["revision"] == after_proposal["revision"]


@pytest.mark.asyncio
async def test_a_staged_decision_does_not_count_as_a_user_edit_of_the_item(tmp_path):
    service, session = await _service_with_session(tmp_path)
    repo = service.agent_checklist_repository
    item = await _item(repo, session)
    await repo.set_proposal(session_id=session["id"], item_id=item["id"], proposal=REPLY_PROPOSAL, agent_task_id="root-task")
    await repo.stage_decision(session_id=session["id"], item_id=item["id"], answer={"selected": ["Yes"]}, proposal_revision=1)

    assert (await repo.last_actor_by_item(session["id"]))[item["id"]] == "agent"


@pytest.mark.asyncio
async def test_carried_items_preserve_undecided_proposal_and_drop_submitted_one(tmp_path):
    service, session = await _service_with_session(tmp_path)
    repo = service.agent_checklist_repository
    undecided = await _item(repo, session, title="Undecided email")
    await repo.set_proposal(session_id=session["id"], item_id=undecided["id"], proposal=REPLY_PROPOSAL)
    await repo.stage_decision(session_id=session["id"], item_id=undecided["id"], answer={"selected": ["Yes"]}, proposal_revision=1)

    decided = await _item(repo, session, title="Decided email")
    await repo.set_proposal(session_id=session["id"], item_id=decided["id"], proposal=REPLY_PROPOSAL)
    await repo.stage_decision(session_id=session["id"], item_id=decided["id"], answer={"selected": ["Yes"]}, proposal_revision=1)
    await repo.submit_decisions(session_id=session["id"], item_ids=[decided["id"]], agent_task_id="prev-task")

    await service.store_agent_task(
        agent_task_id="next-root", original_prompt="Sort inbox", transcribed_prompt="Sort inbox", status="processing"
    )
    next_session = await service.agent_work_session_repository.get_or_create_root_session(
        root_task_id="next-root", goal="Sort inbox", collection_type="agent_work", agent_task_id="next-root"
    )

    copied = await repo.copy_carryable_items(from_session_id=session["id"], to_session_id=next_session["id"], agent_task_id="next-root")

    by_title = {item["title"]: item for item in await repo.list_items(next_session["id"])}
    assert copied == 2
    carried_undecided = by_title["Undecided email"]
    assert carried_undecided["origin"] == "carried" and carried_undecided["status"] == "waiting_user"
    assert carried_undecided["proposal"] is not None
    assert carried_undecided["proposal"]["prompt"] == REPLY_PROPOSAL["prompt"]
    assert carried_undecided["decision"] is None

    carried_decided = by_title["Decided email"]
    assert carried_decided["proposal"] is None and carried_decided["decision"] is None


@pytest.mark.asyncio
async def test_migration_adds_both_columns_to_an_existing_database(tmp_path):
    service, session = await _service_with_session(tmp_path)
    await _item(service.agent_checklist_repository, session)
    db_path = str(tmp_path / "knowledge.db")
    with sqlite3.connect(db_path) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("ALTER TABLE agent_checklist_items DROP COLUMN proposal_json")
        conn.execute("ALTER TABLE agent_checklist_items DROP COLUMN decision_json")
        migrate_agent_work_session_tables(conn)
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(agent_checklist_items)")}
        assert {"proposal_json", "decision_json"} <= columns
        row = conn.execute("SELECT proposal_json, decision_json FROM agent_checklist_items").fetchone()
        assert (row["proposal_json"], row["decision_json"]) == ("", "")


@pytest.mark.asyncio
async def test_a_damaged_column_reads_as_no_proposal(tmp_path):
    service, session = await _service_with_session(tmp_path)
    item = await _item(service.agent_checklist_repository, session)
    with sqlite3.connect(str(tmp_path / "knowledge.db")) as conn:
        conn.execute("UPDATE agent_checklist_items SET proposal_json = 'not json', decision_json = '[1]'")

    current = await service.agent_checklist_repository.get_item(session["id"], item["id"])
    assert current["proposal"] is None and current["decision"] is None


@pytest.mark.asyncio
async def test_decisions_open_counts_proposals_until_the_answer_is_submitted(tmp_path):
    service, session = await _service_with_session(tmp_path)
    repo = service.agent_checklist_repository
    first = await _item(repo, session, "Reply to Mariam")
    second = await _item(repo, session, "Archive newsletter")
    plain = await _item(repo, session, "Plain item")
    await repo.set_proposal(session_id=session["id"], item_id=first["id"], proposal=REPLY_PROPOSAL)
    await repo.set_proposal(session_id=session["id"], item_id=second["id"], proposal={"prompt": "Archive it?"})

    async def counts():
        return (await repo.get_state(session["id"]))["counts"]

    assert (await counts())["decisions_open"] == 2
    await repo.stage_decision(session_id=session["id"], item_id=first["id"], answer={"selected": ["Yes"]}, proposal_revision=1)
    assert (await counts())["decisions_open"] == 2
    await repo.submit_decisions(session_id=session["id"], item_ids=[first["id"]])
    assert (await counts())["decisions_open"] == 1
    await repo.set_proposal(session_id=session["id"], item_id=first["id"], proposal={"prompt": "Send the short reply?"})
    assert (await counts())["decisions_open"] == 2
    await repo.update_item(session_id=session["id"], item_id=second["id"], changes={"status": "done"}, actor="agent")
    assert (await counts())["decisions_open"] == 1
    summary = await repo.counts_for_roots(["root-task"])
    assert summary["root-task"]["decisions_open"] == 1 and plain["id"]
