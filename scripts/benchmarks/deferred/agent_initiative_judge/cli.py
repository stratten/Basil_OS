#!/usr/bin/env python3
"""Deferred: the model judge and hand-labeling tools for the decision-card baseline.

The owner put these out of scope for the agent-initiative workstream (decision D15 in the tracker). They are kept working, with their tests, in case a judge is wanted later. Nothing outside this folder imports them. They read the cards written by ``scripts/benchmarks/agent_initiative_baseline.py mine``::

    python scripts/benchmarks/deferred/agent_initiative_judge/cli.py sheet --count 60
    PYTHONPATH=backend/src .venv/bin/python scripts/benchmarks/deferred/agent_initiative_judge/cli.py judge --sample 60 --model-id <id> --live-model --yes
    python scripts/benchmarks/deferred/agent_initiative_judge/cli.py import-labels <csv>

``judge`` is a dry run until ``--live-model --yes`` is given, and a live run needs same-day spend authorization from the owner.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path

# The benchmarks folder holds a package named mlx, which would hide the real MLX library a local model needs.
BENCHMARKS_ROOT = Path(__file__).resolve().parents[2]
sys.path[:] = [entry for entry in sys.path if Path(entry or ".").resolve() != BENCHMARKS_ROOT]

SCRIPTS_ROOT = BENCHMARKS_ROOT.parent
if str(SCRIPTS_ROOT) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_ROOT))

from benchmarks.agent_initiative import corpus, metrics  # noqa: E402
from benchmarks.deferred.agent_initiative_judge import judging, sheet  # noqa: E402

RUN_DIRECTORY = corpus.REPO_ROOT / "local" / "agent-initiative"
CARDS_PATH = RUN_DIRECTORY / "cards.jsonl"
VERDICTS_PATH = RUN_DIRECTORY / "verdicts.json"
LABELS_PATH = RUN_DIRECTORY / "labels.json"
EXCLUDED_PATH = RUN_DIRECTORY / "excluded.json"
SHEET_PATH = RUN_DIRECTORY / "label-sheet.md"


def _import_labels(arguments: argparse.Namespace) -> int:
    labels, problems = sheet.labels_from_csv(Path(arguments.csv).expanduser())
    current = json.loads(LABELS_PATH.read_text(encoding="utf-8")) if LABELS_PATH.exists() else {}
    unknown = [card_id for card_id in labels if card_id not in current]
    current.update({card_id: label for card_id, label in labels.items() if card_id in current})
    corpus.assert_git_ignored(LABELS_PATH)
    LABELS_PATH.write_text(json.dumps(current, indent=2), encoding="utf-8")
    print(f"Imported {len(labels) - len(unknown)} labels; {sum(value is None for value in current.values())} cards are still unlabeled.")
    for line in [*problems, *(f"{card_id} is not in the sample and was ignored" for card_id in unknown)]:
        print(line, file=sys.stderr)
    return 1 if problems or unknown else 0


def _excluded() -> frozenset:
    """Card ids the owner removed from the hand sample because the user's own instruction asked for a decision card; the file maps each id to the reason."""
    return frozenset(json.loads(EXCLUDED_PATH.read_text(encoding="utf-8"))) if EXCLUDED_PATH.exists() else frozenset()


def _sheet(arguments: argparse.Namespace) -> int:
    chosen = sheet.sample_cards(metrics.in_window(corpus.read_corpus(CARDS_PATH), arguments.since, arguments.until), arguments.count, arguments.seed, _excluded())
    corpus.assert_git_ignored(SHEET_PATH)
    sheet.write_sheet(chosen, SHEET_PATH, LABELS_PATH)
    print(f"Wrote {len(chosen)} cards to {SHEET_PATH}; fill in {LABELS_PATH}")
    return 0


async def _judge(arguments: argparse.Namespace) -> int:
    cards = metrics.in_window(corpus.read_corpus(CARDS_PATH), arguments.since, arguments.until)
    if arguments.labeled:
        labeled = json.loads(LABELS_PATH.read_text(encoding="utf-8")) if LABELS_PATH.exists() else {}
        cards = [card for card in cards if card["card_id"] in labeled]
    elif arguments.sample:
        cards = sheet.sample_cards(cards, arguments.sample, arguments.seed, _excluded())
    pending = judging.pending_cards(cards, judging.load_cache(VERDICTS_PATH))
    print(f"{len(cards)} cards in the window; {len(pending)} need a model call with rubric {judging.rubric_fingerprint()}.")
    if not (arguments.live_model and arguments.yes):
        print("Dry run. Add --model-id, --live-model and --yes to spend the model calls.")
        return 0
    if not arguments.model_id:
        print("--model-id is required for a live run.", file=sys.stderr)
        return 2
    from api.core.models.model_invocation import call_model_with_schema
    from api.core.models.model_types import ModelCapability
    from api.core.services.model_service import get_model_service

    corpus.assert_git_ignored(VERDICTS_PATH)
    model = await get_model_service().load_model_by_id(arguments.model_id, {ModelCapability.REASONING})
    await judging.judge_cards(model, cards, VERDICTS_PATH, call_model_with_schema, print)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    importer = commands.add_parser("import-labels", help="read the verdict column of the hand-labeling CSV into labels.json")
    importer.add_argument("csv")
    for name in ("sheet", "judge"):
        command = commands.add_parser(name)
        command.add_argument("--since", help="YYYY-MM-DD, inclusive")
        command.add_argument("--until", help="YYYY-MM-DD, exclusive")
        command.add_argument("--seed", type=int, default=20261223)
        if name == "sheet":
            command.add_argument("--count", type=int, default=60)
        if name == "judge":
            command.add_argument("--sample", type=int, help="judge only this many cards, chosen the way the sheet chooses them")
            command.add_argument("--labeled", action="store_true", help="judge exactly the cards in the hand-labels file, so agreement is measured on the same cards")
            command.add_argument("--model-id")
            command.add_argument("--live-model", action="store_true")
            command.add_argument("--yes", action="store_true")
    arguments = parser.parse_args()
    if arguments.command == "judge":
        return asyncio.run(_judge(arguments))
    return {"sheet": _sheet, "import-labels": _import_labels}[arguments.command](arguments)


if __name__ == "__main__":
    raise SystemExit(main())
