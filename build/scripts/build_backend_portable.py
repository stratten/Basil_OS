#!/usr/bin/env python3
"""Build the Python backend bundle that the Electron host ships on Linux and Windows.

The bundle has the same layout the macOS build produces (`build_backend.sh`): a relocatable CPython in `python/`, the backend source in `src/`, FFmpeg in `bin/` with its shared libraries in `dependencies/libs/`, and the wake-word models in `wake_word_models/`. It must be built on the operating system and architecture it targets, because pip installs compiled wheels into the bundled interpreter.

The llama.cpp library is built twice. `llama_cpp/lib` holds the CPU build and `llama_cpp/lib_vulkan` the Vulkan build; the backend probes the graphics hardware at startup and loads the Vulkan one only when a real GPU is present (see `llama_cpp_variant.py`).

    python3 build/scripts/build_backend_portable.py --target linux-arm64 --output build/outputs/linux-arm64/backend

Linux builds FFmpeg from pinned LGPL source unless `BASIL_FFMPEG_PREFIX` names a finished build. Windows requires `BASIL_FFMPEG_PREFIX`, because the Windows FFmpeg is built by the release workflow's MSYS2 step. Tesseract is a system package on Linux and is staged separately on Windows.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import os
import platform
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zipfile
from pathlib import Path
from typing import Mapping, Optional, Sequence

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = REPO_ROOT / "build" / "scripts"
BACKEND_SOURCE = REPO_ROOT / "backend" / "src"

TARGET_DETAILS = {
    "linux-x64": ("linux", "x86_64"),
    "linux-arm64": ("linux", "arm64"),
    "win-x64": ("windows", "x86_64"),
    "win-arm64": ("windows", "arm64"),
}
HOST_MACHINES = {"x86_64": "x86_64", "amd64": "x86_64", "aarch64": "arm64", "arm64": "arm64"}
SOURCE_EXCLUDES = ("__pycache__", "*.pyc", "build", "dist", ".pytest_cache", "*.egg-info", ".git", ".vscode", ".idea", "*.log", "server_port", ".server_port", "tests")
CPU_TORCH_INDEX = "https://download.pytorch.org/whl/cpu"
TORCH_PACKAGES = ("torch", "torchaudio", "torchvision")


def load_script(name: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def host_target() -> Optional[str]:
    system = {"linux": "linux", "win32": "win"}.get(sys.platform)
    machine = HOST_MACHINES.get(platform.machine().lower())
    return f"{system}-{'x64' if machine == 'x86_64' else machine}" if system and machine else None


def run(command: Sequence[str], environment: Optional[Mapping[str, str]] = None, cwd: Optional[Path] = None) -> None:
    print("+", " ".join(str(part) for part in command), flush=True)
    subprocess.run([str(part) for part in command], check=True, env={**os.environ, **(environment or {})}, cwd=cwd)


class Layout:
    """Where the pieces of one bundle live, which differs between Linux and Windows."""

    def __init__(self, bundle: Path, operating_system: str):
        self.bundle = bundle
        self.windows = operating_system == "windows"
        self.python_home = bundle / "python"
        self.interpreter = self.python_home / ("python.exe" if self.windows else "bin/python3")
        self.site_packages = self.python_home / ("Lib/site-packages" if self.windows else "lib/python3.11/site-packages")
        self.libs = bundle / "dependencies" / "libs"
        self.bin = bundle / "bin"
        self.llama_lib = self.site_packages / "llama_cpp" / "lib"
        self.llama_vulkan = self.site_packages / "llama_cpp" / "lib_vulkan"


def install_python_runtime(layout: Layout, target: str) -> None:
    with tempfile.TemporaryDirectory() as scratch:
        run([sys.executable, SCRIPTS / "prepare_relocatable_python.py", "--target", target, "--output-dir", scratch])
        shutil.move(str(Path(scratch) / "python"), str(layout.python_home))


def install_requirements(layout: Layout, operating_system: str, machine: str, target: str) -> None:
    requirements = layout.bundle / "requirements.txt"
    exclusions = ["--exclude", "llama-cpp-python"]
    cpu_torch = target == "linux-x64"
    if cpu_torch:
        # PyPI's Linux x86-64 torch is the CUDA build, which will not import without gigabytes of NVIDIA libraries.
        exclusions += ["--exclude-prefix", "nvidia-", "--exclude", "triton"] + [part for name in TORCH_PACKAGES for part in ("--exclude", name)]
    run([sys.executable, SCRIPTS / "export_locked_requirements.py", "--platform", operating_system, "--machine", machine, *exclusions, "--output", requirements])
    pip = [layout.interpreter, "-m", "pip", "install", "--no-cache-dir"]
    if cpu_torch:
        locked = load_script("locked_package_version")
        versions = [f"{name}=={locked.locked_version(REPO_ROOT / 'poetry.lock', name)}" for name in TORCH_PACKAGES]
        run([*pip, "--index-url", CPU_TORCH_INDEX, "--no-deps", *versions])
    run([*pip, "-r", requirements])


def llama_cmake_arguments(machine: str, vulkan: bool) -> str:
    # A portable build: native tuning would make the library crash on any CPU older than the one that built it.
    arguments = ["-DGGML_NATIVE=OFF", f"-DGGML_VULKAN={'ON' if vulkan else 'OFF'}"]
    if machine == "x86_64":
        arguments += ["-DGGML_AVX2=ON", "-DGGML_FMA=ON", "-DGGML_F16C=ON"]
    return " ".join(arguments)


def collapse_duplicate_libraries(folder: Path) -> None:
    """Replace `libX.so.0` and `libX.so.0.1.2` with links to `libX.so`.

    A wheel cannot hold symbolic links, so the build's `libX.so -> libX.so.0 -> libX.so.0.1.2` chain arrives as three full copies of every library. The loader still needs each name, because the libraries ask for one another by their versioned names.
    """
    for library in sorted(folder.glob("lib*.so")):
        for copy in folder.glob(f"{library.name}.*"):
            if copy.is_file() and not copy.is_symlink() and copy.stat().st_size == library.stat().st_size and copy.read_bytes() == library.read_bytes():
                copy.unlink()
                copy.symlink_to(library.name)


def install_llama_cpp(layout: Layout, machine: str) -> None:
    version = load_script("locked_package_version").locked_version(REPO_ROOT / "poetry.lock", "llama-cpp-python")
    package = f"llama-cpp-python=={version}"
    cpu_arguments = os.environ.get("BASIL_LLAMA_CMAKE_ARGS") or llama_cmake_arguments(machine, vulkan=False)
    vulkan_arguments = os.environ.get("BASIL_LLAMA_VULKAN_CMAKE_ARGS") or llama_cmake_arguments(machine, vulkan=True)
    run([layout.interpreter, "-m", "pip", "install", "--no-cache-dir", "--no-deps", "--force-reinstall", package], {"CMAKE_ARGS": cpu_arguments})
    with tempfile.TemporaryDirectory() as wheels:
        run([layout.interpreter, "-m", "pip", "wheel", "--no-cache-dir", "--no-deps", package, "-w", wheels], {"CMAKE_ARGS": vulkan_arguments})
        wheel = next(Path(wheels).glob("llama_cpp_python-*.whl"))
        with zipfile.ZipFile(wheel) as archive:
            library_members = [name for name in archive.namelist() if name.startswith("llama_cpp/lib/") and not name.endswith("/")]
            if not library_members:
                raise RuntimeError(f"The Vulkan wheel {wheel.name} has no llama_cpp/lib files")
            layout.llama_vulkan.mkdir(parents=True, exist_ok=True)
            for member in library_members:
                (layout.llama_vulkan / Path(member).name).write_bytes(archive.read(member))
    # The source build also installs llama.cpp's libraries into site-packages/lib, which llama_cpp never loads.
    shutil.rmtree(layout.site_packages / "lib", ignore_errors=True)
    if not layout.windows:
        collapse_duplicate_libraries(layout.llama_lib)
        collapse_duplicate_libraries(layout.llama_vulkan)


def copy_backend_source(layout: Layout) -> None:
    destination = layout.bundle / "src"
    shutil.copytree(BACKEND_SOURCE, destination, ignore=shutil.ignore_patterns(*SOURCE_EXCLUDES))


def bundle_wake_word_models(layout: Layout) -> None:
    models = layout.bundle / "wake_word_models"
    models.mkdir(parents=True, exist_ok=True)
    custom = BACKEND_SOURCE / "api" / "vendor" / "models" / "wake_word"
    for model in custom.glob("*.onnx") if custom.is_dir() else []:
        shutil.copy2(model, models / model.name)
    download = "from openwakeword.utils import download_models; import sys; download_models(model_names=['hey_jarvis'], target_directory=sys.argv[1])"
    run([layout.interpreter, "-c", download, models])
    support = layout.site_packages / "openwakeword" / "resources" / "models"
    support.mkdir(parents=True, exist_ok=True)
    for name in ("melspectrogram.onnx", "embedding_model.onnx", "silero_vad.onnx"):
        if (models / name).exists():
            shutil.copy2(models / name, support / name)


def build_linux_ffmpeg(prefix: Path, machine: str) -> None:
    """Configure, compile, and install the pinned FFmpeg with the repository's LGPL-only flags."""
    cross = load_script("build_ffmpeg_lgpl_cross")
    with tempfile.TemporaryDirectory() as scratch:
        archive = Path(scratch) / "ffmpeg.tar.xz"
        urllib.request.urlretrieve(cross.FFMPEG_SOURCE_URL, archive)
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        if digest != cross.FFMPEG_SOURCE_SHA256:
            raise RuntimeError(f"The FFmpeg source archive has SHA-256 {digest}, not the pinned {cross.FFMPEG_SOURCE_SHA256}")
        with tarfile.open(archive) as tar:
            tar.extractall(scratch, filter="data")
        source = next(Path(scratch).glob("ffmpeg-*"))
        flags = cross.build_lgpl_configure_flags("linux", prefix)
        cross.validate_lgpl_flags(flags)
        if machine == "x86_64" and not (shutil.which("nasm") or shutil.which("yasm")):
            flags.append("--disable-x86asm")
        run(["./configure", *flags], cwd=source)
        run(["make", f"-j{os.cpu_count() or 2}"], cwd=source)
        run(["make", "install"], cwd=source)


