"""Chooses which compiled llama.cpp library the backend loads, before ``llama_cpp`` is imported.

On macOS the one bundled library already uses Metal, so nothing is chosen there.
On Windows and Linux a bundle carries two builds of llama.cpp: the CPU build that ``llama_cpp`` loads by default from ``llama_cpp/lib``, and a Vulkan build in ``llama_cpp/lib_vulkan``.
The Vulkan build links the system's Vulkan loader, which a machine without a graphics driver does not have, and a machine with only a software renderer (Mesa's llvmpipe, SwiftShader) has a loader but no GPU, where Vulkan is slower than the CPU build.
So the Vulkan build is chosen only when a probe, run in a child process because a driver fault must not take the backend down with it, finds a real graphics processor.
The choice is made by pointing ``LLAMA_CPP_LIB_PATH`` at the chosen folder, which is the override ``llama_cpp`` itself reads when it is imported.
"""

from __future__ import annotations

import importlib.util
import json
import logging
import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, List, Mapping, MutableMapping, Optional, Sequence

logger = logging.getLogger(__name__)

BACKEND_PREFERENCE_VARIABLE = "BASIL_LLAMA_BACKEND"
"""``auto`` (the default) probes for a GPU; ``cpu`` never uses the Vulkan build."""

LIBRARY_PATH_VARIABLE = "LLAMA_CPP_LIB_PATH"
SELECTED_BACKEND_VARIABLE = "BASIL_LLAMA_GPU_BACKEND"
SELECTED_NAME_VARIABLE = "BASIL_LLAMA_GPU_NAME"
SELECTED_MEMORY_VARIABLE = "BASIL_LLAMA_GPU_MEMORY_BYTES"
SELECTED_INTEGRATED_VARIABLE = "BASIL_LLAMA_GPU_INTEGRATED"
SELECTED_REASON_VARIABLE = "BASIL_LLAMA_VARIANT_REASON"

VULKAN_LIBRARY_FOLDER = "lib_vulkan"
PROBE_TIMEOUT_SECONDS = 30

# ggml_backend_dev_type: CPU = 0, GPU = 1, IGPU = 2, ACCEL = 3.
_DEVICE_TYPE_GPU = 1
_DEVICE_TYPE_INTEGRATED_GPU = 2

# Vulkan software rasterizers report themselves as devices. They run on the CPU, slower than llama.cpp's own CPU backend, so they are never a GPU.
_SOFTWARE_RENDERER_NAMES = ("llvmpipe", "lavapipe", "swiftshader", "softpipe")

PROBE_SOURCE = r"""
import ctypes, json, os, sys

lib_dir = sys.argv[1]
windows = sys.platform == "win32"
if windows:
    os.add_dll_directory(lib_dir)


def load(name):
    path = os.path.join(lib_dir, name + ".dll" if windows else "lib" + name + ".so")
    return ctypes.CDLL(path) if os.path.exists(path) else None


libraries = [library for library in (load("llama"), load("ggml"), load("ggml-base")) if library is not None]
if not libraries:
    raise SystemExit("no llama.cpp library in " + lib_dir)


def function(name, result, arguments):
    for library in libraries:
        try:
            found = getattr(library, name)
        except AttributeError:
            continue
        found.restype = result
        found.argtypes = arguments
        return found
    raise SystemExit("missing " + name)


count = function("ggml_backend_dev_count", ctypes.c_size_t, [])()
get = function("ggml_backend_dev_get", ctypes.c_void_p, [ctypes.c_size_t])
name_of = function("ggml_backend_dev_name", ctypes.c_char_p, [ctypes.c_void_p])
description_of = function("ggml_backend_dev_description", ctypes.c_char_p, [ctypes.c_void_p])
type_of = function("ggml_backend_dev_type", ctypes.c_int, [ctypes.c_void_p])
memory_of = function("ggml_backend_dev_memory", None, [ctypes.c_void_p, ctypes.POINTER(ctypes.c_size_t), ctypes.POINTER(ctypes.c_size_t)])

devices = []
for index in range(count):
    device = get(index)
    free = ctypes.c_size_t(0)
    total = ctypes.c_size_t(0)
    memory_of(device, ctypes.byref(free), ctypes.byref(total))
    devices.append({
        "name": (name_of(device) or b"").decode("utf-8", "replace"),
        "description": (description_of(device) or b"").decode("utf-8", "replace"),
        "type": int(type_of(device)),
        "free_bytes": int(free.value),
        "total_bytes": int(total.value),
    })
print(json.dumps({"devices": devices}))
"""


