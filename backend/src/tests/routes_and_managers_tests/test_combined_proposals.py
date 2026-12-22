"""Tests for combining suggested-action proposals into one and splitting them again."""

import json
from datetime import datetime

import pytest

from api.routes.meetings import analysis_proposal_store, analysis_summary, combined_proposals
from api.routes.meetings.analysis_proposal_store import update_proposal_outcome
from api.routes.meetings.combined_proposals import (
    MAX_COMBINED_PROPOSALS,
    ProposalConflict,
    combine_proposals,
    split_proposal,
)
from api.services.whisper_live_core.post_processing.meeting_analysis_models import (
    AnalysisMode,
    MeetingAnalysisResult,
    SuggestedActionDraft,
    build_action_proposals,
)

MEETING = "meeting-combine-test"
FILENAME = "analysis_20240101_000000.json"


def _draft(task: str, **overrides):
    values = dict(
        source_task=task,
        suggested_agent_task=f"Do the work for: {task}",
        capability_type="document_work",
        confidence=0.8,
        why_basil_can_help="Basil can help.",
        disposition="todo_candidate",
        source_context=f"[00:10] Adele: {task}",
        source_timestamp=10.0,
        source_speaker="Adele",
    )
    values.update(overrides)
    return SuggestedActionDraft(**values)


def _write(directory, drafts) -> list:
    proposals = build_action_proposals(drafts, meeting_id=MEETING)
    result = MeetingAnalysisResult(
        meeting_id=MEETING,
        analyzed_at=datetime.utcnow(),
        model_used="test-model",
        modes_analyzed=[AnalysisMode.SUGGESTED_ACTIONS.value],
        suggested_actions=proposals,
        transcript_duration=120.0,
        speaker_count=2,
        processing_time=1.0,
    )
    with open(directory / FILENAME, "w") as handle:
        json.dump(result.to_dict(), handle, indent=2, default=str)
    return [proposal.id for proposal in proposals]


def _read(directory):
    with open(directory / FILENAME) as handle:
        return json.load(handle)["suggested_actions"]


@pytest.fixture
def meeting_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(
        analysis_proposal_store.MeetingRecorder,
        "get_meeting_directory",
        staticmethod(lambda meeting_id: tmp_path),
    )
    return tmp_path


def _items(ids, **drafts):
    return [{"proposal_id": proposal_id, "suggested_agent_task": drafts.get(proposal_id)} for proposal_id in ids]


def test_the_model_label_survives_from_the_draft_to_the_saved_proposal(meeting_dir):
    ids = _write(meeting_dir, [_draft("Fix invoice A", related_group_label="Billing items with Adele"), _draft("Fix invoice B")])
    saved = {proposal["id"]: proposal for proposal in _read(meeting_dir)}
    assert saved[ids[0]]["related_group_label"] == "Billing items with Adele"
    assert saved[ids[1]]["related_group_label"] is None
    assert saved[ids[0]]["combined_from_ids"] == [] and saved[ids[0]]["combined_into_id"] is None


def test_combining_makes_one_ordinary_proposal_and_marks_the_originals(meeting_dir):
    ids = _write(
        meeting_dir,
        [
            _draft("Reissue the March invoice", source_timestamp=30.0, source_context="[00:30] Adele: March"),
            _draft("Credit the duplicate charge", source_timestamp=10.0, source_context="[00:10] Adele: credit", missing_information=["amount"]),
            _draft("Send the statement", source_timestamp=50.0, source_context="[00:50] Adele: statement", missing_information=["amount", "email"]),
        ],
    )
    combined = combine_proposals(MEETING, FILENAME, _items(ids), title="Billing items with Adele")

    assert combined["id"].startswith("combined-") and combined["combined_from_ids"] == [ids[1], ids[0], ids[2]]
    assert combined["source_task"] == "Billing items with Adele"
    assert combined["capability_type"] == "combined" and combined["execution_status"] == "proposed"
    assert combined["source_timestamp"] == 10.0 and combined["source_speaker"] == "Adele"
    assert combined["missing_information"] == ["amount", "email"]
    draft = combined["suggested_agent_task"]
    assert draft.index("1. Credit the duplicate charge") < draft.index("2. Reissue the March invoice") < draft.index("3. Send the statement")
    assert "   Do the work for: Credit the duplicate charge" in draft
    assert combined["source_context"].count("Adele:") == 3 and "\n\n" in combined["source_context"]

    saved = _read(meeting_dir)
    assert len(saved) == 4 and saved[0]["id"] == combined["id"]
    assert all(proposal["combined_into_id"] == combined["id"] for proposal in saved[1:])
    assert all(proposal["execution_status"] == "proposed" for proposal in saved[1:])


