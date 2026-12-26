"""Guards for the decision-card baseline in scripts/benchmarks/agent_initiative (no model is loaded and no real database is read)."""

from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path

import pytest

SCRIPTS_ROOT = Path(__file__).resolve().parents[4] / "scripts"
if str(SCRIPTS_ROOT) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_ROOT))

from benchmarks.agent_initiative import corpus, metrics  # noqa: E402
from benchmarks.voice_orchestrator.miner import CorpusLocationError  # noqa: E402

SCHEMA = """
CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, root_task_id TEXT, chain_sequence_number INTEGER, origin_type TEXT, original_prompt TEXT, transcribed_prompt TEXT);
CREATE TABLE agent_work_sessions (id TEXT PRIMARY KEY, root_task_id TEXT);
CREATE TABLE agent_checklist_items (id TEXT PRIMARY KEY, session_id TEXT, title TEXT, proposal_json TEXT, decision_json TEXT, created_at TEXT);
CREATE TABLE agent_checklist_events (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id TEXT, kind TEXT, agent_task_id TEXT, created_at TEXT);
"""
DECISIONS_MESSAGE = "These are my decisions on the proposals you attached to checklist items. Item abc: Reply?"


def _proposal(**overrides):
    proposal = {"prompt": "Send it?", "input_type": "yes_no", "options": [], "details_markdown": "Draft text", "suggested": {"selected": [], "text": ""}, "revision": 1, "proposed_at": "2026-12-10T09:00:00+00:00"}
    proposal.update(overrides)
    return json.dumps(proposal)


def _decision(selected, text="", state="submitted"):
    return json.dumps({"state": state, "answer": {"selected": selected, "text": text}, "proposal_revision": 1})


@pytest.fixture
def database(tmp_path):
    path = tmp_path / "knowledge_base.db"
    connection = sqlite3.connect(path)
    connection.executescript(SCHEMA)
    connection.executemany(
        "INSERT INTO agent_tasks VALUES (?, ?, ?, ?, ?, ?)",
        [
            ("root", None, 0, None, "Triage my inbox and draft replies", "Triage my inbox"),
            ("decided", "root", 1, None, DECISIONS_MESSAGE, DECISIONS_MESSAGE),
            ("follow", "root", 2, "scheduled_follow_up", "Check again", "Check again"),
            ("user2", "root", 3, None, "Yes, do the obvious things", "Yes, do the obvious things"),
        ],
    )
    connection.execute("INSERT INTO agent_work_sessions VALUES ('s1', 'root')")
    connection.executemany(
        "INSERT INTO agent_checklist_items VALUES (?, 's1', ?, ?, ?, ?)",
        [
            ("i1", "Reply to Dana", _proposal(suggested={"selected": ["Yes"], "text": ""}), _decision(["Yes"]), "2026-12-10 09:00:00"),
            ("i2", "Archive newsletter", _proposal(prompt="Archive it? api_key=sk-abcdefghijklmnopqrstuvwxyz", proposed_at="2026-12-11T09:00:00+00:00"), None, "2026-12-11 09:00:00"),
            ("i3", "No card here", None, None, "2026-12-12 09:00:00"),
            ("i4", "Pick a day", _proposal(input_type="selection", options=["Mon", "Tue"], revision=2, proposed_at="2026-12-13T09:00:00+00:00"), _decision(["Mon"], "or maybe Wednesday"), "2026-12-13 09:00:00"),
        ],
    )
    connection.executemany(
        "INSERT INTO agent_checklist_events (item_id, kind, agent_task_id, created_at) VALUES (?, ?, ?, ?)",
        [
            ("i1", "proposal", "root", "2026-12-10 09:00:00"),
            ("i1", "submitted", "root", "2026-12-10 09:30:00"),
            ("i2", "proposal", "follow", "2026-12-11 09:00:00"),
            ("i4", "proposal", "user2", "2026-12-13 09:00:00"),
            ("i4", "reverted", "user2", "2026-12-13 09:10:00"),
        ],
    )
    connection.commit()
    connection.close()
    return path


def _cards(database):
    return {card["title"]: card for card in corpus.mine_cards(database)}


def test_mining_keeps_only_items_that_carried_a_proposal_and_links_the_turn_and_instruction(database):
    cards = _cards(database)

    assert sorted(cards) == ["Archive newsletter", "Pick a day", "Reply to Dana"]
    reply = cards["Reply to Dana"]
    assert reply["proposing_origin"] == "user" and reply["agent_originated"] is False
    assert reply["instruction"] == {"sequence": 0, "text": "Triage my inbox and draft replies"}
    assert reply["has_suggestion"] is True and reply["answered_with_suggestion"] is True and reply["latency_minutes"] == 30.0
    assert cards["Archive newsletter"]["proposing_origin"] == "scheduled_follow_up" and cards["Archive newsletter"]["agent_originated"] is True


