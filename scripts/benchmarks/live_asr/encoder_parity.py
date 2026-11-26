"""Compare MLX encoder features with the PyTorch reference encoder on real meeting audio (seconds to run; no streaming).

Usage: PYTHONPATH=scripts:backend/src .venv/bin/python -m benchmarks.live_asr.encoder_parity [--tf32 0|1] [--seconds 20] [--start 300]

`--tf32 0` sets MLX_ENABLE_TF32=0 before MLX loads, which the MLX 0.32.4 precision documentation says keeps float32 matmul, convolution, and attention at full precision. The default leaves MLX as the product would run it.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from benchmarks.live_asr.configs import CONFIGS
from benchmarks.live_asr import worker
from benchmarks.live_asr.fixtures import FIXTURES, load_slice


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tf32", choices=("0", "1"), default=None)
    parser.add_argument("--seconds", type=float, default=20.0)
    parser.add_argument("--start", type=float, default=300.0)
    parser.add_argument("--model", default="base")
    arguments = parser.parse_args()
    if arguments.tf32 is not None:
        os.environ["MLX_ENABLE_TF32"] = arguments.tf32
    config = CONFIGS["M2"]
    worker.prepare_process(config)

    import numpy as np
    import torch

    import api.services.whisper_live_core  # noqa: F401  (registers the whisperlivekit alias)
    from whisperlivekit.simul_whisper.mlx_encoder import load_mlx_encoder
    from whisperlivekit.whisper import load_model
    from whisperlivekit.whisper.audio import N_FRAMES, N_SAMPLES, log_mel_spectrogram, pad_or_trim
    from mlx_whisper.audio import log_mel_spectrogram as mlx_log_mel_spectrogram
    from mlx_whisper.audio import pad_or_trim as mlx_pad_or_trim

    audio = load_slice(FIXTURES["F1"].system_meeting, arguments.start, arguments.seconds)
    segment = torch.from_numpy(audio)

    reference_model = load_model(arguments.model, device="cpu", download_root=str(worker.BENCH_ROOT / "xdg-cache" / "whisper"))
    mel = pad_or_trim(log_mel_spectrogram(segment, n_mels=reference_model.dims.n_mels, padding=N_SAMPLES).unsqueeze(0), N_FRAMES)
    reference = reference_model.encoder(mel)[0].detach().numpy()

    mlx_encoder = load_mlx_encoder(str(worker.MLX_WEIGHTS / arguments.model))
    mlx_mel_padded = mlx_log_mel_spectrogram(audio=segment.detach(), n_mels=reference_model.dims.n_mels, padding=N_SAMPLES)
    mlx_mel = mlx_pad_or_trim(mlx_mel_padded, N_FRAMES, axis=-2)
    mlx_features = np.array(mlx_encoder.encoder(mlx_mel[None]))[0]

    content_frames = int(arguments.seconds * 100) // 2
    mel_difference = float(np.max(np.abs(np.array(mlx_mel) - mel[0].T.numpy())))
    result = {"mlx_enable_tf32": os.environ.get("MLX_ENABLE_TF32"), "mel_max_abs_difference": mel_difference}
    for label, window in (("content", slice(0, content_frames)), ("all", slice(0, mlx_features.shape[0]))):
        a, b = reference[window], mlx_features[window]
        difference = np.abs(a - b)
        cosine = float(np.sum(a * b) / (np.linalg.norm(a) * np.linalg.norm(b)))
        result[label] = {"max_abs": float(difference.max()), "mean_abs": float(difference.mean()), "reference_mean_abs": float(np.abs(a).mean()), "cosine": cosine}
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