def stage_linux_ffmpeg(layout: Layout, machine: str) -> None:
    configured = os.environ.get("BASIL_FFMPEG_PREFIX", "").strip()
    with tempfile.TemporaryDirectory() as scratch:
        prefix = Path(configured) if configured else Path(scratch) / "ffmpeg"
        if not (prefix / "bin" / "ffmpeg").exists():
            build_linux_ffmpeg(prefix, machine)
        layout.bin.mkdir(parents=True, exist_ok=True)
        layout.libs.mkdir(parents=True, exist_ok=True)
        for program in ("ffmpeg", "ffprobe"):
            shutil.copy2(prefix / "bin" / program, layout.bin / program)
        for library in (prefix / "lib").glob("lib*.so*"):
            shutil.copy2(library, layout.libs / library.name, follow_symlinks=False)
    patchelf = shutil.which("patchelf")
    if patchelf is None:
        raise RuntimeError("patchelf is required to make the bundled FFmpeg find its libraries (apt install patchelf)")
    for program in ("ffmpeg", "ffprobe"):
        run([patchelf, "--set-rpath", "$ORIGIN/../dependencies/libs", layout.bin / program])
    for library in layout.libs.glob("lib*.so*"):
        if not library.is_symlink():
            run([patchelf, "--set-rpath", "$ORIGIN", library])


