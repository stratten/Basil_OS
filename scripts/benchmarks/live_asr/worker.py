"""One live-ASR replay run: one configuration, one fixture, one load profile, in its own process.

Run by the orchestrator (`python -m benchmarks.live_asr.worker ...`) so the configuration's environment variables are in place before numpy, torch, and ctranslate2 load. The worker builds the same `TranscriptionEngine` the live route builds, creates one `AudioProcessor` per stream exactly as `LiveStreamSession` does, feeds recorded meeting audio at real-time pace, and writes one JSON file of measurements. Product code is never edited: every override is applied to this process only.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

REPO_ROOT = Path(__file__).resolve().parents[3]
BENCH_ROOT = Path.home() / ".basil-bench" / "live-asr"
MLX_SITE = Path.home() / ".basil-bench" / "mlx-whisper-site"
MLX_WEIGHTS = BENCH_ROOT / "mlx-whisper"
SAMPLE_RATE = 16000
STREAMS = ("Microphone", "System Audio")
FINALIZE_TIMEOUT_SECONDS = 45.0


def link_children(source: Path, target: Path) -> None:
    """Symlink every child of `source` into `target` (created if missing), so the real caches are read but never written."""
    target.mkdir(parents=True, exist_ok=True)
    if not source.is_dir():
        return
    for child in source.iterdir():
        link = target / child.name
        if not link.exists() and not link.is_symlink():
            link.symlink_to(child)


def prepare_process(config) -> None:
    """Environment, import paths, and isolated model roots. Must run before any heavy import."""
    os.environ.update(config.environment)
    for path in (REPO_ROOT / "backend" / "src", REPO_ROOT / "scripts"):
        if str(path) not in sys.path:
            sys.path.insert(0, str(path))
    if config.encoder == "mlx-whisper":
        sys.path.insert(0, str(MLX_SITE))
    models_root = BENCH_ROOT / "models"
    models_root.mkdir(parents=True, exist_ok=True)
    link_children(Path.home() / ".basil" / "models" / "faster-whisper-cache", models_root / "faster-whisper-cache")
    xdg_cache = BENCH_ROOT / "xdg-cache"
    link_children(Path.home() / ".cache" / "whisper", xdg_cache / "whisper")
    os.environ["BASIL_MODELS_DIR"] = str(models_root)
    os.environ["XDG_CACHE_HOME"] = str(xdg_cache)
    # The backend imports the `api` package before numpy and torch (uvicorn loads `api.main`), and `api/__init__.py` sets the native thread variables. Import it first here for the same order; a configuration that disables the policy or pins a variable is unaffected.
    import api  # noqa: F401


def apply_engine_overrides(config) -> None:
    """Patch thread counts, compute type, and the decoder device for this process only (the technique the local spike uses)."""
    import api.services.whisper_live_core  # noqa: F401  (registers the whisperlivekit import alias)
    import torch

    if config.encoder == "mlx-whisper":
        import whisperlivekit.simul_whisper.backend as simul_backend

        local_weights = MLX_WEIGHTS / config.model
        if not (local_weights / "config.json").exists():
            raise FileNotFoundError(f"MLX weights for {config.model} are missing at {local_weights}; run mlx_setup.py")
        simul_backend.mlx_model_mapping[config.model] = str(local_weights)
        decoder_device = "mps" if (config.decoder_device != "cpu" and torch.backends.mps.is_available()) else "cpu"
        if decoder_device == "cpu":
            torch.backends.mps.is_available = lambda: False
        # The product's MLX branch hands the encoder output to `torch.as_tensor(mlx_array)`. With the installed mlx and torch that goes through DLPack and fails ("Unsupported device_type: 8", the Metal device), and it never moves the feature to the decoder's device either. This benchmark-only wrapper converts through NumPy and places the tensor on the decoder device, so the encoder cost is measured honestly (the NumPy conversion waits for the GPU result). The product fix belongs to stage P4.
        import numpy as np

        original_as_tensor = torch.as_tensor

        def as_tensor_with_mlx(data, *positional, **named):
            if type(data).__module__.split(".")[0] == "mlx":
                return original_as_tensor(np.array(data)).to(decoder_device)
            return original_as_tensor(data, *positional, **named)

        torch.as_tensor = as_tensor_with_mlx
    elif config.cpu_threads or config.compute_type:
        import whisperlivekit.simul_whisper.backend as simul_backend

        original_model = simul_backend.WhisperModel

        def limited_model(*positional, **named):
            if config.cpu_threads:
                named["cpu_threads"] = config.cpu_threads
            if config.compute_type:
                named["compute_type"] = config.compute_type
            return original_model(*positional, **named)

        simul_backend.WhisperModel = limited_model
    if config.torch_threads:
        torch.set_num_threads(config.torch_threads)


def build_engine(config):
    """The engine exactly as the live route builds it (Base, English, SimulStreaming, ONNX VAD), with the benchmark's overrides."""
    import api.services.whisper_live_core  # noqa: F401
    from api.services.live_transcription.config_mapper import map_basil_config_to_upstream
    from api.services.whisper_live_core.core import TranscriptionEngine

    upstream = map_basil_config_to_upstream(
        {"model": config.model.capitalize(), "language": "en", "diarization": False, "vad": True, "transcription": True, "pcm_input": True}
    )
    if config.encoder == "mlx-whisper":
        upstream["backend"] = "mlx-whisper"
    return TranscriptionEngine(**upstream)


