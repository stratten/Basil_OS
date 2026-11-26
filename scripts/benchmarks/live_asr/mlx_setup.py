"""Prepare the isolated MLX Whisper benchmark inputs outside the repository, the project virtual environment, and ~/.basil.

Run: .venv/bin/python scripts/benchmarks/live_asr/mlx_setup.py [--models base small large-v3-turbo]

Installs the pure-Python `mlx-whisper` package with `--no-deps` into ~/.basil-bench/mlx-whisper-site (every dependency is already in the project environment, and `--no-deps` guarantees that environment is not changed), and downloads MLX Whisper weights into ~/.basil-bench/live-asr/mlx-whisper/<name>. The benchmark worker adds the site directory to `sys.path` for its own process only.
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

BENCH_ROOT = Path.home() / ".basil-bench"
SITE_DIR = BENCH_ROOT / "mlx-whisper-site"
WEIGHTS_ROOT = BENCH_ROOT / "live-asr" / "mlx-whisper"

# Same repositories as `mlx_model_mapping` in whisper_live_core/simul_whisper/mlx_encoder.py.
MLX_REPOSITORIES = {
    "base": "mlx-community/whisper-base-mlx",
    "small": "mlx-community/whisper-small-mlx",
    "large-v3-turbo": "mlx-community/whisper-large-v3-turbo",
}


def install_package() -> None:
    if (SITE_DIR / "mlx_whisper").is_dir():
        print(f"mlx-whisper already installed in {SITE_DIR}")
        return
    SITE_DIR.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [sys.executable, "-m", "pip", "install", "--quiet", "--no-deps", "--target", str(SITE_DIR), "mlx-whisper"],
        check=True,
    )
    print(f"installed mlx-whisper into {SITE_DIR}")


def download_weights(name: str) -> Path:
    from huggingface_hub import snapshot_download

    target = WEIGHTS_ROOT / name
    if (target / "config.json").exists() and any((target / candidate).exists() for candidate in ("weights.safetensors", "weights.npz")):
        print(f"{name}: already downloaded at {target}")
        return target
    target.mkdir(parents=True, exist_ok=True)
    snapshot_download(repo_id=MLX_REPOSITORIES[name], local_dir=str(target))
    print(f"{name}: downloaded {MLX_REPOSITORIES[name]} to {target}")
    return target


def weights_path(name: str) -> Path:
    return WEIGHTS_ROOT / name


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--models", nargs="+", default=["base", "small"], choices=sorted(MLX_REPOSITORIES))
    arguments = parser.parse_args()
    install_package()
    for name in arguments.models:
        download_weights(name)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