def stage_windows_ffmpeg(layout: Layout) -> None:
    configured = os.environ.get("BASIL_FFMPEG_PREFIX", "").strip()
    if not configured or not (Path(configured) / "bin" / "ffmpeg.exe").exists():
        raise RuntimeError("Windows bundles need BASIL_FFMPEG_PREFIX to name a finished FFmpeg build whose bin folder holds ffmpeg.exe")
    layout.bin.mkdir(parents=True, exist_ok=True)
    for file in (Path(configured) / "bin").iterdir():
        if file.suffix.lower() in {".exe", ".dll"}:
            shutil.copy2(file, layout.bin / file.name)


def elf_files(folder: Path):
    for path in folder.rglob("*"):
        if path.is_file() and not path.is_symlink():
            with path.open("rb") as handle:
                if handle.read(4) == b"\x7fELF":
                    yield path


def verify_linux_bundle(layout: Layout) -> list[str]:
    """Every program and library the bundle ships must find its libraries in the bundle or in the system's base set."""
    problems: list[str] = []
    for folder in (layout.bin, layout.libs, layout.llama_lib, layout.llama_vulkan):
        if not folder.is_dir():
            problems.append(f"missing folder {folder}")
            continue
        for path in elf_files(folder):
            output = subprocess.run(["ldd", str(path)], capture_output=True, text=True).stdout
            for line in output.splitlines():
                if "not found" in line:
                    library = line.split("=>")[0].strip()
                    # The Vulkan loader is a system library the Vulkan build asks for; without it the backend falls back to the CPU build.
                    if library.startswith("libvulkan.so") and folder == layout.llama_vulkan:
                        continue
                    problems.append(f"{path.relative_to(layout.bundle)} needs {library}")
    return problems