class PassRecorder:
    """Times every `process_iter` call through a class-level wrapper, keyed by processor so the two streams stay separate."""

    def __init__(self) -> None:
        self.records: List[Tuple[int, float, float, int]] = []
        self.enabled = False

    def install(self) -> None:
        import whisperlivekit.simul_whisper.backend as simul_backend

        original = simul_backend.SimulStreamingOnlineProcessor.process_iter
        recorder = self
        # Diagnostic only: a fast encoder makes the self-clocked pass loop run several times faster, so this sleeps after each pass (outside the timed span) to hold the cadence near the CPU path's and show whether cadence alone changes accuracy.
        pass_delay_seconds = float(os.environ.get("BENCH_PASS_DELAY_SECONDS", "0") or 0)

        def timed(online_self, is_last=False):
            started = time.monotonic()
            tokens, upto = original(online_self, is_last)
            if recorder.enabled:
                recorder.records.append((id(online_self), started, time.monotonic() - started, len(tokens or [])))
            if pass_delay_seconds:
                time.sleep(pass_delay_seconds)
            return tokens, upto

        simul_backend.SimulStreamingOnlineProcessor.process_iter = timed


def normalize_words(text: str) -> List[str]:
    from benchmarks.live_asr.fixtures import normalize_words as shared

    return shared(text)


class StreamResult:
    """Collects the results a processor yields and works out per-word commit delays against the real-time schedule.

    The processor re-sends a window of recent lines on every push, not the whole transcript, so lines are tracked by their start time and their word counts are compared push to push.
    """

    def __init__(self, source: str, start_wall: float, warmup_seconds: float) -> None:
        self.source = source
        self.start_wall = start_wall
        self.warmup_seconds = warmup_seconds
        self.commit_delays: List[float] = []
        self.line_text: Dict[Tuple[float, Any], Tuple[float, str]] = {}
        self._line_words: Dict[Tuple[float, Any], int] = {}
        self.pushes = 0

    def on_push(self, front_data: Any) -> None:
        arrival = time.monotonic()
        self.pushes += 1
        for line in front_data.lines or []:
            text = getattr(line, "text", "")
            if not text:
                continue
            start = float(getattr(line, "start", 0.0) or 0.0)
            end = float(getattr(line, "end", 0.0) or 0.0)
            key = (round(start, 2), getattr(line, "speaker", None))
            self.line_text[key] = (end, text)
            word_count = len(normalize_words(text))
            previous = self._line_words.get(key, 0)
            if word_count > previous and end >= self.warmup_seconds:
                self.commit_delays.extend([arrival - (self.start_wall + end)] * (word_count - previous))
            self._line_words[key] = max(word_count, previous)

    def hypothesis(self) -> str:
        words: List[str] = []
        for key in sorted(self.line_text, key=lambda item: item[0]):
            end, text = self.line_text[key]
            if end > self.warmup_seconds:
                words.extend(normalize_words(text))
        return " ".join(words)


async def consume(generator, stream: StreamResult) -> None:
    async for front_data in generator:
        stream.on_push(front_data)


async def feed_stream(processor, samples, chunk_samples: int, start_wall: float, feed_lateness: List[float]) -> None:
    import numpy as np

    pcm = (np.clip(samples, -1.0, 1.0) * 32767.0).astype(np.int16)
    chunk_seconds = chunk_samples / SAMPLE_RATE
    for index, offset in enumerate(range(0, pcm.size, chunk_samples)):
        deadline = start_wall + index * chunk_seconds
        delay = deadline - time.monotonic()
        if delay > 0:
            await asyncio.sleep(delay)
        else:
            feed_lateness.append(-delay)
        await processor.process_audio(pcm[offset : offset + chunk_samples].tobytes())


