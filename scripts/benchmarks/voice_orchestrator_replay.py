#!/usr/bin/env python3
"""Replay spoken-request scenarios through the voice orchestrator and score what the model decides.

Basil's own services are stubbed, so nothing is started, stopped, sent or changed. Only the orchestrator model is real. Use an isolated home so importing the backend does not touch the owner's Application Support folder, and point BASIL_MODELS_DIR at the installed models::

    HOME=/tmp/vo_bench_home BASIL_MODELS_DIR=$HOME_REAL/.basil/models PYTHONPATH=backend/src \\
        .venv/bin/python scripts/benchmarks/voice_orchestrator_replay.py run --model-id Qwen-qwen35-4b-q4km

Subcommands:

* ``run`` replays the committed synthetic set (default) or a mined JSONL corpus and writes a JSON result under local/orchestrator-replay/.
* ``mine`` reads real spoken requests from a local Basil database, read-only, into local/orchestrator-corpus/scenarios.jsonl. The output is the owner's own words and is refused anywhere Git does not ignore.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path

# This folder holds a benchmark package named mlx, which would hide the real MLX library an MLX model needs.
sys.path[:] = [entry for entry in sys.path if Path(entry or ".").resolve() != Path(__file__).resolve().parent]

SCRIPTS_ROOT = Path(__file__).resolve().parents[1]
if str(SCRIPTS_ROOT) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_ROOT))

from benchmarks.voice_orchestrator import miner  # noqa: E402
from benchmarks.voice_orchestrator.scenarios import SYNTHETIC_SCENARIOS, by_id, load_scenarios  # noqa: E402
from benchmarks.voice_orchestrator.scoring import ScenarioScore, summarize  # noqa: E402

DEFAULT_RUN_DIRECTORY = miner.REPO_ROOT / "local" / "orchestrator-replay"


def _print_progress(score: ScenarioScore) -> None:
    verdict = "PASS" if score.passed else "FAIL"
    first = f"{score.first_call_seconds:.1f}s" if score.first_call_seconds is not None else "-"
    print(f"{verdict} {score.scenario_id:<34} first={score.first_tool or '-':<22} {first:>6} tools={score.tools} {'; '.join(score.notes)}", flush=True)


async def _run(arguments: argparse.Namespace) -> int:
    from api.core.models.model_types import ModelCapability
    from api.core.services.model_service import get_model_service

    from benchmarks.voice_orchestrator.replay import run_scenarios

    if arguments.scenarios == "synthetic":
        scenarios = list(SYNTHETIC_SCENARIOS)
    else:
        scenarios = load_scenarios(Path(arguments.scenarios), arguments.limit)
    if arguments.only:
        scenarios = by_id(scenarios, arguments.only.split(","))
    if not scenarios:
        print("No scenarios selected.", file=sys.stderr)
        return 2
    output = Path(arguments.output) if arguments.output else DEFAULT_RUN_DIRECTORY / f"{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}-{arguments.model_id}.json"
    miner.assert_git_ignored(output)
    model = await get_model_service().load_model_by_id(arguments.model_id, {ModelCapability.REASONING})
    scores = await run_scenarios(model, scenarios, _print_progress)
    summary = summarize(scores)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps({"model_id": arguments.model_id, "scenario_source": arguments.scenarios, "summary": summary, "scores": [asdict(score) for score in scores]}, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(summary, indent=2))
    print(f"Wrote {output}")
    return 0


def _mine(arguments: argparse.Namespace) -> int:
    scenarios = miner.mine_scenarios(Path(arguments.database), arguments.limit)
    destination = miner.write_corpus(scenarios, Path(arguments.output) if arguments.output else None)
    print(f"Wrote {len(scenarios)} scenarios to {destination}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    run = commands.add_parser("run", help="Replay scenarios against a local model.")
    run.add_argument("--model-id", required=True, help="Registry id of a reasoning model. A local one runs on this Mac. A provider-backed id sends every scenario's text, including its stubbed task titles, to that provider, so run it only with the owner's explicit authorization.")
    run.add_argument("--scenarios", default="synthetic", help="'synthetic' or the path of a mined JSONL corpus.")
    run.add_argument("--limit", type=int, default=None, help="At most this many mined scenarios.")
    run.add_argument("--only", default=None, help="Comma-separated scenario ids.")
    run.add_argument("--output", default=None, help="Result file. Must be Git-ignored when inside the repository.")
    mine = commands.add_parser("mine", help="Mine real spoken requests from a local database into a local-only corpus.")
    mine.add_argument("--database", required=True, help="Path of the Basil SQLite database. It is opened read-only.")
    mine.add_argument("--limit", type=int, default=200)
    mine.add_argument("--output", default=None, help="Corpus file. Must be Git-ignored when inside the repository.")
    arguments = parser.parse_args()
    if arguments.command == "run":
        return asyncio.run(_run(arguments))
    return _mine(arguments)


if __name__ == "__main__":
    raise SystemExit(main())
