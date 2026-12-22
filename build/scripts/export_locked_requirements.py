#!/usr/bin/env python3
"""Write the requirements one target platform needs, from the versions poetry.lock pins.

`pip freeze` of a development environment only describes the machine it ran on, and Poetry's export plugin is not installed everywhere, so the Windows and Linux backend bundles read the lock file directly. A package is listed when it belongs to the main dependency group and its environment marker holds on the target. Pins carry no hashes: the lock file is the record of what was resolved.
"""

from __future__ import annotations

import argparse
import sys
import tomllib
from pathlib import Path
from typing import Iterable, Optional, Sequence

from packaging.markers import Marker

DEFAULT_LOCK_PATH = Path(__file__).resolve().parents[2] / "poetry.lock"
PYTHON_FULL_VERSION = "3.11.18"

# The values pip would see on each target. Windows reports "AMD64" and "ARM64"; Linux reports "x86_64" and "aarch64"; macOS reports "arm64".
TARGET_ENVIRONMENTS = {
    ("linux", "x86_64"): {"sys_platform": "linux", "platform_system": "Linux", "os_name": "posix", "platform_machine": "x86_64"},
    ("linux", "arm64"): {"sys_platform": "linux", "platform_system": "Linux", "os_name": "posix", "platform_machine": "aarch64"},
    ("windows", "x86_64"): {"sys_platform": "win32", "platform_system": "Windows", "os_name": "nt", "platform_machine": "AMD64"},
    ("windows", "arm64"): {"sys_platform": "win32", "platform_system": "Windows", "os_name": "nt", "platform_machine": "ARM64"},
    ("macos", "arm64"): {"sys_platform": "darwin", "platform_system": "Darwin", "os_name": "posix", "platform_machine": "arm64"},
}


def marker_environment(platform_name: str, machine: str) -> dict[str, str]:
    """The marker variables for a target, or ``ValueError`` when the pair is not one Basil builds."""
    try:
        target = TARGET_ENVIRONMENTS[(platform_name, machine)]
    except KeyError as unsupported:
        raise ValueError(f"No backend bundle is built for {platform_name} on {machine}") from unsupported
    return {
        **target,
        "python_version": "3.11",
        "python_full_version": PYTHON_FULL_VERSION,
        "implementation_name": "cpython",
        "implementation_version": PYTHON_FULL_VERSION,
        "platform_python_implementation": "CPython",
        "platform_release": "",
        "platform_version": "",
        "extra": "",
    }


def normalized(name: str) -> str:
    return name.lower().replace("_", "-").replace(".", "-")


def requirement_line(package: dict) -> str:
    """``name==version``, or ``name @ location`` for a package the lock file takes from a URL or a Git repository."""
    name = str(package["name"])
    source = package.get("source") or {}
    source_type = source.get("type")
    if source_type == "url":
        return f"{name} @ {source['url']}"
    if source_type == "git":
        reference = source.get("resolved_reference") or source.get("reference") or ""
        suffix = f"@{reference}" if reference else ""
        return f"{name} @ git+{source['url']}{suffix}"
    return f"{name}=={package['version']}"


def locked_requirements(
    lock: dict,
    platform_name: str,
    machine: str,
    excluded_names: Iterable[str] = (),
    excluded_prefixes: Iterable[str] = (),
    group: str = "main",
) -> list[str]:
    """Sorted requirement lines for the packages of ``group`` that apply to the target."""
    environment = marker_environment(platform_name, machine)
    excluded = {normalized(name) for name in excluded_names}
    prefixes = tuple(normalized(prefix) for prefix in excluded_prefixes)
    lines: list[str] = []
    for package in lock.get("package", []):
        if group not in package.get("groups", ["main"]):
            continue
        name = normalized(str(package["name"]))
        if name in excluded or (prefixes and name.startswith(prefixes)):
            continue
        marker_text = package.get("markers")
        if isinstance(marker_text, dict):
            marker_text = marker_text.get(group)
        if marker_text and not Marker(marker_text).evaluate(environment):
            continue
        lines.append(requirement_line(package))
    return sorted(lines, key=str.lower)


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Write the requirements one target platform needs from poetry.lock.")
    parser.add_argument("--platform", required=True, choices=sorted({key[0] for key in TARGET_ENVIRONMENTS}))
    parser.add_argument("--machine", required=True, choices=sorted({key[1] for key in TARGET_ENVIRONMENTS}))
    parser.add_argument("--lock", type=Path, default=DEFAULT_LOCK_PATH)
    parser.add_argument("--exclude", action="append", default=[], help="A package name to leave out (repeatable).")
    parser.add_argument("--exclude-prefix", action="append", default=[], help="Leave out every package whose name starts with this (repeatable).")
    parser.add_argument("--output", type=Path, help="Write here instead of standard output.")
    arguments = parser.parse_args(argv)

    with arguments.lock.open("rb") as lock_file:
        lock = tomllib.load(lock_file)
    try:
        lines = locked_requirements(lock, arguments.platform, arguments.machine, arguments.exclude, arguments.exclude_prefix)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 2
    text = "\n".join(lines) + "\n"
    if arguments.output:
        arguments.output.write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