def verify_bundle(layout: Layout) -> list[str]:
    problems = [f"missing {relative}" for relative in ("src/api/main.py", "wake_word_models") if not (layout.bundle / relative).exists()]
    if not layout.interpreter.exists():
        problems.append(f"missing {layout.interpreter.relative_to(layout.bundle)}")
    if not layout.llama_vulkan.is_dir() or not any(layout.llama_vulkan.iterdir()):
        problems.append("the Vulkan llama.cpp build is missing")
    ffmpeg = layout.bin / ("ffmpeg.exe" if layout.windows else "ffmpeg")
    if not ffmpeg.exists():
        problems.append(f"missing {ffmpeg.relative_to(layout.bundle)}")
    return problems + ([] if layout.windows else verify_linux_bundle(layout))


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Build the Linux or Windows backend bundle for the Electron host.")
    parser.add_argument("--target", required=True, choices=sorted(TARGET_DETAILS))
    parser.add_argument("--output", required=True, type=Path, help="The backend folder to create (it is replaced if present).")
    arguments = parser.parse_args(argv)

    if host_target() != arguments.target:
        print(f"Build {arguments.target} on a {arguments.target} machine; this host is {host_target()}. pip installs compiled wheels into the bundled interpreter, so it cannot be cross-built.", file=sys.stderr)
        return 69
    operating_system, machine = TARGET_DETAILS[arguments.target]
    # Files written by pip and the copies below take their modes from the umask, and a package installed by root for another user must be readable by that user whatever the operator's umask was.
    os.umask(0o022)
    if operating_system == "linux" and shutil.which("clang") is None:
        # The standalone Python records clang as its compiler, so a package built from source (evdev, for one) fails on a machine that only has gcc.
        os.environ.setdefault("CC", "gcc")
        os.environ.setdefault("CXX", "g++")
    if operating_system == "windows":
        # pip unpacks llama.cpp's source into the temporary folder, and some of its paths are over 200 characters deep, so under the default C:\Users\<name>\AppData\Local\Temp it passes Windows' 260-character limit and the install stops with "No such file or directory". A short temporary folder keeps those paths well inside the limit whether or not the machine has long paths enabled.
        short_temp = Path(os.environ.get("BASIL_BUILD_TEMP") or Path(os.environ.get("SystemDrive", "C:") + "\\") / "bt")
        short_temp.mkdir(parents=True, exist_ok=True)
        os.environ["TEMP"] = os.environ["TMP"] = str(short_temp)
    bundle = arguments.output.resolve()
    if bundle.exists():
        shutil.rmtree(bundle)
    bundle.mkdir(parents=True)
    layout = Layout(bundle, operating_system)

    install_python_runtime(layout, arguments.target)
    install_requirements(layout, operating_system, machine, arguments.target)
    install_llama_cpp(layout, machine)
    copy_backend_source(layout)
    bundle_wake_word_models(layout)
    if layout.windows:
        stage_windows_ffmpeg(layout)
    else:
        stage_linux_ffmpeg(layout, machine)
    problems = verify_bundle(layout)
    if problems:
        print("The backend bundle is not self-contained:", *problems, sep="\n  ", file=sys.stderr)
        return 1
    print(f"Backend bundle ready: {bundle}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
