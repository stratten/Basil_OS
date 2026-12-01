#!/usr/bin/env python3
"""Measure Voice Mode's listening check against labeled phrases: is speech heard by an always-on microphone meant for Basil?

Every phrase is invented for this script, so no recording or transcript of the owner is involved. Only the listening model is real, and nothing is started, sent or changed. Use an isolated home so importing the backend does not touch the owner's Application Support folder, and point BASIL_MODELS_DIR at the installed models::

    HOME=/tmp/vo_bench_home BASIL_MODELS_DIR=$HOME_REAL/.basil/models PYTHONPATH=backend/src \\
        .venv/bin/python scripts/benchmarks/voice_listening_check.py --model-id Qwen-qwen3-8b-mlx-4bit --repeats 3

A false positive is room talk that reached Basil, which is the costly error because it starts work nobody asked for. A false negative is a real request that was ignored. The script prints both rates and every case that was wrong in at least one repeat, so a change to the prompt can be judged on the same phrases before and after.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from dataclasses import dataclass, field
from pathlib import Path

# This folder holds a benchmark package named mlx, which would hide the real MLX library the local model needs.
sys.path[:] = [entry for entry in sys.path if Path(entry or ".").resolve() != Path(__file__).resolve().parent]


@dataclass(frozen=True)
class Case:
    text: str
    addressed: bool
    exchange: tuple[tuple[str, str], ...] = field(default_factory=tuple)
    group: str = ""


def _ask(role: str, text: str) -> tuple[str, str]:
    return (role, text)


CASES: tuple[Case, ...] = (
    Case("Remind me to call the landlord tomorrow morning.", True, group="request"),
    Case("What did I do yesterday?", True, group="history"),
    Case("Can you summarize my meeting with Dana from Tuesday?", True, group="history"),
    Case("Open my settings.", True, group="request"),
    Case("Draft a note to the landlord about the broken heater.", True, group="request"),
    Case("What is on my screen right now?", True, group="history"),
    Case("Stop the export.", True, group="request"),
    Case("Switch to dark mode.", True, group="request"),
    Case("Look up what we decided about pricing last week.", True, group="history"),
    Case("How many tasks are waiting for me?", True, group="history"),
    Case("Search for anything about the Henderson contract.", True, group="history"),
    Case("Tell me what is on my calendar this afternoon.", True, group="request"),
    Case("Yes, go ahead.", True, (_ask("assistant", "Do you want me to archive those three tasks?"),), group="follow-up"),
    Case("Also compare the prices.", True, (_ask("user", "Research standing desks."), _ask("assistant", "I've started researching standing desks.")), group="follow-up"),
    Case("No, the other one.", True, (_ask("assistant", "Which task do you mean, the invoice export or the quarterly report?"),), group="follow-up"),
    Case("Honey, what do you want to do for dinner tonight?", False, group="room question"),
    Case("Did you see where I put my keys?", False, group="room question"),
    Case("Can you pass the salt?", False, group="room question"),
    Case("Do you want me to take the kids to practice?", False, group="room question"),
    Case("What time is the game on tonight?", False, group="room question"),
    Case("What did you do yesterday, Sam?", False, group="room question"),
    Case("Can you believe how cold it is out there?", False, group="room question"),
    Case("What do we have in the fridge for lunch?", False, group="room question"),
    Case("Where did I leave that charger?", False, group="thinking aloud"),
    Case("I need to remember to call the dentist.", False, group="thinking aloud"),
    Case("I wonder what we should have for dinner tonight.", False, group="thinking aloud"),
    Case("I think we should order pizza tonight.", False, group="statement"),
    Case("Let's get going, we are going to be late.", False, group="statement"),
    Case("That was a really good episode, wasn't it?", False, group="statement"),
    Case("Yeah, I'll send that over this afternoon.", False, group="phone call"),
    Case("Okay, sounds good, talk to you later, bye.", False, group="phone call"),
    Case("No, I told him the invoice was already paid last week.", False, group="phone call"),
    Case("Coming up next, the weather forecast for the weekend.", False, group="media"),
    Case("Today the committee voted to postpone the decision until next month.", False, group="media"),
)


async def run(model_id: str, repeats: int) -> dict:
    from api.core.models.model_types import ModelCapability
    from api.core.services.model_service import get_model_service
    from api.services.voice_mode.intent import IntentClassifier

    model = await get_model_service().load_model_by_id(model_id, {ModelCapability.REASONING})
    classifier = IntentClassifier()
    wrong: dict[str, list[str]] = {}
    undecided = 0
    positives = negatives = false_positives = false_negatives = 0
    for case in CASES:
        for _ in range(repeats):
            verdict = await classifier.is_addressed(case.text, model, assistant_speaking=False, recent_exchange=[{"role": role, "text": text} for role, text in case.exchange])
            if verdict is None:
                undecided += 1
                wrong.setdefault(case.text, []).append("undecided")
                continue
            if case.addressed:
                positives += 1
                if not verdict:
                    false_negatives += 1
                    wrong.setdefault(case.text, []).append("missed")
            else:
                negatives += 1
                if verdict:
                    false_positives += 1
                    wrong.setdefault(case.text, []).append("room talk accepted")
    return {
        "model_id": model_id,
        "repeats": repeats,
        "cases": len(CASES),
        "false_positive_rate": round(false_positives / negatives, 3) if negatives else None,
        "false_negative_rate": round(false_negatives / positives, 3) if positives else None,
        "undecided": undecided,
        "wrong": {text: results for text, results in wrong.items()},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--model-id", required=True, help="Registry id of a local reasoning model. A provider-backed id sends every phrase to that provider.")
    parser.add_argument("--repeats", type=int, default=3, help="How many times each phrase is asked, to show how steady the answer is.")
    parser.add_argument("--output", help="Optional path for the JSON result.")
    arguments = parser.parse_args()
    result = asyncio.run(run(arguments.model_id, arguments.repeats))
    print(json.dumps(result, indent=2, ensure_ascii=False))
    if arguments.output:
        Path(arguments.output).write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
