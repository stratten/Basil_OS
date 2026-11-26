"""Named benchmark configurations for the live-ASR replay (screening matrix from the Live ASR CPU Load plan).

A configuration is plain data. The orchestrator hands its `environment` to the worker subprocess before Python starts, so spin-policy variables are in place before numpy and torch load; every other setting is applied by the worker to its own process only, never to product code.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import Dict, List, Optional

IDLE_POLICY_ENVIRONMENT = {"KMP_BLOCKTIME": "0", "OMP_WAIT_POLICY": "PASSIVE"}


@dataclass(frozen=True)
class BenchConfig:
    config_id: str
    description: str
    environment: Dict[str, str] = field(default_factory=dict)
    encoder: str = "faster-whisper"  # "faster-whisper" or "mlx-whisper"
    model: str = "base"
    cpu_threads: int = 0  # faster-whisper cpu_threads; 0 keeps the library default
    torch_threads: int = 0  # torch.set_num_threads; 0 keeps the default
    compute_type: str = ""  # faster-whisper compute_type; empty keeps 'auto'
    audio_max_len: float = 0.0  # 0 keeps the SimulStreaming default (20 s)
    pacing_floor_seconds: float = 0.0
    decoder_device: str = "default"  # "default" or "cpu" (MLX runs only: hides MPS from torch in the worker)
    needs_product_knobs: bool = False  # True when the configuration only exists after the pacing and executor edits land
    blocked_reason: str = ""  # Non-empty when the configuration cannot run with the current code; the orchestrator reports and skips it


def _c0() -> BenchConfig:
    return BenchConfig(
        "C0",
        "Baseline: the code and defaults as shipped.",
        environment={"BASIL_DISABLE_NATIVE_THREAD_POLICY": "1"},
    )


def _c1() -> BenchConfig:
    return BenchConfig("C1", "Idle policy: KMP_BLOCKTIME=0 and OMP_WAIT_POLICY=PASSIVE.", environment=dict(IDLE_POLICY_ENVIRONMENT))


def build_configs() -> Dict[str, BenchConfig]:
    c0, c1 = _c0(), _c1()
    configs: List[BenchConfig] = [
        c0,
        c1,
        replace(c1, config_id="C2", description="C1 plus a BLAS cap (OPENBLAS_NUM_THREADS=2, VECLIB_MAXIMUM_THREADS=2).",
                environment={**IDLE_POLICY_ENVIRONMENT, "OPENBLAS_NUM_THREADS": "2", "VECLIB_MAXIMUM_THREADS": "2"}),
    ]
    configs.append(
        BenchConfig(
            "P0",
            "Packaged-app environment: what build/scripts/start_backend.sh exports (OMP, MKL and OpenBLAS threads all 1), with the native thread policy disabled.",
            environment={"BASIL_DISABLE_NATIVE_THREAD_POLICY": "1", "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1", "OPENBLAS_NUM_THREADS": "1"},
        )
    )
    configs.append(BenchConfig("PY", "The product as it now ships: no benchmark environment, so the backend's own native thread policy decides.", environment={}))
    for suffix, description, extra in (
        ("a", "C1 plus only VECLIB_MAXIMUM_THREADS=2.", {"VECLIB_MAXIMUM_THREADS": "2"}),
        ("b", "C1 plus only OPENBLAS_NUM_THREADS=2.", {"OPENBLAS_NUM_THREADS": "2"}),
        ("c", "C1 plus a BLAS cap of 1 thread.", {"OPENBLAS_NUM_THREADS": "1", "VECLIB_MAXIMUM_THREADS": "1"}),
        ("d", "C1 plus a BLAS cap of 4 threads.", {"OPENBLAS_NUM_THREADS": "4", "VECLIB_MAXIMUM_THREADS": "4"}),
        ("e", "C1 plus a BLAS cap of 3 threads.", {"OPENBLAS_NUM_THREADS": "3", "VECLIB_MAXIMUM_THREADS": "3"}),
    ):
        configs.append(replace(c1, config_id=f"C2{suffix}", description=description, environment={**IDLE_POLICY_ENVIRONMENT, **extra}))
    for count, letter in ((2, "a"), (3, "b"), (4, "c"), (6, "d")):
        configs.append(replace(c1, config_id=f"C3{letter}", description=f"C1 plus {count} threads for the encoder and the decoder.", cpu_threads=count, torch_threads=count))
    configs.append(replace(c1, config_id="C4", description="C1 plus faster-whisper compute_type int8.", compute_type="int8"))
    configs.append(replace(c1, config_id="C5a", description="C1 plus a 12 s retained-audio window.", audio_max_len=12.0))
    configs.append(replace(c1, config_id="C5b", description="C1 plus an 8 s retained-audio window.", audio_max_len=8.0))
    for floor, letter in ((0.25, "a"), (0.5, "b"), (1.0, "c")):
        configs.append(replace(c1, config_id=f"C6{letter}", description=f"C1 plus a {floor} s pacing floor.", pacing_floor_seconds=floor, needs_product_knobs=True))
    configs.append(replace(c1, config_id="C7", description="C1 with the fixed per-stream executors (product code after the P1 edits).", needs_product_knobs=True))
    for model, number in (("base", 1), ("small", 3)):
        configs.append(
            replace(
                c1,
                config_id=f"M{number}",
                description=f"MLX encoder ({model}) with the PyTorch decoder on MPS.",
                encoder="mlx-whisper",
                model=model,
                blocked_reason=(
                    "The decoder cannot be placed on MPS with the existing loader: `load_model(device='mps')` fails because the alignment-heads buffer is a sparse tensor "
                    "(NotImplementedError for SparseMPS), and the product never moves the decoder to MPS even though `AlignAtt` records device 'mps'. Needs product work in stage P4."
                ),
            )
        )
        configs.append(
            replace(c1, config_id=f"M{number + 1}", description=f"MLX encoder ({model}) with the PyTorch decoder forced to the CPU.", encoder="mlx-whisper", model=model, decoder_device="cpu")
        )
    configs.append(
        replace(
            next(config for config in configs if config.config_id == "M2"),
            config_id="M2t",
            description="M2 with MLX_ENABLE_TF32=0 (MLX 0.32.4 documents reduced-precision float32 matmul, convolution, and attention on hardware with matrix units).",
            environment={**IDLE_POLICY_ENVIRONMENT, "MLX_ENABLE_TF32": "0"},
        )
    )
    configs.append(
        replace(
            next(config for config in configs if config.config_id == "M2"),
            config_id="M2s",
            description="M2 with 0.3 s added after every pass, holding the pass cadence near the CPU path's to test whether cadence alone explains the accuracy gap.",
            environment={**IDLE_POLICY_ENVIRONMENT, "BENCH_PASS_DELAY_SECONDS": "0.3"},
        )
    )
    for delay, suffix in ((0.1, "d1"), (0.6, "d6")):
        configs.append(
            replace(
                next(config for config in configs if config.config_id == "M2s"),
                config_id=f"M2{suffix}",
                description=f"M2 with {delay} s added after every pass (cadence sweep).",
                environment={**IDLE_POLICY_ENVIRONMENT, "BENCH_PASS_DELAY_SECONDS": str(delay)},
            )
        )
    configs.append(replace(c1, config_id="S1", description="C0 with the small model on the faster-whisper CPU path (reference for M3 and M4).", model="small", environment={"BASIL_DISABLE_NATIVE_THREAD_POLICY": "1"}))
    return {config.config_id: config for config in configs}


CONFIGS = build_configs()

SCREENING_ORDER = ["C0", "C1", "C2", "C3a", "C3b", "C3c", "C3d", "C4", "C5a", "C5b", "M2", "M4", "S1"]
