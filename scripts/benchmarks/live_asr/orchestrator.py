"""Run the live-ASR replay matrix: one worker subprocess per run, cool-downs between runs, aggregated into validated result JSON.

Run from the repository root:

    PYTHONPATH=scripts:backend/src .venv/bin/python -m benchmarks.live_asr.orchestrator --stage screen
    PYTHONPATH=scripts:backend/src .venv/bin/python -m benchmarks.live_asr.orchestrator --stage confirm --configs C0 C1 M1 --fixtures F1 F2a F3a F4 --runs 3

`--smoke` truncates every slice and is never reportable. Raw worker output goes under ~/.basil-bench/live-asr/runs/<stamp>/; the aggregated result goes through `benchmarks.common.results` (BASIL_BENCH_DIR overrides the folder).
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

REPO_ROOT = Path(__file__).resolve().parents[3]
RUNS_ROOT = Path.home() / ".basil-bench" / "live-asr" / "runs"
MAX_IDLE_MACHINE_CPU_PERCENT = 25.0
MAX_LIVE_BACKEND_CPU_PERCENT = 150.0


def preflight(allow_battery: bool) -> Dict[str, Any]:
    """Refuse to start when the machine or the live backend is busy; record the idle baseline otherwise."""
    import psutil

    from benchmarks.common.machine import describe_machine

    machine = describe_machine()
    if machine["power"]["source"] != "ac" and not allow_battery:
        raise SystemExit("Not on AC power; refusing to run (use --allow-battery for a non-reportable run).")
    psutil.cpu_percent(None)
    backend_cpu = 0.0
    for process in psutil.process_iter(["cmdline"]):
        try:
            command = " ".join(process.info["cmdline"] or [])
            if "uvicorn api.main" in command or "BasilClient" in command:
                process.cpu_percent(None)
        except psutil.Error:
            continue
    time.sleep(10)
    idle_machine = psutil.cpu_percent(None)
    for process in psutil.process_iter(["cmdline"]):
        try:
            command = " ".join(process.info["cmdline"] or [])
            if "uvicorn api.main" in command or "BasilClient" in command:
                backend_cpu += process.cpu_percent(None)
        except psutil.Error:
            continue
    if backend_cpu > MAX_LIVE_BACKEND_CPU_PERCENT:
        raise SystemExit(f"The live Basil backend or client is busy ({backend_cpu:.0f}% CPU); refusing to start.")
    return {"idle_machine_cpu_percent": idle_machine, "live_basil_cpu_percent": backend_cpu, "contaminated": idle_machine > MAX_IDLE_MACHINE_CPU_PERCENT, "machine": machine}


def run_worker(config_id: str, fixture: str, load: str, out_path: Path, extra: List[str]) -> Optional[Dict[str, Any]]:
    from benchmarks.live_asr.configs import CONFIGS

    config = CONFIGS[config_id]
    environment = {key: value for key, value in os.environ.items() if key not in ("KMP_BLOCKTIME", "OMP_WAIT_POLICY", "OPENBLAS_NUM_THREADS", "VECLIB_MAXIMUM_THREADS")}
    environment.update(config.environment)
    environment["PYTHONPATH"] = f"{REPO_ROOT / 'scripts'}:{REPO_ROOT / 'backend' / 'src'}"
    command = [sys.executable, "-m", "benchmarks.live_asr.worker", "--config", config_id, "--fixture", fixture, "--load", load, "--out", str(out_path), *extra]
    completed = subprocess.run(command, env=environment, cwd=REPO_ROOT, capture_output=True, text=True)
    if completed.returncode != 0 or not out_path.exists():
        print(f"[FAILED] {config_id} {fixture} {load}: exit {completed.returncode}\n{completed.stderr[-1500:]}", flush=True)
        return None
    print(completed.stdout.strip().splitlines()[-1], flush=True)
    return json.loads(out_path.read_text())


def calibration_check(result: Dict[str, Any]) -> Dict[str, Any]:
    """The harness is valid only if the baseline reproduces the live symptoms (plan file 02)."""
    metrics = result["metrics"]
    rates = [stats["passes_per_second"] for stats in metrics["passes"].values() if stats["passes"] > 0]
    checks = {
        "mean_cores_at_least_8": metrics["mean_cores"] >= 8.0,
        "pass_rate_between_2_5_and_3_2": bool(rates) and all(2.5 <= rate <= 3.2 for rate in rates),
        "threads_over_60": metrics["sampler"].get("peak_threads", 0) > 60,
    }
    return {"passed": all(checks.values()), "checks": checks}


def aggregate(runs: List[Dict[str, Any]]) -> Dict[str, Any]:
    from benchmarks.common.timing import summarize

    def values(getter) -> List[float]:
        collected = []
        for run in runs:
            try:
                value = getter(run["metrics"])
            except (KeyError, TypeError):
                continue
            if value is not None:
                collected.append(value)
        return collected

    return {
        "mean_cores": summarize(values(lambda m: m["mean_cores"])),
        "cpu_seconds_per_audio_second": summarize(values(lambda m: m["cpu_seconds_per_audio_second"])),
        "peak_threads": summarize(values(lambda m: m["sampler"]["peak_threads"])),
        "mean_active_threads": summarize(values(lambda m: m["sampler"]["mean_active_threads"])),
        "machine_cpu_percent": summarize(values(lambda m: m["sampler"]["mean_machine_cpu_percent"])),
        "peak_rss_mb": summarize(values(lambda m: m["sampler"]["peak_rss_mb"])),
        "loop_lateness_p99_ms": summarize(values(lambda m: m["loop_lateness"]["p99_ms"])),
        "loop_lateness_max_ms": summarize(values(lambda m: m["loop_lateness"]["max_ms"])),
        "commit_delay_median_s": summarize(values(lambda m: m["commit_delay_median_s"])),
        "commit_delay_p95_s": summarize(values(lambda m: m["commit_delay_p95_s"])),
        "wer": summarize(values(lambda m: m["wer"])),
    }


def print_table(rows: List[Dict[str, Any]]) -> None:
    header = f"{'config':<6} {'fixture':<6} {'load':<4} {'runs':>4} {'cores':>6} {'cpu/audio':>9} {'thr':>4} {'act':>5} {'mach%':>6} {'late_p99':>8} {'late_max':>8} {'delay50':>7} {'delay95':>7} {'wer':>6} {'rssMB':>6}"
    print("\n" + header)
    for row in rows:
        stats = row["metrics"]

        def med(name: str, scale: float = 1.0, digits: int = 2) -> str:
            value = stats[name]["median"]
            return "-" if value is None else f"{value * scale:.{digits}f}"

        print(
            f"{row['config']:<6} {row['fixture']:<6} {row['load']:<4} {stats['mean_cores']['n']:>4} {med('mean_cores'):>6} {med('cpu_seconds_per_audio_second'):>9} {med('peak_threads', 1, 0):>4} "
            f"{med('mean_active_threads', 1, 1):>5} {med('machine_cpu_percent', 1, 0):>6} {med('loop_lateness_p99_ms', 1, 0):>8} {med('loop_lateness_max_ms', 1, 0):>8} "
            f"{med('commit_delay_median_s'):>7} {med('commit_delay_p95_s'):>7} {med('wer', 1, 3):>6} {med('peak_rss_mb', 1, 0):>6}"
        )


def main() -> int:
    sys.path.insert(0, str(REPO_ROOT / "scripts"))
    from benchmarks.live_asr.configs import CONFIGS, SCREENING_ORDER
    from benchmarks.live_asr.fixtures import FIXTURES
    from benchmarks.common import results as results_module

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--stage", choices=("screen", "confirm"), default="screen")
    parser.add_argument("--configs", nargs="+", default=None)
    parser.add_argument("--fixtures", nargs="+", default=["F1"])
    parser.add_argument("--loads", nargs="+", default=["L0"])
    parser.add_argument("--runs", type=int, default=None, help="Runs per cell; defaults to 1 for screen and 3 for confirm.")
    parser.add_argument("--cooldown", type=float, default=60.0)
    parser.add_argument("--smoke", action="store_true", help="Truncate slices to 40 s; never reportable.")
    parser.add_argument("--allow-battery", action="store_true")
    parser.add_argument("--skip-preflight", action="store_true")
    parser.add_argument("--label", default="live-asr")
    arguments = parser.parse_args()

    config_ids = arguments.configs or SCREENING_ORDER
    unknown = [item for item in config_ids if item not in CONFIGS] + [item for item in arguments.fixtures if item not in FIXTURES]
    if unknown:
        raise SystemExit(f"Unknown configuration or fixture ids: {unknown}")
    runs_per_cell = arguments.runs or (3 if arguments.stage == "confirm" else 1)
    extra = ["--max-seconds", "40", "--warmup-seconds", "15"] if arguments.smoke else []

    context = {"machine": None, "idle_machine_cpu_percent": None, "contaminated": None} if arguments.skip_preflight else preflight(arguments.allow_battery)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    out_directory = RUNS_ROOT / stamp
    out_directory.mkdir(parents=True, exist_ok=True)
    print(f"[plan] configs={config_ids} fixtures={arguments.fixtures} loads={arguments.loads} runs={runs_per_cell} smoke={arguments.smoke} out={out_directory}", flush=True)
    if context.get("contaminated"):
        print(f"[warning] idle machine CPU is {context['idle_machine_cpu_percent']:.0f}%: results will be marked contaminated", flush=True)

    cells: List[Dict[str, Any]] = []
    for fixture in arguments.fixtures:
        for load in arguments.loads:
            for config_id in config_ids:
                config = CONFIGS[config_id]
                if config.blocked_reason:
                    print(f"[blocked] {config_id}: {config.blocked_reason}", flush=True)
                    continue
                if config.needs_product_knobs:
                    try:
                        import api.core.runtime.native_thread_policy  # noqa: F401
                    except ImportError:
                        print(f"[skip] {config_id}: needs the product knobs (stage P1)", flush=True)
                        continue
                runs: List[Dict[str, Any]] = []
                for index in range(runs_per_cell):
                    out_path = out_directory / f"{config_id}_{fixture}_{load}_{index + 1}.json"
                    result = run_worker(config_id, fixture, load, out_path, extra)
                    if result is not None:
                        runs.append(result)
                    time.sleep(arguments.cooldown if not arguments.smoke else 5)
                if runs:
                    cells.append({"config": config_id, "fixture": fixture, "load": load, "metrics": aggregate(runs), "runs": runs})

    print_table(cells)
    baseline = next((cell for cell in cells if cell["config"] == "C0" and cell["fixture"] == "F1" and cell["load"] == "L0"), None)
    calibration = calibration_check(baseline["runs"][0]) if baseline else None
    if calibration:
        print(f"\n[calibration] {'PASSED' if calibration['passed'] else 'FAILED'}: {calibration['checks']}", flush=True)

    if cells:
        mode = "smoke" if arguments.smoke else "full"
        reportable_blockers = []
        if context.get("contaminated"):
            reportable_blockers.append("Background machine CPU was above the idle limit before the run, so the result is marked smoke-equivalent and not reportable.")
        if calibration is not None and not calibration["passed"]:
            reportable_blockers.append("The calibration gate failed.")
        if runs_per_cell < 3 and mode == "full":
            reportable_blockers.append("Fewer than three runs per cell, so this is a screening result.")
        notes = reportable_blockers or ["All reportability preconditions met."]
        if reportable_blockers and mode == "full":
            mode = "smoke"
        document = results_module.build_result(
            "live_asr_replay",
            mode=mode,
            subject={"label": arguments.label, "stage": arguments.stage, "configs": config_ids, "fixtures": arguments.fixtures},
            parameters={"runs_per_cell": runs_per_cell, "cooldown_seconds": arguments.cooldown, "loads": arguments.loads, "preflight": {key: value for key, value in context.items() if key != "machine"}},
            metrics={f"{cell['config']}.{cell['fixture']}.{cell['load']}.{name}": {"unit": "mixed", **summary} for cell in cells for name, summary in cell["metrics"].items()},
            runs=[{"config": cell["config"], "fixture": cell["fixture"], "load": cell["load"], "runs": [{key: value for key, value in run.items() if key != "metrics"} | {"metrics": strip_text(run["metrics"])} for run in cell["runs"]]} for cell in cells],
            notes=notes + ([f"Calibration: {calibration}"] if calibration else []),
        )
        path = results_module.write_result(document)
        print(f"[result] {path}", flush=True)
    return 0


def strip_text(metrics: Dict[str, Any]) -> Dict[str, Any]:
    """Drop the full hypothesis text from the stored result; the raw worker JSON keeps it."""
    copy = json.loads(json.dumps(metrics))
    for stats in copy.get("accuracy", {}).values():
        stats.pop("hypothesis", None)
    return copy


if __name__ == "__main__":
    raise SystemExit(main())
