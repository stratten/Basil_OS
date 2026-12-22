#!/usr/bin/env python3
"""Cross-platform verifier ensuring packaged Basil binaries are self-contained.

Supports:
- macOS (`otool -L`): rejects Homebrew/usr/local/developer-home dylib links.
- Linux (`ldd`): rejects missing (`not found`) shared objects or absolute developer-home paths.
- Windows (`dumpbin` / `llvm-objdump`): rejects non-system DLLs missing from the bundle directory.
"""

from __future__ import annotations

import argparse
from pathlib import Path
import subprocess
import sys
import tempfile


MACOS_ALLOWED_PREFIXES = (
    "/System/Library/",
    "/usr/lib/",
    "@executable_path/",
    "@loader_path/",
    "@rpath/",
)

LINUX_FORBIDDEN_PREFIXES = (
    "/home/",
    "/Users/",
    "/opt/homebrew/",
    "/usr/local/Cellar/",
)

WINDOWS_SYSTEM_DLLS = {
    "kernel32.dll",
    "user32.dll",
    "gdi32.dll",
    "advapi32.dll",
    "shell32.dll",
    "ole32.dll",
    "oleaut32.dll",
    "ws2_32.dll",
    "crypt32.dll",
    "bcrypt.dll",
    "ntdll.dll",
    "ucrtbase.dll",
    "msvcrt.dll",
    "winmm.dll",
    "secur32.dll",
    "shlwapi.dll",
    "comdlg32.dll",
    "rpcrt4.dll",
    "imm32.dll",
    "version.dll",
}


def check_macos_otool_output(binary_label: str, otool_stdout: str) -> list[str]:
    violations: list[str] = []
    lines = otool_stdout.splitlines()
    for raw in lines[1:]:
        dep = raw.strip().split(" (", 1)[0].strip()
        if not dep:
            continue
        if not dep.startswith(MACOS_ALLOWED_PREFIXES):
            violations.append(f"{binary_label}: forbidden macOS dylib reference '{dep}'")
    return violations


def check_linux_ldd_output(binary_label: str, ldd_stdout: str, bundle_root: Path) -> list[str]:
    violations: list[str] = []
    resolved_root = str(bundle_root.resolve())
    for raw in ldd_stdout.splitlines():
        line = raw.strip()
        if not line:
            continue
        if "=> not found" in line:
            violations.append(f"{binary_label}: unresolved shared library '{line}'")
            continue
        if "=>" in line:
            rhs = line.split("=>", 1)[1].strip().split(" (", 1)[0].strip()
            if rhs and not rhs.startswith(resolved_root) and rhs.startswith(LINUX_FORBIDDEN_PREFIXES):
                violations.append(f"{binary_label}: forbidden Linux library path '{rhs}'")
    return violations


def check_windows_dll_list(binary_label: str, dll_names: list[str], bundled_dll_names: set[str]) -> list[str]:
    violations: list[str] = []
    bundled_lower = {name.lower() for name in bundled_dll_names}
    for dll in dll_names:
        lower = dll.strip().lower()
        if not lower or not lower.endswith(".dll"):
            continue
        if lower in WINDOWS_SYSTEM_DLLS or lower.startswith(("api-ms-win-", "ext-ms-win-", "vcruntime", "msvcp")):
            continue
        if lower not in bundled_lower:
            violations.append(f"{binary_label}: non-system DLL '{dll}' is not bundled")
    return violations


def otool_target(path: Path, scratch: Path) -> Path:
    """The path to hand to otool, which reads a name that ends in ")" as "archive(member)" and cannot open the file.

    Electron names its helper executables that way, for example "Basil Helper (Plugin)", so such a file is read through a plainly named link.
    """
    if not path.name.endswith(")"):
        return path
    link = scratch / "scan-target"
    link.unlink(missing_ok=True)
    link.symlink_to(path.resolve())
    return link


def is_mach_o(path: Path) -> bool:
    """Whether the file starts with a Mach-O or universal-binary magic number, so a scripted executable is not reported as unreadable."""
    try:
        with path.open("rb") as handle:
            magic = handle.read(4)
    except OSError:
        return False
    return magic in {b"\xcf\xfa\xed\xfe", b"\xce\xfa\xed\xfe", b"\xca\xfe\xba\xbe", b"\xbe\xba\xfe\xca"}


def inspect_bundle(bundle_dir: Path, target_os: str | None = None) -> list[str]:
    platform_key = target_os or (
        "macos" if sys.platform == "darwin" else ("windows" if sys.platform == "win32" else "linux")
    )
    violations: list[str] = []

    if platform_key == "macos":
        with tempfile.TemporaryDirectory() as scratch:
            for path in bundle_dir.rglob("*"):
                if not path.is_file() or path.is_symlink():
                    continue
                if path.suffix in {".dylib", ".so"} or (path.stat().st_mode & 0o111):
                    proc = subprocess.run(["otool", "-L", str(otool_target(path, Path(scratch)))], capture_output=True, text=True, check=False)
                    if proc.returncode == 0 and proc.stdout:
                        violations.extend(check_macos_otool_output(str(path), proc.stdout))
                    elif is_mach_o(path):
                        violations.append(f"{path}: otool could not read this Mach-O file: {proc.stderr.strip()}")
    elif platform_key == "linux":
        for path in bundle_dir.rglob("*"):
            if not path.is_file() or path.is_symlink():
                continue
            if path.suffix == ".so" or ".so." in path.name or (path.stat().st_mode & 0o111):
                proc = subprocess.run(["ldd", str(path)], capture_output=True, text=True, check=False)
                if proc.returncode == 0 and proc.stdout:
                    violations.extend(check_linux_ldd_output(str(path), proc.stdout, bundle_dir))
    elif platform_key == "windows":
        bundled_dlls = {p.name.lower() for p in bundle_dir.rglob("*.dll") if p.is_file()}
        for path in bundle_dir.rglob("*"):
            if not path.is_file() or path.suffix.lower() not in {".exe", ".dll", ".pyd"}:
                continue
            proc = subprocess.run(["dumpbin", "/dependents", str(path)], capture_output=True, text=True, check=False)
            if proc.returncode == 0 and proc.stdout:
                deps = [line.strip() for line in proc.stdout.splitlines() if line.strip().lower().endswith(".dll")]
                violations.extend(check_windows_dll_list(str(path), deps, bundled_dlls))
    return violations


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify packaged bundle binary self-containment")
    parser.add_argument("bundle_dir", type=Path)
    parser.add_argument("--os", choices=["macos", "linux", "windows"], default=None)
    args = parser.parse_args(argv)

    violations = inspect_bundle(args.bundle_dir, args.os)
    if violations:
        for item in violations:
            print(f"FAIL: {item}", file=sys.stderr)
        return 1
    print(f"Verified self-contained bundle at {args.bundle_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
