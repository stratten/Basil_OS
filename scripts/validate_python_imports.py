#!/usr/bin/env python3
"""Verify that every module under backend/src/api avoids unguarded POSIX-only imports.

Runs in CI across macOS, Windows, and Ubuntu Linux to guarantee zero top-level
``ModuleNotFoundError`` crashes on ``fcntl``, ``termios``, ``pwd``, ``grp``, ``pty``, or ``resource``.
"""

from __future__ import annotations

import ast
from pathlib import Path
import sys

POSIX_ONLY_MODULES = frozenset({"fcntl", "termios", "pwd", "grp", "pty", "resource", "AppKit", "Contacts", "Foundation"})


def _find_top_level_posix_imports(py_file: Path) -> list[str]:
    tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
    violations: list[str] = []
    for node in tree.body:
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root in POSIX_ONLY_MODULES:
                    violations.append(f"{py_file}:{node.lineno}: unguarded top-level import '{alias.name}'")
        elif isinstance(node, ast.ImportFrom) and node.module:
            root = node.module.split(".")[0]
            if root in POSIX_ONLY_MODULES:
                violations.append(f"{py_file}:{node.lineno}: unguarded top-level from-import '{node.module}'")
    return violations


def main() -> int:
    repo_root = Path(__file__).resolve().parents[1]
    api_root = repo_root / "backend" / "src" / "api"
    all_violations: list[str] = []
    for py_file in sorted(api_root.rglob("*.py")):
        if "vendor" in py_file.parts:
            continue
        all_violations.extend(_find_top_level_posix_imports(py_file))

    if all_violations:
        for item in all_violations:
            print(item, file=sys.stderr)
        print(f"Found {len(all_violations)} unguarded OS-specific top-level import(s).", file=sys.stderr)
        return 1

    print("validate_python_imports: zero unguarded OS-specific top-level imports under backend/src/api.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
