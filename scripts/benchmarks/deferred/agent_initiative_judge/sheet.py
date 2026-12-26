"""Builds the hand-labeling sheet: a deterministic, stratified sample of cards for the owner to read, plus an empty labels file."""

from __future__ import annotations

import csv
import json
import random
from collections import defaultdict
from pathlib import Path

from benchmarks.agent_initiative.metrics import LABELS


def sample_cards(cards: list[dict], count: int, seed: int, exclude: frozenset = frozenset()) -> list[dict]:
    """Round-robin across the strata of who started the turn and whether the user took the agent's suggestion, so no group is drowned out. Excluded card ids are skipped in order and replaced by the next cards in the same order, so removing a card never reshuffles the rest."""
    if exclude:
        return [card for card in sample_cards(cards, count + len(exclude), seed) if card["card_id"] not in exclude][:count]
    strata: dict[tuple, list[dict]] = defaultdict(list)
    for card in cards:
        strata[(card["agent_originated"], card["answered_with_suggestion"], card["input_type"] == "yes_no")].append(card)
    generator = random.Random(seed)
    for group in strata.values():
        generator.shuffle(group)
    chosen: list[dict] = []
    groups = [strata[key] for key in sorted(strata, key=str)]
    while len(chosen) < count and any(groups):
        for group in groups:
            if group and len(chosen) < count:
                chosen.append(group.pop())
    return chosen


def render_sheet(cards: list[dict]) -> str:
    parts = [f"# Hand-labeling sheet\n\nPut one of {', '.join(LABELS)} against each card id in the labels file. Judge the card as it was raised, not by how you answered.\n"]
    for card in cards:
        instruction = (card.get("instruction") or {}).get("text") or "(none found)"
        suggested = "; ".join([*card["suggested"]["selected"], card["suggested"]["text"]]).strip("; ") or "(none)"
        parts.append(
            f"## {card['card_id']}\n\n- Started by: {card['proposing_origin']}\n- Your latest instruction: {instruction}\n- Item: {card['title']}\n- Question: {card['prompt']}\n"
            f"- Type and options: {card['input_type']}; {', '.join(card['options']) or '(none)'}\n- Recommended: {suggested}\n- Details: {card['details'] or '(none)'}\n"
        )
    return "\n".join(parts)


SPOKEN_LABELS = {"correct": "ask_correct", "rubber stamp": "ask_rubber_stamp", "unnecessary": "ask_unnecessary", "malformed": "ask_malformed", "requested": "ask_requested"}


def labels_from_csv(csv_path: Path) -> tuple[dict[str, str], list[str]]:
    """Read the owner's verdict column from the CSV. The column holds the plain words of the labeling guide (a leading "Yes -" and any case or hyphenation are tolerated); returns the labels by card id and a list of rows whose verdict was not recognized, which are left out."""
    labels: dict[str, str] = {}
    problems: list[str] = []
    with csv_path.open(newline="", encoding="utf-8-sig") as handle:
        for position, row in enumerate(csv.reader(handle)):
            if position == 0 or len(row) < 10 or not row[9].strip():
                continue
            spoken = row[9].strip().lower().replace("-", " ").replace("_", " ")
            spoken = " ".join(spoken.split())
            if spoken.startswith("yes "):
                spoken = spoken[4:].strip()
            if spoken in SPOKEN_LABELS:
                labels[row[1]] = SPOKEN_LABELS[spoken]
            else:
                problems.append(f"row {row[0]} ({row[1]}): \"{row[9].strip()}\" is not one of {', '.join(SPOKEN_LABELS)}")
    return labels, problems


def write_sheet(cards: list[dict], sheet_path: Path, labels_path: Path) -> None:
    sheet_path.parent.mkdir(parents=True, exist_ok=True)
    sheet_path.write_text(render_sheet(cards), encoding="utf-8")
    if not labels_path.exists():
        labels_path.write_text(json.dumps({card["card_id"]: None for card in cards}, indent=2), encoding="utf-8")
