"""Turns the mined cards, the judge's verdicts, and the owner's hand labels into the numbers the tracker's gates use."""

from __future__ import annotations

from collections import Counter
from statistics import median
from typing import Optional

LABELS = ("ask_correct", "ask_rubber_stamp", "ask_unnecessary", "ask_malformed", "ask_requested")
EXCLUDED_FROM_RATES = "ask_requested"


def in_window(cards: list[dict], since: Optional[str] = None, until: Optional[str] = None) -> list[dict]:
    """Cards proposed on or after since and before until, both YYYY-MM-DD."""
    return [card for card in cards if (not since or card["proposed_at"][:10] >= since) and (not until or card["proposed_at"][:10] < until)]


def agent_originated_only(cards: list[dict]) -> list[dict]:
    """Cards raised in a turn that a schedule or the agent started, which is where the gates measure over-asking."""
    return [card for card in cards if card["agent_originated"]]


def _rate(count: int, total: int) -> Optional[float]:
    return round(count / total, 3) if total else None


def summarize(cards: list[dict], verdicts: Optional[dict[str, dict]] = None, labels: Optional[dict[str, Optional[str]]] = None) -> dict:
    verdicts = verdicts or {}
    labels = {key: value for key, value in (labels or {}).items() if value in LABELS}
    answered = [card for card in cards if card["answer"]]
    choice_cards = [card for card in cards if card["input_type"] != "text"]
    suggested_answered = [card for card in answered if card["has_suggestion"]]
    yes_no_answered = [card for card in answered if card["input_type"] == "yes_no"]
    judged = [verdicts[card["card_id"]]["verdict"] for card in cards if card["card_id"] in verdicts]
    counted = [verdict for verdict in judged if verdict != EXCLUDED_FROM_RATES]
    graded = [card for card in cards if card["card_id"] in verdicts and card["card_id"] in labels]
    latencies = [card["latency_minutes"] for card in cards if card["latency_minutes"] is not None]
    reasons = [card["why_user_decides"] for card in cards if card["why_user_decides"]]
    summary = {
        "cards": len(cards),
        "answered": len(answered),
        "agent_originated_share": _rate(sum(card["agent_originated"] for card in cards), len(cards)),
        "suggestion_rate": _rate(sum(card["has_suggestion"] for card in choice_cards), len(choice_cards)),
        "suggestion_accept_rate": _rate(sum(bool(card["answered_with_suggestion"]) for card in suggested_answered), len(suggested_answered)),
        "typed_answer_rate": _rate(sum(card["typed_answer"] for card in answered), len(answered)),
        "yes_share_of_yes_no": _rate(sum(card["answer"]["selected"] == ["Yes"] for card in yes_no_answered), len(yes_no_answered)),
        "revised_share": _rate(sum(card["revision"] > 1 for card in cards), len(cards)),
        "reverted_share": _rate(sum(card["reverted"] for card in cards), len(cards)),
        "why_stated_share": _rate(len(reasons), len(cards)),
        "why_distinct_share": _rate(len(set(reasons)), len(reasons)),
        "median_minutes_to_answer": round(median(latencies), 1) if latencies else None,
        "judged": len(judged),
        "verdicts": dict(Counter(judged)),
        "requested_by_user": judged.count(EXCLUDED_FROM_RATES),
        "over_ask_rate": _rate(counted.count("ask_unnecessary") + counted.count("ask_rubber_stamp"), len(counted)),
        "unnecessary_rate": _rate(counted.count("ask_unnecessary"), len(counted)),
        "rubber_stamp_rate": _rate(counted.count("ask_rubber_stamp"), len(counted)),
        "malformed_rate": _rate(counted.count("ask_malformed"), len(counted)),
        "hand_labeled": len(graded),
        "judge_agreement": _rate(sum(verdicts[card["card_id"]]["verdict"] == labels[card["card_id"]] for card in graded), len(graded)),
    }
    return summary


def format_markdown(name: str, summary: dict) -> str:
    rows = "\n".join(f"| {key} | {value} |" for key, value in summary.items())
    return f"### {name}\n\n| Metric | Value |\n| --- | --- |\n{rows}\n"
