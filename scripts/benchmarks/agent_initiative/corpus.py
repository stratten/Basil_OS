"""Mines decision cards, and the turns that raised them, from the local Basil database into a local-only corpus.

The output holds the owner's own words and the agent's drafts, so it is only ever written to a path that Git ignores (or outside the repository), never committed, and never sent anywhere except to a model the owner explicitly selects for the judge step.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

from benchmarks.voice_orchestrator.miner import _SECRET, REPO_ROOT, assert_git_ignored

DEFAULT_CORPUS_PATH = REPO_ROOT / "local" / "agent-initiative" / "cards.jsonl"
INSTRUCTION_CHARS = 600
DETAILS_CHARS = 1500
PROMPT_CHARS = 600
CREDENTIAL_PLACEHOLDER = "[withheld: looks like a credential]"
AGENT_ORIGIN_TYPES = ("scheduled_follow_up", "scheduled_task", "agent_follow_up", "agent_split")
# The opening of the message that carries submitted decisions back to the agent. It is a user turn, but the decisions are mined separately, so it is not an instruction. A backend test pins this to agent_checklist_decision_messages.
DECISIONS_MESSAGE_PREFIX = "These are my decisions on the proposals you attached to checklist items."


def _safe(value: Any, limit: int) -> str:
    """Clip text and withhold it when it looks like a credential; this is format detection on stored text, not a judgment about intent."""
    text = " ".join(str(value or "").split())[:limit]
    return CREDENTIAL_PLACEHOLDER if _SECRET.search(text) else text


def _object(raw: Any) -> Optional[dict]:
    try:
        value = json.loads(raw) if isinstance(raw, str) and raw.strip() else None
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def _moment(value: Any) -> Optional[datetime]:
    text = str(value or "").strip()[:19].replace("T", " ")
    try:
        return datetime.strptime(text, "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None


def _answer(decision: Optional[dict]) -> Optional[dict]:
    if not decision or decision.get("state") != "submitted":
        return None
    answer = decision.get("answer") or {}
    return {"selected": [str(value) for value in answer.get("selected") or []], "text": _safe(answer.get("text"), PROMPT_CHARS)}


def _card(row: sqlite3.Row, events: list[sqlite3.Row], turns: dict[str, sqlite3.Row], instructions: dict[str, list[tuple[int, str]]]) -> Optional[dict]:
    proposal = _object(row["proposal_json"])
    if not proposal:
        return None
    first = next((event for event in events if event["kind"] == "proposal"), None)
    turn = turns.get(str((first["agent_task_id"] if first else None) or proposal.get("proposed_by_task_id") or ""))
    sequence = int(turn["chain_sequence_number"] or 0) if turn else 0
    origin = (turn["origin_type"] if turn else None) or "user"
    instruction = next(((number, text) for number, text in reversed(instructions.get(str(row["root_task_id"]), [])) if number <= sequence), None)
    answer = _answer(_object(row["decision_json"]))
    suggested = proposal.get("suggested") or {"selected": [], "text": ""}
    has_suggestion = bool(suggested.get("selected") or suggested.get("text"))
    submitted = next((event for event in reversed(events) if event["kind"] == "submitted"), None)
    asked, decided = _moment(first["created_at"]) if first else None, _moment(submitted["created_at"]) if submitted else None
    latency = round((decided - asked).total_seconds() / 60, 1) if asked and decided and decided >= asked else None
    return {
        "card_id": hashlib.sha1(str(row["item_id"]).encode("utf-8")).hexdigest()[:12],
        "item_id": str(row["item_id"]),
        "root_task_id": str(row["root_task_id"]),
        "title": _safe(row["title"], PROMPT_CHARS),
        "prompt": _safe(proposal.get("prompt"), PROMPT_CHARS),
        "input_type": str(proposal.get("input_type") or "yes_no"),
        "options": [_safe(option, 200) for option in proposal.get("options") or []],
        "suggested": {"selected": [str(value) for value in suggested.get("selected") or []], "text": _safe(suggested.get("text"), PROMPT_CHARS)},
        "has_suggestion": has_suggestion,
        "why_user_decides": _safe(proposal.get("why_user_decides"), 400),
        "details": _safe(proposal.get("details_markdown"), DETAILS_CHARS),
        "proposed_at": str(proposal.get("proposed_at") or (first["created_at"] if first else "")),
        "revision": int(proposal.get("revision") or 1),
        "proposing_origin": str(origin),
        "agent_originated": origin in AGENT_ORIGIN_TYPES,
        "instruction": {"sequence": instruction[0], "text": _safe(instruction[1], INSTRUCTION_CHARS)} if instruction else None,
        "answer": answer,
        "answered_with_suggestion": (answer["selected"] == suggested.get("selected") and answer["text"] == _safe(suggested.get("text"), PROMPT_CHARS)) if answer and has_suggestion else None,
        "typed_answer": bool(answer and answer["text"] and str(proposal.get("input_type")) != "text"),
        "latency_minutes": latency,
        "reverted": any(event["kind"] == "reverted" for event in events),
    }


def mine_cards(database_path: Path) -> list[dict]:
    """Every checklist item that ever carried a proposal, oldest first, read-only."""
    connection = sqlite3.connect(f"file:{database_path}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        items = connection.execute(
            """
            SELECT i.id AS item_id, i.title, i.proposal_json, i.decision_json, s.root_task_id
            FROM agent_checklist_items i JOIN agent_work_sessions s ON s.id = i.session_id
            WHERE TRIM(COALESCE(i.proposal_json, '')) <> '' AND s.root_task_id IS NOT NULL
            ORDER BY i.created_at, i.id
            """
        ).fetchall()
        events: dict[str, list[sqlite3.Row]] = defaultdict(list)
        for event in connection.execute("SELECT item_id, kind, agent_task_id, created_at FROM agent_checklist_events ORDER BY created_at, id"):
            events[str(event["item_id"])].append(event)
        turns = {str(row["id"]): row for row in connection.execute("SELECT id, chain_sequence_number, origin_type FROM agent_tasks")}
        instructions: dict[str, list[tuple[int, str]]] = defaultdict(list)
        for row in connection.execute(
            """
            SELECT chain, sequence, text FROM (
                SELECT COALESCE(root_task_id, id) AS chain, chain_sequence_number AS sequence,
                       COALESCE(NULLIF(TRIM(original_prompt), ''), transcribed_prompt, '') AS text
                FROM agent_tasks WHERE origin_type IS NULL
            ) WHERE text NOT LIKE ? ORDER BY chain, sequence
            """,
            (DECISIONS_MESSAGE_PREFIX + "%",),
        ):
            instructions[str(row["chain"])].append((int(row["sequence"] or 0), str(row["text"])))
    finally:
        connection.close()
    cards = (_card(row, events.get(str(row["item_id"]), []), turns, instructions) for row in items)
    return [card for card in cards if card is not None]


def write_corpus(cards: list[dict], destination: Optional[Path] = None) -> Path:
    target = destination or DEFAULT_CORPUS_PATH
    assert_git_ignored(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("\n".join(json.dumps(card, ensure_ascii=False) for card in cards) + "\n", encoding="utf-8")
    return target


def read_corpus(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
