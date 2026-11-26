#!/usr/bin/env python3
"""Print the version that poetry.lock pins for one package, or "none" when the lock file does not list it.

The validate workflow uses this to name its compiled-package caches after the pinned version, so a cached wheel is reused until the lock file moves to a different release of that package.
"""

import sys
import tomllib
from pathlib import Path

DEFAULT_LOCK_PATH = Path(__file__).resolve().parents[2] / "poetry.lock"


def locked_version(lock_path: Path, package_name: str) -> str:
    with lock_path.open("rb") as lock_file:
        lock = tomllib.load(lock_file)
    wanted = package_name.lower().replace("_", "-")
    for package in lock.get("package", []):
        if str(package.get("name", "")).lower().replace("_", "-") == wanted:
            return str(package["version"])
    return "none"


def main(argv: list[str]) -> int:
    if len(argv) not in (2, 3):
        print("Usage: locked_package_version.py <package-name> [path/to/poetry.lock]", file=sys.stderr)
        return 2
    lock_path = Path(argv[2]) if len(argv) == 3 else DEFAULT_LOCK_PATH
    print(locked_version(lock_path, argv[1]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