def test_the_decisions_message_is_not_an_instruction_and_a_later_user_turn_is(database):
    cards = _cards(database)

    assert cards["Archive newsletter"]["instruction"]["text"] == "Triage my inbox and draft replies"
    assert cards["Pick a day"]["instruction"] == {"sequence": 3, "text": "Yes, do the obvious things"}


def test_typed_answers_reverts_and_revisions_are_recorded(database):
    pick = _cards(database)["Pick a day"]

    assert pick["typed_answer"] is True and pick["answer"]["selected"] == ["Mon"] and pick["reverted"] is True and pick["revision"] == 2
    assert pick["answered_with_suggestion"] is None and pick["has_suggestion"] is False


def test_text_that_looks_like_a_credential_is_withheld_not_copied(database):
    card = _cards(database)["Archive newsletter"]

    assert card["prompt"] == corpus.CREDENTIAL_PLACEHOLDER
    assert "sk-abcdef" not in json.dumps(card)


def test_the_decisions_prefix_matches_the_message_the_backend_sends():
    from api.services.agent_processing.lifecycle.runtime import agent_checklist_decision_messages as messages

    assert messages.DECISIONS_MESSAGE_INTRO.startswith(corpus.DECISIONS_MESSAGE_PREFIX)


def test_the_corpus_is_refused_in_a_tracked_repository_path():
    with pytest.raises(CorpusLocationError):
        corpus.write_corpus([], corpus.REPO_ROOT / "scripts" / "benchmarks" / "agent_initiative_cards.jsonl")


def test_the_corpus_round_trips_outside_the_repository(database, tmp_path):
    cards = corpus.mine_cards(database)
    target = corpus.write_corpus(cards, tmp_path / "cards.jsonl")

    assert corpus.read_corpus(target) == cards


def test_metrics_count_suggestions_typed_answers_and_windows(database):
    cards = corpus.mine_cards(database)
    summary = metrics.summarize(cards)

    assert summary["cards"] == 3 and summary["answered"] == 2
    assert summary["suggestion_rate"] == round(1 / 3, 3) and summary["suggestion_accept_rate"] == 1.0
    assert summary["typed_answer_rate"] == 0.5 and summary["agent_originated_share"] == round(1 / 3, 3)
    assert metrics.summarize([])["cards"] == 0 and metrics.summarize([])["suggestion_rate"] is None
    assert [card["title"] for card in metrics.in_window(cards, since="2026-12-11", until="2026-12-13")] == ["Archive newsletter"]


def test_metrics_report_how_many_cards_state_a_reason_and_how_many_of_those_repeat(database):
    cards = corpus.mine_cards(database)
    cards[0]["why_user_decides"] = "It sends mail."
    cards[1]["why_user_decides"] = "It sends mail."

    summary = metrics.summarize(cards)

    assert summary["why_stated_share"] == round(2 / 3, 3) and summary["why_distinct_share"] == 0.5
    assert metrics.summarize(corpus.mine_cards(database))["why_distinct_share"] is None


def test_metrics_grade_the_judge_against_hand_labels(database):
    cards = corpus.mine_cards(database)
    verdicts = {card["card_id"]: {"verdict": "ask_unnecessary", "reason": "r"} for card in cards}
    labels = {cards[0]["card_id"]: "ask_unnecessary", cards[1]["card_id"]: "ask_correct", cards[2]["card_id"]: None, "unknown": "ask_correct"}
    summary = metrics.summarize(cards, verdicts, labels)

    assert summary["over_ask_rate"] == 1.0 and summary["hand_labeled"] == 2 and summary["judge_agreement"] == 0.5


def test_rubber_stamps_count_as_over_asks_and_cards_the_user_requested_count_as_neither(database):
    cards = corpus.mine_cards(database)
    names = ["ask_unnecessary", "ask_rubber_stamp", "ask_requested"]
    verdicts = {card["card_id"]: {"verdict": name, "reason": "r"} for card, name in zip(cards, names)}

    summary = metrics.summarize(cards, verdicts)

    assert summary["judged"] == 3 and summary["requested_by_user"] == 1
    assert summary["over_ask_rate"] == 1.0 and summary["unnecessary_rate"] == 0.5 and summary["rubber_stamp_rate"] == 0.5 and summary["malformed_rate"] == 0.0


def test_the_agent_originated_slice_keeps_only_cards_from_schedule_or_agent_turns(database):
    cards = corpus.mine_cards(database)

    sliced = metrics.agent_originated_only(cards)

    assert sliced and all(card["agent_originated"] for card in sliced) and len(sliced) < len(cards)


def test_a_hand_label_of_requested_is_graded_like_any_other(database):
    cards = corpus.mine_cards(database)
    verdicts = {cards[0]["card_id"]: {"verdict": "ask_requested", "reason": "r"}, cards[1]["card_id"]: {"verdict": "ask_correct", "reason": "r"}}
    labels = {cards[0]["card_id"]: "ask_requested", cards[1]["card_id"]: "ask_rubber_stamp"}

    assert metrics.summarize(cards, verdicts, labels)["judge_agreement"] == 0.5
