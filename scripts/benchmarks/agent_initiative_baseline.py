#!/usr/bin/env python3
"""Measure how often the agent raises decision cards and how they are answered, from the owner's own decision-card history.

Everything is local and read-only against the Basil database. No model is used. The judge and hand-labeling tools were deferred (decision D15) and live in ``scripts/benchmarks/deferred/agent_initiative_judge/``::

    python scripts/benchmarks/agent_initiative_baseline.py mine
    python scripts/benchmarks/agent_initiative_baseline.py report --since 2026-12-01 --until 2027-01-15

Subcommands:

* ``mine`` writes local/agent-initiative/cards.jsonl, the owner's cards with the turn and instruction that preceded each. It is refused anywhere Git does not ignore.
* ``report`` prints the metrics for a date window; ``--agent-originated`` keeps only cards raised in turns that a schedule or the agent started.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

# This folder holds a benchmark package named mlx, which would hide the real MLX library a local model needs.
sys.path[:] = [entry for entry in sys.path if Path(entry or ".").resolve() != Path(__file__).resolve().parent]

SCRIPTS_ROOT = Path(__file__).resolve().parents[1]
if str(SCRIPTS_ROOT) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_ROOT))

from benchmarks.agent_initiative import corpus, metrics  # noqa: E402

DEFAULT_DATABASE = Path.home() / ".basil" / "knowledge_base.db"
RUN_DIRECTORY = corpus.REPO_ROOT / "local" / "agent-initiative"
CARDS_PATH = RUN_DIRECTORY / "cards.jsonl"


def _mine(arguments: argparse.Namespace) -> int:
    cards = corpus.mine_cards(Path(arguments.database))
    destination = corpus.write_corpus(cards, Path(arguments.output) if arguments.output else None)
    print(f"Wrote {len(cards)} cards to {destination}")
    return 0


def _report(arguments: argparse.Namespace) -> int:
    cards = metrics.in_window(corpus.read_corpus(CARDS_PATH), arguments.since, arguments.until)
    window = f"{arguments.since or 'start'} to {arguments.until or 'now'}"
    if arguments.agent_originated:
        cards = metrics.agent_originated_only(cards)
        window += " (agent-originated cards only)"
    print(metrics.format_markdown(window, metrics.summarize(cards)))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    mine = commands.add_parser("mine")
    mine.add_argument("--database", default=str(DEFAULT_DATABASE))
    mine.add_argument("--output")
    report = commands.add_parser("report")
    report.add_argument("--since", help="YYYY-MM-DD, inclusive")
    report.add_argument("--until", help="YYYY-MM-DD, exclusive")
    report.add_argument("--agent-originated", action="store_true", help="only cards raised in turns that a schedule or the agent started")
    arguments = parser.parse_args()
    return {"mine": _mine, "report": _report}[arguments.command](arguments)


if __name__ == "__main__":
    raise SystemExit(main())
