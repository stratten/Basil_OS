"""Guards for the live-ASR replay harness in scripts/benchmarks/live_asr (pure logic only; no model is loaded)."""

from __future__ import annotations

import asyncio
import sys
import time
import wave
from pathlib import Path

import numpy as np
import pytest

SCRIPTS_ROOT = Path(__file__).resolve().parents[4] / "scripts"
if str(SCRIPTS_ROOT) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_ROOT))

from benchmarks.live_asr import configs as bench_configs  # noqa: E402
from benchmarks.live_asr import fixtures  # noqa: E402
from benchmarks.live_asr import orchestrator  # noqa: E402
from benchmarks.live_asr.sampler import LoopLatenessProbe, percentile  # noqa: E402


def write_wav(path: Path, seconds: float, sample_rate: int = 16000, channels: int = 1) -> None:
    samples = (np.sin(np.linspace(0, 2000, int(seconds * sample_rate) * channels)) * 8000).astype(np.int16)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(channels)
        handle.setsampwidth(2)
        handle.setframerate(sample_rate)
        handle.writeframes(samples.tobytes())


def test_read_wav_samples_slices_by_time(tmp_path: Path) -> None:
    audio_path = tmp_path / "audio.wav"
    write_wav(audio_path, 10.0)
    samples = fixtures.read_wav_samples(audio_path, 2.0, 3.0)
    assert samples.dtype == np.float32
    assert len(samples) == 3 * fixtures.SAMPLE_RATE
    assert np.max(np.abs(samples)) <= 1.0


def test_read_wav_samples_clamps_at_end_of_file(tmp_path: Path) -> None:
    audio_path = tmp_path / "audio.wav"
    write_wav(audio_path, 4.0)
    assert len(fixtures.read_wav_samples(audio_path, 3.0, 10.0)) == fixtures.SAMPLE_RATE


@pytest.mark.parametrize("sample_rate,channels", [(44100, 1), (16000, 2)])
def test_read_wav_samples_refuses_other_formats(tmp_path: Path, sample_rate: int, channels: int) -> None:
    audio_path = tmp_path / "audio.wav"
    write_wav(audio_path, 1.0, sample_rate=sample_rate, channels=channels)
    with pytest.raises(ValueError, match="expected 16000 Hz mono 16-bit PCM"):
        fixtures.read_wav_samples(audio_path, 0.0, 1.0)


def test_timeline_to_audio_skips_gaps() -> None:
    ranges = [(10.0, 20.0), (30.0, 40.0)]
    assert fixtures.timeline_to_audio(ranges, 12.0) == 2.0
    assert fixtures.timeline_to_audio(ranges, 35.0) == 15.0
    assert fixtures.timeline_to_audio(ranges, 25.0) is None
    assert fixtures.timeline_to_audio([], 7.5) == 7.5


def test_normalize_words_joins_split_contractions_and_curly_apostrophes() -> None:
    assert fixtures.normalize_words("Don 't stop, it\u2019s fine") == ["don't", "stop", "it's", "fine"]


def test_resolve_meeting_id_fails_loudly(tmp_path: Path) -> None:
    (tmp_path / "AAAA1111-0000").mkdir()
    (tmp_path / "AAAA2222-0000").mkdir()
    assert fixtures.resolve_meeting_id("AAAA1", tmp_path) == "AAAA1111-0000"
    with pytest.raises(LookupError):
        fixtures.resolve_meeting_id("AAAA", tmp_path)
    with pytest.raises(LookupError):
        fixtures.resolve_meeting_id("ZZZZ", tmp_path)


def test_every_fixture_names_two_distinct_streams() -> None:
    assert fixtures.FIXTURES
    for fixture in fixtures.FIXTURES.values():
        assert fixture.mic_meeting != fixture.system_meeting
        assert fixture.duration_seconds > 0


def test_configurations_are_isolated_and_complete() -> None:
    configs = bench_configs.CONFIGS
    for config_id in bench_configs.SCREENING_ORDER:
        assert config_id in configs
    assert configs["C0"].environment == {"BASIL_DISABLE_NATIVE_THREAD_POLICY": "1"}
    assert configs["C1"].environment["KMP_BLOCKTIME"] == "0"
    assert configs["C1"].environment is not bench_configs.IDLE_POLICY_ENVIRONMENT
    assert configs["C2"].environment["OPENBLAS_NUM_THREADS"] == "2"
    assert "OPENBLAS_NUM_THREADS" not in configs["C1"].environment
    assert configs["C6a"].needs_product_knobs and configs["C7"].needs_product_knobs
    assert configs["M1"].blocked_reason and not configs["M2"].blocked_reason


def test_percentile_handles_empty_and_single_values() -> None:
    assert percentile([], 0.5) is None
    assert percentile([4.0], 0.99) == 4.0
    assert percentile([1.0, 2.0, 3.0, 4.0, 5.0], 0.5) == 3.0


def test_loop_lateness_probe_sees_a_blocked_event_loop() -> None:
    async def scenario() -> dict:
        probe = LoopLatenessProbe(interval_seconds=0.02)
        probe.start()
        await asyncio.sleep(0.1)
        time.sleep(0.3)
        await asyncio.sleep(0.1)
        await probe.stop()
        return probe.summary()

    summary = asyncio.run(scenario())
    assert summary["max_ms"] >= 200.0
    assert summary["ticks"] > 0


def _run(cores: float, rate: float, threads: int) -> dict:
    return {"metrics": {"mean_cores": cores, "passes": {"Microphone": {"passes": 100, "passes_per_second": rate}}, "sampler": {"peak_threads": threads}}}


def test_calibration_gate_requires_all_three_symptoms() -> None:
    assert orchestrator.calibration_check(_run(12.0, 2.9, 66))["passed"]
    assert not orchestrator.calibration_check(_run(3.0, 2.9, 66))["passed"]
    assert not orchestrator.calibration_check(_run(12.0, 5.0, 66))["passed"]
    assert not orchestrator.calibration_check(_run(12.0, 2.9, 20))["passed"]


def test_aggregate_ignores_runs_missing_a_metric() -> None:
    complete = {
        "metrics": {
            "mean_cores": 2.0,
            "cpu_seconds_per_audio_second": 2.0,
            "sampler": {"peak_threads": 10, "mean_active_threads": 3, "mean_machine_cpu_percent": 20, "peak_rss_mb": 900},
            "loop_lateness": {"p99_ms": 5, "max_ms": 9},
            "commit_delay_median_s": 4.0,
            "commit_delay_p95_s": 6.0,
            "wer": 0.2,
        }
    }
    partial = {"metrics": {"mean_cores": 4.0, "commit_delay_median_s": None}}
    summary = orchestrator.aggregate([complete, partial])
    assert summary["mean_cores"]["median"] == pytest.approx(3.0)
    assert summary["wer"]["median"] == pytest.approx(0.2)
