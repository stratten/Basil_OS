import importlib.util
from pathlib import Path
import re
import sys
import tarfile
import pytest


REPO_ROOT = Path(__file__).resolve().parents[5]


def _load_script(rel_path: str, module_name: str):
    path = REPO_ROOT / rel_path
    spec = importlib.util.spec_from_file_location(module_name, path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


def test_prepare_relocatable_python_has_real_sha256_pins_for_all_5_targets():
    mod = _load_script("build/scripts/prepare_relocatable_python.py", "prepare_relocatable_python")
    expected_keys = {"macos-arm64", "win-x64", "win-arm64", "linux-x64", "linux-arm64"}
    assert set(mod.TARGETS.keys()) == expected_keys
    hex64 = re.compile(r"^[0-9a-f]{64}$")
    for key, target in mod.TARGETS.items():
        assert hex64.match(target.sha256), f"Target {key} does not have a pinned 64-char SHA-256: {target.sha256}"


def test_prepare_relocatable_python_rejects_tar_traversal(tmp_path: Path):
    mod = _load_script("build/scripts/prepare_relocatable_python.py", "prepare_relocatable_python")
    archive = tmp_path / "evil.tar.gz"
    payload = tmp_path / "sample.txt"
    payload.write_text("x", encoding="utf-8")
    with tarfile.open(archive, "w:gz") as tar:
        tar.add(payload, arcname="../escaped.txt")
    with pytest.raises(RuntimeError, match="Unsafe tar member"):
        mod.safe_extract_tar_gz(archive, tmp_path / "out")


def test_verify_bundle_self_contained_parsers():
    mod = _load_script("build/scripts/verify_bundle_self_contained.py", "verify_bundle_self_contained")

    good_otool = "BasilMacHelper:\n\t/usr/lib/libSystem.B.dylib (compat)\n\t@loader_path/libfoo.dylib (compat)\n"
    assert mod.check_macos_otool_output("BasilMacHelper", good_otool) == []

    bad_otool = "BasilMacHelper:\n\t/opt/homebrew/opt/ffmpeg/lib/libavcodec.dylib (compat)\n"
    assert len(mod.check_macos_otool_output("BasilMacHelper", bad_otool)) == 1

    bad_ldd = "\tlibfoo.so.1 => not found\n\tlibc.so.6 => /lib/x86_64-linux-gnu/libc.so.6 (0x0)\n"
    assert len(mod.check_linux_ldd_output("basil-linux-helper", bad_ldd, Path("/opt/basil"))) == 1

    assert mod.check_windows_dll_list("basil.exe", ["KERNEL32.dll", "python311.dll"], {"python311.dll"}) == []
    assert len(mod.check_windows_dll_list("basil.exe", ["missing_custom.dll"], {"python311.dll"})) == 1


@pytest.mark.skipif(sys.platform != "darwin", reason="otool and install_name_tool are macOS tools")
def test_verify_bundle_self_contained_inspects_executables_named_with_parentheses(tmp_path: Path):
    import shutil
    import subprocess

    if shutil.which("cc") is None or shutil.which("install_name_tool") is None:
        pytest.skip("a C compiler and install_name_tool are required")
    mod = _load_script("build/scripts/verify_bundle_self_contained.py", "verify_bundle_self_contained")

    source = tmp_path / "main.c"
    source.write_text("int main(void) { return 0; }\n", encoding="utf-8")
    bundle = tmp_path / "Basil.app" / "Contents" / "Frameworks"
    bundle.mkdir(parents=True)
    clean = bundle / "Basil Helper (Plugin)"
    subprocess.run(["cc", "-o", str(clean), str(source)], check=True)
    assert mod.inspect_bundle(tmp_path / "Basil.app", "macos") == []

    subprocess.run(["install_name_tool", "-change", "/usr/lib/libSystem.B.dylib", "/opt/homebrew/lib/libleak.dylib", str(clean)], check=True, capture_output=True)
    violations = mod.inspect_bundle(tmp_path / "Basil.app", "macos")
    assert len(violations) == 1
    assert "Basil Helper (Plugin)" in violations[0]
    assert "/opt/homebrew/lib/libleak.dylib" in violations[0]


@pytest.mark.skipif(sys.platform != "darwin", reason="codesign is a macOS tool")
def test_verify_signed_macho_rejects_unsigned_and_gates_release_mode(tmp_path: Path):
    import shutil
    import subprocess

    if shutil.which("cc") is None or shutil.which("codesign") is None:
        pytest.skip("a C compiler and codesign are required")
    script = REPO_ROOT / "build" / "scripts" / "verify_signed_macho.sh"

    source = tmp_path / "main.c"
    source.write_text("int main(void) { return 0; }\n", encoding="utf-8")
    resources = tmp_path / "Basil.app" / "Contents" / "Resources"
    resources.mkdir(parents=True)
    binary = resources / "Basil Helper (Plugin)"
    subprocess.run(["cc", "-o", str(binary), str(source)], check=True)
    subprocess.run(["codesign", "--remove-signature", str(binary)], check=True, capture_output=True)

    unsigned = subprocess.run([str(script), str(tmp_path / "Basil.app")], capture_output=True, text=True)
    assert unsigned.returncode == 1
    assert "unsigned" in unsigned.stderr
    assert "Basil Helper (Plugin)" in unsigned.stderr

    subprocess.run(["codesign", "--force", "--sign", "-", str(binary)], check=True, capture_output=True)
    ad_hoc = subprocess.run([str(script), str(tmp_path / "Basil.app")], capture_output=True, text=True)
    assert ad_hoc.returncode == 0, ad_hoc.stderr

    release = subprocess.run([str(script), str(tmp_path / "Basil.app"), "--release"], capture_output=True, text=True)
    assert release.returncode == 1
    assert "Developer ID Application" in release.stderr

    empty = tmp_path / "Empty.app"
    empty.mkdir()
    assert subprocess.run([str(script), str(empty)], capture_output=True, text=True).returncode == 1


def test_build_ffmpeg_lgpl_cross_enforces_lgpl_only():
    mod = _load_script("build/scripts/build_ffmpeg_lgpl_cross.py", "build_ffmpeg_lgpl_cross")
    for target_os in ("macos", "linux", "windows"):
        flags = mod.build_lgpl_configure_flags(target_os, Path("/tmp/ffmpeg"))
        mod.validate_lgpl_flags(flags)
        assert "--disable-gpl" in flags
        assert "--disable-nonfree" in flags
    with pytest.raises(ValueError, match="Forbidden non-LGPL"):
        mod.validate_lgpl_flags(["--disable-gpl", "--disable-nonfree", "--enable-libx264"])
