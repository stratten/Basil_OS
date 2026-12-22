#!/usr/bin/env python3
"""Prepare a pinned, SHA-256-verified relocatable Python 3.11 runtime per target OS/architecture.

Replaces macOS-only shell downloads with a cross-platform tool supporting macOS ARM64,
Windows x64/ARM64, and Linux x64/ARM64 via astral-sh/python-build-standalone.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
import hashlib
from pathlib import Path
import platform
import sys
import tarfile
import urllib.request


PYTHON_VERSION = "3.11.18"
PBS_RELEASE_TAG = "20261215"
PBS_BASE_URL = f"https://github.com/astral-sh/python-build-standalone/releases/download/{PBS_RELEASE_TAG}"


@dataclass(frozen=True)
class StandaloneTarget:
    key: str
    triple: str
    filename: str
    sha256: str

    @property
    def url(self) -> str:
        return f"{PBS_BASE_URL}/{self.filename}"


TARGETS: dict[str, StandaloneTarget] = {
    "macos-arm64": StandaloneTarget(
        key="macos-arm64",
        triple="aarch64-apple-darwin",
        filename=f"cpython-{PYTHON_VERSION}+{PBS_RELEASE_TAG}-aarch64-apple-darwin-install_only_stripped.tar.gz",
        sha256="4532afc17efb9c01267f8ff8e691b5cbd7479e5dfa77c8987043c8d6124af2c8",
    ),
    "win-x64": StandaloneTarget(
        key="win-x64",
        triple="x86_64-pc-windows-msvc",
        filename=f"cpython-{PYTHON_VERSION}+{PBS_RELEASE_TAG}-x86_64-pc-windows-msvc-install_only_stripped.tar.gz",
        sha256="6d08094757f2f7a0dc7bd6f64bdbd4cab2210c4ba203344cd496b1d506c0379e",
    ),
    "win-arm64": StandaloneTarget(
        key="win-arm64",
        triple="aarch64-pc-windows-msvc",
        filename=f"cpython-{PYTHON_VERSION}+{PBS_RELEASE_TAG}-aarch64-pc-windows-msvc-install_only_stripped.tar.gz",
        sha256="f4ae5677af32e6f636cfd6d28ec94a1a813c31b2d0761c0c717547a5efd7ad0e",
    ),
    "linux-x64": StandaloneTarget(
        key="linux-x64",
        triple="x86_64-unknown-linux-gnu",
        filename=f"cpython-{PYTHON_VERSION}+{PBS_RELEASE_TAG}-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz",
        sha256="5f30d27b1b62ad31d6a229d8da25a8d331fecde5ee64f8aef0ed53be0dadd0a3",
    ),
    "linux-arm64": StandaloneTarget(
        key="linux-arm64",
        triple="aarch64-unknown-linux-gnu",
        filename=f"cpython-{PYTHON_VERSION}+{PBS_RELEASE_TAG}-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz",
        sha256="d7724ebe89a9e37ebd1e973f618c691dc434dd588994b41847215689a2e3bba0",
    ),
}


def detect_host_target() -> str:
    machine = platform.machine().lower()
    arch = "arm64" if machine in ("arm64", "aarch64") else "x64"
    if sys.platform == "darwin":
        return "macos-arm64"
    if sys.platform == "win32":
        return f"win-{arch}"
    return f"linux-{arch}"


def verify_sha256(file_path: Path, expected_sha256: str) -> None:
    digest = hashlib.sha256()
    with file_path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    actual = digest.hexdigest()
    if actual.lower() != expected_sha256.lower():
        raise RuntimeError(
            f"SHA-256 mismatch for {file_path.name}: expected {expected_sha256}, got {actual}"
        )


def safe_extract_tar_gz(archive_path: Path, dest_dir: Path) -> None:
    resolved_dest = dest_dir.resolve()
    resolved_dest.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive_path, "r:gz") as tar:
        for member in tar.getmembers():
            member_path = (resolved_dest / member.name).resolve()
            if not str(member_path).startswith(str(resolved_dest)):
                raise RuntimeError(f"Unsafe tar member path rejected: {member.name}")
        tar.extractall(resolved_dest)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Prepare relocatable Python 3.11 runtime")
    parser.add_argument("--target", choices=sorted(TARGETS.keys()), default=detect_host_target())
    parser.add_argument("--output-dir", type=Path, default=Path("desktop/resources/python-runtime"))
    parser.add_argument("--list-targets", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--allow-unpinned-sha", action="store_true")
    args = parser.parse_args(argv)

    if args.list_targets:
        for key, spec in sorted(TARGETS.items()):
            print(f"{key}\t{spec.triple}\t{spec.url}")
        return 0

    spec = TARGETS[args.target]
    if args.dry_run:
        print(f"Would download {spec.url} into {args.output_dir}")
        return 0

    if spec.sha256.startswith("PIN_ON_RELEASE_REFRESH_") and not args.allow_unpinned_sha:
        raise RuntimeError(
            f"Target {spec.key} requires a verified SHA-256 digest before non-dry-run download."
        )

    cache_dir = args.output_dir.parent / ".cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    archive = cache_dir / spec.filename
    if not archive.exists():
        urllib.request.urlretrieve(spec.url, archive)
    if not args.allow_unpinned_sha:
        verify_sha256(archive, spec.sha256)
    safe_extract_tar_gz(archive, args.output_dir)
    print(f"Prepared relocatable Python runtime for {spec.key} at {args.output_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