def test_the_users_current_draft_replaces_the_stored_one(meeting_dir):
    ids = _write(meeting_dir, [_draft("Task one"), _draft("Task two", source_timestamp=20.0)])
    combined = combine_proposals(MEETING, FILENAME, _items(ids, **{ids[0]: "My edited line one\nsecond line"}))
    assert "   My edited line one\n   second line" in combined["suggested_agent_task"]
    assert "Do the work for: Task one" not in combined["suggested_agent_task"]
    assert "Do the work for: Task two" in combined["suggested_agent_task"]


def test_the_default_title_is_the_shared_label_else_the_first_task_and_a_count(meeting_dir):
    ids = _write(meeting_dir, [_draft("Task one", related_group_label="Adele billing"), _draft("Task two", related_group_label="Adele billing", source_timestamp=20.0)])
    assert combine_proposals(MEETING, FILENAME, _items(ids))["source_task"] == "Adele billing"
    split_proposal(MEETING, FILENAME, _read(meeting_dir)[0]["id"])
    mixed = _write(meeting_dir, [_draft("Task one", related_group_label="A"), _draft("Task two", related_group_label="B", source_timestamp=20.0), _draft("Task three", source_timestamp=30.0)])
    assert combine_proposals(MEETING, FILENAME, _items(mixed))["source_task"] == "Task one and 2 more"


def test_long_and_messy_titles_are_normalized_and_bounded(meeting_dir):
    ids = _write(meeting_dir, [_draft("Task one"), _draft("Task two", source_timestamp=20.0)])
    combined = combine_proposals(MEETING, FILENAME, _items(ids), title="  spaced \n  out   " + "x" * 400)
    assert combined["source_task"].startswith("spaced out xxx") and len(combined["source_task"]) == 200


def test_invalid_requests_are_rejected_before_anything_is_written(meeting_dir):
    ids = _write(meeting_dir, [_draft("Task one"), _draft("Task two", source_timestamp=20.0)])
    before = _read(meeting_dir)
    with pytest.raises(ValueError):
        combine_proposals(MEETING, FILENAME, _items(ids[:1]))
    with pytest.raises(ValueError):
        combine_proposals(MEETING, FILENAME, _items([ids[0], ids[0]]))
    with pytest.raises(ValueError):
        combine_proposals(MEETING, FILENAME, _items([f"id-{n}" for n in range(MAX_COMBINED_PROPOSALS + 1)]))
    with pytest.raises(ValueError):
        combine_proposals(MEETING, "../evil.json", _items(ids))
    with pytest.raises(KeyError):
        combine_proposals(MEETING, FILENAME, _items([ids[0], "missing"]))
    with pytest.raises(FileNotFoundError):
        combine_proposals(MEETING, "analysis_20990101_000000.json", _items(ids))
    assert _read(meeting_dir) == before


