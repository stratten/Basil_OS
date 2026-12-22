"""Cross-platform local model, ASR, TTS, and OS capability introspection."""

from __future__ import annotations

from dataclasses import asdict, dataclass
import importlib.util
import platform
import sys
from typing import Any, Dict, List


def _module_available(module_name: str) -> bool:
    try:
        return importlib.util.find_spec(module_name) is not None
    except Exception:
        return False


@dataclass(frozen=True)
class PlatformCapabilities:
    platform: str
    arch: str
    supports_mlx: bool
    supports_llama_cpp: bool
    supports_onnxruntime: bool
    supports_faster_whisper: bool
    supports_kokoro_mlx: bool
    supports_kokoro_onnx: bool
    supports_applescript: bool
    supports_mac_contacts: bool
    supports_playwright_cdp: bool
    preferred_llm_backends: List[str]
    preferred_asr_backends: List[str]
    preferred_tts_backends: List[str]

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def detect_platform_capabilities(
    *,
    platform_override: str | None = None,
    arch_override: str | None = None,
) -> PlatformCapabilities:
    plat = sys.platform if platform_override is None else platform_override
    machine = (platform.machine() if arch_override is None else arch_override).lower()
    arch = "arm64" if machine in {"arm64", "aarch64"} else "x64"

    is_mac_arm64 = plat == "darwin" and arch == "arm64"
    supports_mlx = is_mac_arm64 and _module_available("mlx")
    supports_llama_cpp = _module_available("llama_cpp")
    supports_onnxruntime = _module_available("onnxruntime")
    supports_faster_whisper = _module_available("faster_whisper")
    supports_kokoro_mlx = supports_mlx
    supports_kokoro_onnx = supports_onnxruntime
    supports_applescript = plat == "darwin"
    supports_mac_contacts = plat == "darwin"
    supports_playwright_cdp = _module_available("playwright")

    preferred_llm: List[str] = []
    if is_mac_arm64:
        preferred_llm.extend(["mlx", "llama_cpp"])
    else:
        preferred_llm.append("llama_cpp")

    preferred_asr: List[str] = []
    if is_mac_arm64:
        preferred_asr.extend(["mlx_whisper", "parakeet_onnx", "faster_whisper"])
    else:
        preferred_asr.extend(["parakeet_onnx", "faster_whisper"])

    preferred_tts: List[str] = ["kokoro_mlx", "kokoro_onnx"] if is_mac_arm64 else ["kokoro_onnx"]

    return PlatformCapabilities(
        platform=plat,
        arch=arch,
        supports_mlx=supports_mlx,
        supports_llama_cpp=supports_llama_cpp,
        supports_onnxruntime=supports_onnxruntime,
        supports_faster_whisper=supports_faster_whisper,
        supports_kokoro_mlx=supports_kokoro_mlx,
        supports_kokoro_onnx=supports_kokoro_onnx,
        supports_applescript=supports_applescript,
        supports_mac_contacts=supports_mac_contacts,
        supports_playwright_cdp=supports_playwright_cdp,
        preferred_llm_backends=preferred_llm,
        preferred_asr_backends=preferred_asr,
        preferred_tts_backends=preferred_tts,
    )
