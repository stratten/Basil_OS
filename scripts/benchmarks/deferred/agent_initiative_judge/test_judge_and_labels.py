"""Deferred: tests for the archived judge and hand-labeling tools. Not collected by the backend suite; run with `cd backend && PYTHONPATH=src ../.venv/bin/python -m pytest ../scripts/benchmarks/deferred/agent_initiative_judge/test_judge_and_labels.py`."""

from __future__ import annotations

import asyncio
import json
import sqlite3
import sys
from pathlib import Path

import pytest

SCRIPTS_ROOT = Path(__file__).resolve().parents[3]
if str(SCRIPTS_ROOT) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_ROOT))

from benchmarks.agent_initiative import corpus  # noqa: E402
from benchmarks.deferred.agent_initiative_judge import judging, sheet  # noqa: E402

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


def test_excluded_cards_are_replaced_by_the_next_cards_without_reshuffling_the_rest(database):
    cards = corpus.mine_cards(database)
    full = [card["card_id"] for card in sheet.sample_cards(cards, 3, seed=3)]

    without_first = [card["card_id"] for card in sheet.sample_cards(cards, 2, seed=3, exclude=frozenset(full[:1]))]

    assert without_first == full[1:3]
    assert sheet.sample_cards(cards, 2, seed=3, exclude=frozenset()) == sheet.sample_cards(cards, 2, seed=3)


def test_the_labeling_csv_is_read_with_the_owners_own_wording(tmp_path):
    path = tmp_path / "labels.csv"
    header = ["#", "card id", "who", "instruction", "item", "question", "type", "recommended", "details", "YOUR VERDICT", "notes"]
    rows = [["1", "aaa", "", "", "", "", "", "", "", "Yes - rubber stamp", ""], ["2", "bbb", "", "", "", "", "", "", "", " Correct ", ""], ["3", "ccc", "", "", "", "", "", "", "", "rubber-stamp", ""],
            ["4", "ddd", "", "", "", "", "", "", "", "", ""], ["5", "eee", "", "", "", "", "", "", "", "maybe", ""], ["6", "fff", "", "", "", "", "", "", "", "Yes", ""]]
    path.write_text("\ufeff" + "\n".join(",".join(f'"{cell}"' for cell in row) for row in [header, *rows]), encoding="utf-8")

    labels, problems = sheet.labels_from_csv(path)

    assert labels == {"aaa": "ask_rubber_stamp", "bbb": "ask_correct", "ccc": "ask_rubber_stamp"}
    assert len(problems) == 2 and "row 5" in problems[0] and "row 6" in problems[1]


def test_the_sample_is_deterministic_and_covers_each_group(database):
    cards = corpus.mine_cards(database)

    first = sheet.sample_cards(cards, 2, seed=3)
    assert first == sheet.sample_cards(cards, 2, seed=3)
    assert len(sheet.sample_cards(cards, 10, seed=3)) == 3
    assert "Reply to Dana" in sheet.render_sheet(cards)


def test_the_sheet_writes_an_empty_labels_file_once(database, tmp_path):
    cards = corpus.mine_cards(database)
    labels = tmp_path / "labels.json"

    sheet.write_sheet(cards, tmp_path / "sheet.md", labels)
    labels.write_text(json.dumps({cards[0]["card_id"]: "ask_correct"}), encoding="utf-8")
    sheet.write_sheet(cards, tmp_path / "sheet.md", labels)

    assert json.loads(labels.read_text(encoding="utf-8")) == {cards[0]["card_id"]: "ask_correct"}


class _Response:
    def __init__(self, value):
        self.value = value


def test_the_judge_prompt_never_contains_the_users_answer(database):
    card = _cards(database)["Pick a day"]
    prompt = judging.build_prompt(card)

    assert "or maybe Wednesday" not in prompt and "Yes, do the obvious things" in prompt and "ask_unnecessary" in prompt and "ask_rubber_stamp" in prompt and "ask_requested" in prompt


def test_the_judge_caches_verdicts_and_never_pays_for_a_card_twice(database, tmp_path):
    cards = corpus.mine_cards(database)
    calls = []

    async def caller(model, prompt, response_model, max_tokens):
        calls.append(prompt)
        return _Response(response_model(verdict="ask_correct", reason="Only the user can send it."))

    first = asyncio.run(judging.judge_cards(None, cards, tmp_path / "verdicts.json", caller))
    second = asyncio.run(judging.judge_cards(None, cards, tmp_path / "verdicts.json", caller))

    assert len(calls) == 3 and first == second and set(first) == {card["card_id"] for card in cards}


def test_an_invalid_verdict_is_rejected_by_the_schema():
    with pytest.raises(ValueError):
        judging.CardVerdict(verdict="maybe", reason="x")
    with pytest.raises(ValueError):
        judging.CardVerdict(verdict="ask_correct", reason="x", extra="y")


def test_the_judge_command_is_a_dry_run_without_the_live_flags(database, tmp_path, monkeypatch, capsys):
    import argparse
    import importlib.util

    spec = importlib.util.spec_from_file_location("agent_initiative_judge_cli", Path(__file__).parent / "cli.py")
    cli = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cli)
    corpus.write_corpus(corpus.mine_cards(database), tmp_path / "cards.jsonl")
    monkeypatch.setattr(cli, "CARDS_PATH", tmp_path / "cards.jsonl")
    monkeypatch.setattr(cli, "VERDICTS_PATH", tmp_path / "verdicts.json")

    code = asyncio.run(cli._judge(argparse.Namespace(since=None, until=None, sample=None, labeled=False, seed=1, model_id="m", live_model=False, yes=False)))

    assert code == 0 and "Dry run" in capsys.readouterr().out and not (tmp_path / "verdicts.json").exists()

    first = corpus.read_corpus(tmp_path / "cards.jsonl")[0]["card_id"]
    (tmp_path / "labels.json").write_text(json.dumps({first: None}), encoding="utf-8")
    monkeypatch.setattr(cli, "LABELS_PATH", tmp_path / "labels.json")
    asyncio.run(cli._judge(argparse.Namespace(since=None, until=None, sample=None, labeled=True, seed=1, model_id="m", live_model=False, yes=False)))

    assert "1 cards in the window; 1 need a model call" in capsys.readouterr().out