@pytest.mark.parametrize(
    "status,kwargs",
    [("dismissed", {}), ("added_to_todos", {"todo_id": "todo-1"}), ("submitted", {"submitted_agent_task_id": "task-1"}), ("failed", {"todo_id": "todo-1"})],
)
def test_a_proposal_that_was_acted_on_cannot_be_combined(meeting_dir, status, kwargs):
    ids = _write(meeting_dir, [_draft("Task one"), _draft("Task two", source_timestamp=20.0)])
    update_proposal_outcome(MEETING, FILENAME, ids[0], status, kwargs.get("submitted_agent_task_id"), kwargs.get("todo_id"))
    with pytest.raises(ProposalConflict):
        combine_proposals(MEETING, FILENAME, _items(ids))
    assert all(proposal.get("combined_into_id") is None for proposal in _read(meeting_dir))


def test_an_original_or_a_combination_cannot_be_combined_a_second_time(meeting_dir):
    ids = _write(meeting_dir, [_draft("Task one"), _draft("Task two", source_timestamp=20.0), _draft("Task three", source_timestamp=30.0)])
    combined = combine_proposals(MEETING, FILENAME, _items(ids[:2]))
    with pytest.raises(ProposalConflict):
        combine_proposals(MEETING, FILENAME, _items([ids[1], ids[2]]))
    with pytest.raises(ProposalConflict):
        combine_proposals(MEETING, FILENAME, _items([combined["id"], ids[2]]))
    assert len(_read(meeting_dir)) == 4


def test_splitting_restores_the_originals_and_removes_the_combination(meeting_dir):
    ids = _write(meeting_dir, [_draft("Task one"), _draft("Task two", source_timestamp=20.0)])
    before = _read(meeting_dir)
    combined = combine_proposals(MEETING, FILENAME, _items(ids))
    result = split_proposal(MEETING, FILENAME, combined["id"])
    assert sorted(result["restored_ids"]) == sorted(ids)
    assert _read(meeting_dir) == before
    again = combine_proposals(MEETING, FILENAME, _items(ids))
    assert again["id"] == combined["id"]


def test_a_combination_with_a_todo_or_task_cannot_be_split_and_an_original_is_not_a_combination(meeting_dir):
    ids = _write(meeting_dir, [_draft("Task one"), _draft("Task two", source_timestamp=20.0)])
    combined = combine_proposals(MEETING, FILENAME, _items(ids))
    update_proposal_outcome(MEETING, FILENAME, combined["id"], "added_to_todos", None, "todo-9")
    with pytest.raises(ProposalConflict):
        split_proposal(MEETING, FILENAME, combined["id"])
    with pytest.raises(ProposalConflict):
        split_proposal(MEETING, FILENAME, ids[0])
    with pytest.raises(KeyError):
        split_proposal(MEETING, FILENAME, "missing")
    assert [proposal["combined_into_id"] for proposal in _read(meeting_dir)[1:]] == [combined["id"]] * 2


def test_the_combination_uses_the_existing_outcome_update(meeting_dir):
    ids = _write(meeting_dir, [_draft("Task one"), _draft("Task two", source_timestamp=20.0)])
    combined = combine_proposals(MEETING, FILENAME, _items(ids))
    updated = update_proposal_outcome(MEETING, FILENAME, combined["id"], "submitted", "agent-7", "todo-7")
    assert updated["execution_status"] == "submitted" and updated["todo_id"] == "todo-7"


def test_the_pending_count_counts_the_combination_and_not_its_originals(meeting_dir, monkeypatch):
    ids = _write(meeting_dir, [_draft("Task one"), _draft("Task two", source_timestamp=20.0), _draft("Task three", source_timestamp=30.0)])
    monkeypatch.setattr(analysis_summary.MeetingRecorder, "get_meeting_directory", staticmethod(lambda meeting_id: meeting_dir))
    assert analysis_summary._count_pending_actions(MEETING, FILENAME) == 3
    combine_proposals(MEETING, FILENAME, _items(ids[:2]))
    assert analysis_summary._count_pending_actions(MEETING, FILENAME) == 2


def test_the_module_uses_the_shared_meeting_directory_lookup():
    assert combined_proposals.MeetingRecorder is analysis_proposal_store.MeetingRecorder
