#!/usr/bin/env python3
"""Cross-platform LGPL FFmpeg build configuration helper for macOS, Linux, and Windows.

Strictly enforces LGPL-only flags (`--disable-gpl`, `--disable-nonfree`) so no GPL or
nonfree codecs are ever linked into Basil's bundled FFmpeg binaries.
"""

from __future__ import annotations

import argparse
from pathlib import Path
import sys


FFMPEG_VERSION = "7.1.1"
FFMPEG_SOURCE_URL = f"https://ffmpeg.org/releases/ffmpeg-{FFMPEG_VERSION}.tar.xz"
FFMPEG_SOURCE_SHA256 = "733984395e0dbbe5c046abda2dc49a5544e7e0e1e2366bba849222ae9e3a03b1"


def build_lgpl_configure_flags(target_os: str, prefix: Path) -> list[str]:
    flags = [
        f"--prefix={prefix}",
        "--disable-gpl",
        "--disable-nonfree",
        "--disable-debug",
        "--disable-doc",
        "--disable-ffplay",
        "--enable-ffmpeg",
        "--enable-ffprobe",
        "--enable-shared",
        "--disable-static",
    ]
    if target_os == "macos":
        flags.extend(["--enable-videotoolbox", "--enable-audiotoolbox"])
    elif target_os == "windows":
        flags.extend(["--toolchain=msvc", "--target-os=win64"])
    elif target_os == "linux":
        flags.extend(["--enable-pic"])
    else:
        raise ValueError(f"Unsupported target OS: {target_os}")
    return flags


def validate_lgpl_flags(flags: list[str]) -> None:
    forbidden = {"--enable-gpl", "--enable-nonfree", "--enable-libx264", "--enable-libx265"}
    for flag in flags:
        if flag in forbidden:
            raise ValueError(f"Forbidden non-LGPL FFmpeg configure flag: {flag}")
    if "--disable-gpl" not in flags or "--disable-nonfree" not in flags:
        raise ValueError("LGPL FFmpeg configure flags must include both --disable-gpl and --disable-nonfree")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Cross-platform LGPL FFmpeg configure helper")
    parser.add_argument(
        "--os",
        choices=["macos", "linux", "windows"],
        default="macos" if sys.platform == "darwin" else ("windows" if sys.platform == "win32" else "linux"),
    )
    parser.add_argument("--prefix", type=Path, default=Path("build/third_party/ffmpeg-lgpl"))
    parser.add_argument("--print-flags", action="store_true")
    args = parser.parse_args(argv)

    flags = build_lgpl_configure_flags(args.os, args.prefix)
    validate_lgpl_flags(flags)
    if args.print_flags:
        print(" ".join(flags))
        return 0
    print(f"FFmpeg {FFMPEG_VERSION} ({FFMPEG_SOURCE_URL}) LGPL flags verified for {args.os}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