async def start_processor(engine, source: str):
    from api.services.whisper_live_core import AudioProcessor

    asr = engine.asr
    await asyncio.to_thread(asr.ensure_model_ready)
    processor = AudioProcessor(transcription_engine=engine, input_format="pcm", meeting_recorder=None, audio_source=source)
    asyncio.create_task(asyncio.to_thread(asr.new_model_to_stack))
    generator = await processor.create_tasks()
    return processor, generator


def summarize_passes(recorder: PassRecorder, online_ids: Dict[str, int], measured_seconds: float) -> Dict[str, Any]:
    from benchmarks.live_asr.sampler import percentile

    summary: Dict[str, Any] = {}
    for source, online_id in online_ids.items():
        records = [record for record in recorder.records if record[0] == online_id]
        durations = [record[2] for record in records]
        summary[source] = {
            "passes": len(records),
            "passes_per_second": len(records) / measured_seconds if measured_seconds else 0.0,
            "pass_p50_ms": (percentile(durations, 0.5) or 0.0) * 1000,
            "pass_p95_ms": (percentile(durations, 0.95) or 0.0) * 1000,
            "tokens": sum(record[3] for record in records),
        }
    return summary


async def run(config, arguments) -> Dict[str, Any]:
    import psutil
    import numpy as np  # noqa: F401

    from benchmarks.common.activity import BasilCpuMonitor
    from benchmarks.common.timing import summarize  # noqa: F401
    from benchmarks.common.wer import word_errors
    from benchmarks.live_asr.fixtures import FIXTURES, load_fixture_audio, load_fixture_references, load_slice, resolve_meeting_id
    from benchmarks.live_asr.load import LoadGenerator
    from benchmarks.live_asr.sampler import LoopLatenessProbe, ProcessSampler, percentile

    fixture = FIXTURES[arguments.fixture]
    measured = load_fixture_audio(fixture)
    if arguments.max_seconds:
        limit = int(arguments.max_seconds * SAMPLE_RATE)
        measured = {source: samples[:limit] for source, samples in measured.items()}
    measured_seconds = next(iter(measured.values())).size / SAMPLE_RATE
    warmup_seconds = min(arguments.warmup_seconds, fixture.start_seconds)
    warmup_audio = {}
    if warmup_seconds > 0:
        warmup_audio = {
            "Microphone": load_slice(fixture.mic_meeting, fixture.start_seconds - warmup_seconds, warmup_seconds),
            "System Audio": load_slice(fixture.system_meeting, fixture.start_seconds - warmup_seconds, warmup_seconds),
        }
    references = load_fixture_references(fixture, measured_seconds)

    engine_started = time.monotonic()
    apply_engine_overrides(config)
    engine = await asyncio.to_thread(build_engine, config)
    engine_build_seconds = time.monotonic() - engine_started
    if arguments.audio_max_len or config.audio_max_len:
        engine.asr.cfg.audio_max_len = arguments.audio_max_len or config.audio_max_len
    engine.args.min_pass_interval = config.pacing_floor_seconds
    encoder_backend = getattr(engine.asr, "encoder_backend", "unknown")
    if encoder_backend != config.encoder:
        raise RuntimeError(f"Configuration {config.config_id} expects the {config.encoder} encoder but the engine selected {encoder_backend}")

    import torch

    knobs_present = _knobs_installed()
    recorder = PassRecorder()
    recorder.install()

    processors: Dict[str, Any] = {}
    generators: Dict[str, Any] = {}
    for source in STREAMS:
        processors[source], generators[source] = await start_processor(engine, source)

    chunk_samples = int(SAMPLE_RATE * arguments.chunk_ms / 1000)
    start_wall = time.monotonic() + 1.0
    results = {source: StreamResult(source, start_wall, warmup_seconds) for source in STREAMS}
    consumers = [asyncio.create_task(consume(generators[source], results[source])) for source in STREAMS]
    feed_lateness: List[float] = []

    streams_audio = {
        source: (np.concatenate([warmup_audio[source], measured[source]]) if warmup_audio else measured[source]) for source in STREAMS
    }
    feeders = [asyncio.create_task(feed_stream(processors[source], streams_audio[source], chunk_samples, start_wall, feed_lateness)) for source in STREAMS]

    sampler = ProcessSampler()
    probe = LoopLatenessProbe()
    basil_monitor = BasilCpuMonitor().start()
    load = LoadGenerator(arguments.load)
    await asyncio.sleep(max(0.0, start_wall + warmup_seconds - time.monotonic()))
    measure_wall_start = time.perf_counter()
    cpu_times = psutil.Process().cpu_times()
    cpu_start = cpu_times.user + cpu_times.system
    recorder.enabled = True
    feed_lateness.clear()
    sampler.start()
    probe.start()
    load.start()

    await asyncio.gather(*feeders)
    measure_wall_end = time.perf_counter()
    cpu_times = psutil.Process().cpu_times()
    cpu_seconds = cpu_times.user + cpu_times.system - cpu_start
    recorder.enabled = False
    sampler.stop()
    await probe.stop()
    load.stop()
    basil_window = basil_monitor.window(measure_wall_start, measure_wall_end)
    basil_monitor.stop()

    online_ids = {source: id(processors[source].transcription) for source in STREAMS}
    pass_summary = summarize_passes(recorder, online_ids, measure_wall_end - measure_wall_start)

    for source in STREAMS:
        await processors[source].process_audio(b"")
    try:
        await asyncio.wait_for(asyncio.gather(*consumers), timeout=FINALIZE_TIMEOUT_SECONDS)
        finalized = True
    except asyncio.TimeoutError:
        finalized = False
    for source in STREAMS:
        await processors[source].cleanup()

    wall_seconds = measure_wall_end - measure_wall_start
    errors = reference_words = 0
    accuracy: Dict[str, Any] = {}
    for source in STREAMS:
        hypothesis = results[source].hypothesis()
        stream_errors, stream_words = word_errors(references[source], hypothesis)
        errors += stream_errors
        reference_words += stream_words
        accuracy[source] = {
            "wer": stream_errors / stream_words if stream_words else None,
            "reference_words": stream_words,
            "hypothesis_words": len(hypothesis.split()),
            "hypothesis": hypothesis,
        }
    all_delays = [delay for result in results.values() for delay in result.commit_delays]
    metrics = {
        "cpu_seconds": cpu_seconds,
        "wall_seconds": wall_seconds,
        "mean_cores": cpu_seconds / wall_seconds if wall_seconds else None,
        "cpu_seconds_per_audio_second": cpu_seconds / (measured_seconds * len(STREAMS)) if measured_seconds else None,
        "sampler": sampler.summary(),
        "loop_lateness": probe.summary(),
        "passes": pass_summary,
        "commit_delay_median_s": percentile(all_delays, 0.5),
        "commit_delay_p95_s": percentile(all_delays, 0.95),
        "committed_words_measured": len(all_delays),
        "wer": errors / reference_words if reference_words else None,
        "accuracy": accuracy,
        "feed_lateness_p95_s": percentile(feed_lateness, 0.95) or 0.0,
        "feed_lateness_max_s": max(feed_lateness) if feed_lateness else 0.0,
        "finalized": finalized,
        "shell_bursts": load.shell_bursts,
        "basil_background_cpu": basil_window,
    }
    return {
        "config_id": config.config_id,
        "fixture": fixture.fixture_id,
        "load_profile": arguments.load,
        "measured_audio_seconds": measured_seconds,
        "warmup_seconds": warmup_seconds,
        "engine_build_seconds": engine_build_seconds,
        "encoder_backend": encoder_backend,
        "decoder_device": "cpu" if (config.encoder == "mlx-whisper" and config.decoder_device == "cpu") else ("mps" if config.encoder == "mlx-whisper" and torch.backends.mps.is_available() else "cpu"),
        "product_knobs_present": knobs_present,
        "environment_seen": {name: os.environ.get(name) for name in ("KMP_BLOCKTIME", "OMP_WAIT_POLICY", "OPENBLAS_NUM_THREADS", "BASIL_DISABLE_NATIVE_THREAD_POLICY", "BASIL_LIVE_ASR_THREADS")},
        "torch_num_threads": torch.get_num_threads(),
        "chunk_ms": arguments.chunk_ms,
        "metrics": metrics,
    }


def _knobs_installed() -> bool:
    try:
        import api.core.runtime.native_thread_policy  # noqa: F401
    except ImportError:
        return False
    return True


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--config", required=True)
    parser.add_argument("--fixture", default="F1")
    parser.add_argument("--load", default="L0")
    parser.add_argument("--out", required=True)
    parser.add_argument("--warmup-seconds", type=float, default=30.0)
    parser.add_argument("--chunk-ms", type=int, default=100)
    parser.add_argument("--audio-max-len", type=float, default=0.0)
    parser.add_argument("--max-seconds", type=float, default=0.0, help="Truncate the measured slice (smoke runs only; never reportable).")
    arguments = parser.parse_args()

    sys.path.insert(0, str(REPO_ROOT / "scripts"))
    from benchmarks.live_asr.configs import CONFIGS

    config = CONFIGS[arguments.config]
    prepare_process(config)
    import logging

    logging.disable(logging.INFO)
    result = asyncio.run(run(config, arguments))
    Path(arguments.out).write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(f"{config.config_id} {arguments.fixture} {arguments.load}: mean_cores={result['metrics']['mean_cores']:.2f} wer={result['metrics']['wer']}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
