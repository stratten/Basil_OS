#!/usr/bin/env python3
"""Vendor the minimal Kokoro model code from mlx-audio 0.6.8 into backend/src/api/vendor/mlx_kokoro.

Usage:
    python scripts/vendor_mlx_kokoro.py --source-root /path/to/site-packages

The source root must contain the `mlx_audio` package and `mlx_audio-0.6.8.dist-info`. Install it anywhere with
`python -m pip install --no-deps --target /tmp/mlx_audio_src mlx-audio==0.6.8` and pass `/tmp/mlx_audio_src`.
"""

from __future__ import annotations

import argparse
import hashlib
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DESTINATION = REPO_ROOT / "backend" / "src" / "api" / "vendor" / "mlx_kokoro"

# (upstream relative path, upstream SHA-256, destination file name)
FILES = (
    ("mlx_audio/tts/models/kokoro/kokoro.py", "20eb334e7298d839478c2a8f5f6f26c08fce44ab07b309f73e14baa66e740a1d", "kokoro.py"),
    ("mlx_audio/tts/models/kokoro/istftnet.py", "9540aeb60245527e7b100e6a648d61825a45046e1af81e547c9d3e77393a29ed", "istftnet.py"),
    ("mlx_audio/tts/models/kokoro/modules.py", "cf5069785f051ebc4c213edfcf02283e08e1aa1a2a9021fc4cf29cd08248a426", "modules.py"),
    ("mlx_audio/tts/models/base.py", "6fb902515978db0e5024b8fc4c7eea1a25902bf16eb7276170fd6e7cc1fccc70", "base.py"),
    ("mlx_audio/tts/models/interpolate.py", "c9050825d8be7e54801fe80ca26c78eb99aa662c2bdae89500835bf329a7f174", "interpolate.py"),
    ("mlx_audio/dsp.py", "c47da00eea77f3bce396d4eb36c694211f40d9e5571393b685eda77f8978b98c", "dsp.py"),
)
LICENSE_UPSTREAM = "mlx_audio-0.6.8.dist-info/licenses/LICENSE"
LICENSE_SHA256 = "11d27e0259dec3a323fa6c04c330621d0950ab96c6760d5aac3e2e97229e6f22"

# destination file name -> list of (old text, new text). Each old text must occur exactly once.
REWRITES = {
    "kokoro.py": [
        ("from ..base import BaseModelArgs, GenerationResult, check_array_shape\n", "from .base import BaseModelArgs, GenerationResult, check_array_shape\n"),
        ("from .pipeline import KokoroPipeline\n", ""),
        ("        self._pipelines: Dict[str, KokoroPipeline] = {}  # Cache for pipelines\n", ""),
    ],
    "istftnet.py": [
        ("from mlx_audio.dsp import hanning\n", "from .dsp import hanning\n"),
        ("from mlx_audio.utils import istft, stft\n", "from .dsp import istft, stft\n"),
        ("from ..base import check_array_shape\n", "from .base import check_array_shape\n"),
        ("from ..interpolate import interpolate\n", "from .interpolate import interpolate\n"),
    ],
    "modules.py": [
        ("from ..base import BaseModelArgs\n", "from .base import BaseModelArgs\n"),
    ],
}

# kokoro.py loses everything from this line to the end of the file (the pipeline-backed helpers).
KOKORO_TRUNCATE_AT = "    def _get_pipeline(self, lang_code: str) -> KokoroPipeline:\n"

INIT_TEXT = '"""Minimal Kokoro-82M model code vendored from mlx-audio 0.6.8 (MIT). See UPSTREAM.txt and LICENSE."""\n'


def sha256_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-root", required=True, type=Path)
    arguments = parser.parse_args()
    root: Path = arguments.source_root

    for relative, expected, _name in FILES:
        source = root / relative
        if not source.is_file():
            print(f"missing upstream file: {source}", file=sys.stderr)
            return 2
        actual = sha256_of(source)
        if actual != expected:
            print(f"hash mismatch for {relative}: expected {expected}, found {actual}", file=sys.stderr)
            return 2
    license_source = root / LICENSE_UPSTREAM
    if not license_source.is_file() or sha256_of(license_source) != LICENSE_SHA256:
        print("upstream LICENSE is missing or has a different hash", file=sys.stderr)
        return 2

    DESTINATION.mkdir(parents=True, exist_ok=True)
    lines = ["Vendored from mlx-audio 0.6.8 (MIT License, Copyright (c) 2024 Prince Canuma).", "Upstream SHA-256 of each source file:"]
    for relative, expected, name in FILES:
        text = (root / relative).read_text(encoding="utf-8")
        if name == "kokoro.py":
            index = text.find(KOKORO_TRUNCATE_AT)
            if index < 0 or text.count(KOKORO_TRUNCATE_AT) != 1:
                print("kokoro.py truncation anchor not found exactly once", file=sys.stderr)
                return 3
            text = text[:index].rstrip("\n") + "\n"
        for old, new in REWRITES.get(name, []):
            if text.count(old) != 1:
                print(f"rewrite anchor not found exactly once in {name}: {old!r}", file=sys.stderr)
                return 3
            text = text.replace(old, new)
        (DESTINATION / name).write_text(text, encoding="utf-8")
        lines.append(f"  {relative}  {expected}")
    (DESTINATION / "LICENSE").write_text(license_source.read_text(encoding="utf-8"), encoding="utf-8")
    (DESTINATION / "__init__.py").write_text(INIT_TEXT, encoding="utf-8")
    (DESTINATION / "UPSTREAM.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"vendored {len(FILES)} files into {DESTINATION}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