@dataclass(frozen=True)
class GpuDevice:
    """One graphics processor the Vulkan build can offload to."""

    name: str
    description: str
    memory_bytes: int
    integrated: bool


@dataclass(frozen=True)
class LlamaCppVariantChoice:
    """Which library the backend will load and why."""

    backend: str
    library_folder: Optional[Path]
    device: Optional[GpuDevice]
    reason: str


ProbeRunner = Callable[[Path], Optional[Dict[str, Any]]]


def _installed_package_folder() -> Optional[Path]:
    """The folder of the installed ``llama_cpp`` package, found without importing it."""

    spec = importlib.util.find_spec("llama_cpp")
    locations = list(spec.submodule_search_locations or []) if spec else []
    return Path(locations[0]) if locations else None


def run_vulkan_probe(library_folder: Path) -> Optional[Dict[str, Any]]:
    """Ask the Vulkan build which devices it sees, in a child process. Returns ``None`` when the probe fails, hangs, or prints something unreadable."""

    try:
        completed = subprocess.run(
            [sys.executable, "-c", PROBE_SOURCE, str(library_folder)],
            capture_output=True,
            text=True,
            timeout=PROBE_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as error:
        logger.warning("The Vulkan probe could not run: %s", error)
        return None
    if completed.returncode != 0:
        logger.info("The Vulkan probe failed (exit %s), so the CPU build is used: %s", completed.returncode, completed.stderr.strip()[-400:])
        return None
    try:
        parsed = json.loads(completed.stdout.strip().splitlines()[-1])
    except (IndexError, ValueError):
        logger.warning("The Vulkan probe printed nothing readable, so the CPU build is used.")
        return None
    return parsed if isinstance(parsed, dict) else None


def real_gpu_devices(probe: Mapping[str, Any]) -> List[GpuDevice]:
    """The probe's devices that are real graphics processors: GPU-class Vulkan devices that are not software renderers and report memory."""

    devices: List[GpuDevice] = []
    for entry in probe.get("devices") or []:
        if not isinstance(entry, dict):
            continue
        device_type = entry.get("type")
        if device_type not in (_DEVICE_TYPE_GPU, _DEVICE_TYPE_INTEGRATED_GPU):
            continue
        name = str(entry.get("name") or "")
        description = str(entry.get("description") or "")
        if not name.lower().startswith("vulkan"):
            continue
        if any(marker in description.lower() for marker in _SOFTWARE_RENDERER_NAMES):
            continue
        memory = int(entry.get("total_bytes") or 0)
        if memory <= 0:
            continue
        devices.append(GpuDevice(name=name, description=description, memory_bytes=memory, integrated=device_type == _DEVICE_TYPE_INTEGRATED_GPU))
    return devices


def best_gpu(devices: Sequence[GpuDevice]) -> Optional[GpuDevice]:
    """A discrete GPU beats an integrated one, and more memory beats less."""

    if not devices:
        return None
    return max(devices, key=lambda device: (not device.integrated, device.memory_bytes))


def choose_llama_cpp_variant(
    *,
    environment: Mapping[str, str],
    platform: str,
    package_folder: Optional[Path],
    probe: ProbeRunner = run_vulkan_probe,
) -> LlamaCppVariantChoice:
    """Decide the library without changing anything."""

    if platform == "darwin":
        return LlamaCppVariantChoice("native", None, None, "macOS uses the bundled Metal build")
    if environment.get(LIBRARY_PATH_VARIABLE):
        return LlamaCppVariantChoice("unmanaged", Path(environment[LIBRARY_PATH_VARIABLE]), None, f"{LIBRARY_PATH_VARIABLE} is already set")
    if environment.get(BACKEND_PREFERENCE_VARIABLE, "auto").strip().lower() == "cpu":
        return LlamaCppVariantChoice("cpu", None, None, f"{BACKEND_PREFERENCE_VARIABLE}=cpu")
    vulkan_folder = package_folder / VULKAN_LIBRARY_FOLDER if package_folder else None
    if vulkan_folder is None or not vulkan_folder.is_dir():
        return LlamaCppVariantChoice("cpu", None, None, "this bundle has no Vulkan build")
    probed = probe(vulkan_folder)
    if probed is None:
        return LlamaCppVariantChoice("cpu", None, None, "the Vulkan build could not be probed")
    device = best_gpu(real_gpu_devices(probed))
    if device is None:
        return LlamaCppVariantChoice("cpu", None, None, "no graphics processor was found, only software renderers or none at all")
    return LlamaCppVariantChoice("vulkan", vulkan_folder, device, f"using {device.description or device.name}")


def apply_llama_cpp_variant(environment: Optional[MutableMapping[str, str]] = None, platform: Optional[str] = None, package_folder: Optional[Path] = None, probe: ProbeRunner = run_vulkan_probe) -> LlamaCppVariantChoice:
    """Choose the library and record the choice in ``environment`` so ``llama_cpp`` and the hardware profile both see it. Call before anything imports ``llama_cpp``."""

    target = os.environ if environment is None else environment
    choice = choose_llama_cpp_variant(
        environment=target,
        platform=sys.platform if platform is None else platform,
        package_folder=_installed_package_folder() if package_folder is None else package_folder,
        probe=probe,
    )
    for variable in (SELECTED_BACKEND_VARIABLE, SELECTED_NAME_VARIABLE, SELECTED_MEMORY_VARIABLE, SELECTED_INTEGRATED_VARIABLE):
        target.pop(variable, None)
    # The choice is made before logging is configured, so the decision travels in the environment and the hardware profile logs it once logging exists.
    target[SELECTED_REASON_VARIABLE] = f"{choice.backend}: {choice.reason}"
    if choice.backend == "vulkan" and choice.library_folder is not None and choice.device is not None:
        target[LIBRARY_PATH_VARIABLE] = str(choice.library_folder)
        target[SELECTED_BACKEND_VARIABLE] = "vulkan"
        target[SELECTED_NAME_VARIABLE] = choice.device.description or choice.device.name
        target[SELECTED_MEMORY_VARIABLE] = str(choice.device.memory_bytes)
        target[SELECTED_INTEGRATED_VARIABLE] = "1" if choice.device.integrated else "0"
    logger.info("llama.cpp build: %s (%s)", choice.backend, choice.reason)
    return choice


def variant_summary_from_environment(environment: Optional[Mapping[str, str]] = None) -> Optional[str]:
    """``"<backend>: <reason>"`` for the build ``apply_llama_cpp_variant`` chose, or ``None`` before it has run."""

    source = os.environ if environment is None else environment
    return source.get(SELECTED_REASON_VARIABLE) or None


def selected_gpu_from_environment(environment: Optional[Mapping[str, str]] = None) -> Optional[GpuDevice]:
    """The graphics processor ``apply_llama_cpp_variant`` chose, or ``None`` when the CPU build is in use."""

    source = os.environ if environment is None else environment
    if source.get(SELECTED_BACKEND_VARIABLE) != "vulkan":
        return None
    try:
        memory = int(source.get(SELECTED_MEMORY_VARIABLE, "0"))
    except ValueError:
        return None
    if memory <= 0:
        return None
    name = source.get(SELECTED_NAME_VARIABLE, "GPU")
    return GpuDevice(name=name, description=name, memory_bytes=memory, integrated=source.get(SELECTED_INTEGRATED_VARIABLE) == "1")
