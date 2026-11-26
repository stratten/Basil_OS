# Live ASR replay harness

Replays recorded meeting audio through the real `TranscriptionEngine` and two real `AudioProcessor` streams (microphone and system audio) at real-time pace, one subprocess per run, and records CPU, threads, event-loop lateness, commit delay, and WER against the post-processed transcript. It exists to measure the live-transcription CPU load before any product change is made (see the Live ASR CPU Load plan).

Run from the repository root, with the owner not in a meeting and on AC power:

```bash
PYTHONPATH=scripts:backend/src .venv/bin/python -m benchmarks.live_asr.orchestrator --stage screen
PYTHONPATH=scripts:backend/src .venv/bin/python -m benchmarks.live_asr.orchestrator --stage confirm --configs C0 C1 --fixtures F1 --runs 3
PYTHONPATH=scripts:backend/src .venv/bin/python -m benchmarks.live_asr.orchestrator --stage screen --smoke
```

A single run, for debugging: `python -m benchmarks.live_asr.worker --config C0 --fixture F1 --out /tmp/c0.json --max-seconds 40`.

- `configs.py` holds the named configurations (C0 to C7, M1 to M4, S1). A configuration with `blocked_reason` is reported and skipped.
- `fixtures.py` names the meeting slices and refuses anything but 16 kHz mono 16-bit PCM.
- `mlx_setup.py` installs `mlx-whisper` into `~/.basil-bench/mlx-whisper-site` and downloads the MLX weights into `~/.basil-bench/live-asr/mlx-whisper`. It never touches the product environment.
- Model and cache roots are redirected under `~/.basil-bench/live-asr/` through symlinks, so a run never writes into the owner's Basil data.
- The calibration gate (C0 must show at least 8 cores, 2.5 to 3.2 passes per second, and more than 60 threads) must pass before any other number is trusted.
- Results are written through `benchmarks.common.results`; smoke runs and runs with a reportability blocker are marked as smoke.
