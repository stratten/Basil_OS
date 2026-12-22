"""The exact files that make up the voice pack, pinned by revision, size, and SHA-256."""

from __future__ import annotations

from dataclasses import dataclass

KOKORO_REPO = "mlx-community/Kokoro-82M-bf16"
KOKORO_REVISION = "a71e4d38b236d968966a2002c4c895dbd12b1c3c"
SPEAKER_REPO = "Wespeaker/wespeaker-voxceleb-resnet34-LM"
SPEAKER_REVISION = "f0c48c298fd835726c27956a5d617bad7115627e"

DEFAULT_VOICE = "af_heart"
ALLOWED_VOICES: tuple[str, ...] = (
    "af_heart",
    "af_bella",
    "af_nicole",
    "af_sky",
    "am_michael",
    "am_adam",
    "bf_emma",
    "bm_george",
)
BRITISH_VOICE_PREFIX = "b"


@dataclass(frozen=True)
class PackFile:
    repo_id: str
    revision: str
    remote_path: str
    local_relative_path: str
    size: int
    sha256: str


_VOICE_HASHES: dict[str, str] = {
    "af_heart": "2c1c733b0e6576c810e268d3e440c21dea4e0f0131a3ba4cfc98d7fe6136d094",
    "af_bella": "112d310468cbb3cf23404d3d0b50ad3adf017b87bf38bf9edd15f4ad572df6a3",
    "af_nicole": "574656386022c81a029e9a72558191925f44c3de2dad2fa2e45751938557d062",
    "af_sky": "957af332330db8e9bd7f9dc449475a946cb0d7d689afef64b91007bbbf20eaa0",
    "am_michael": "3940147ded35deba0bb52e8132f89b719298e0520258c34584358aa5a24da2ea",
    "am_adam": "a4f60a3b9c20353c2604a17485ba53260502a758681a84d41e8af53cc559d929",
    "bf_emma": "8878a75a6661305849eeb1d6293a7177250193616e161b4c3100636434dfe69f",
    "bm_george": "a3d9b8995cbbe5536f954b6be2a0f1f312f077118ba0d4d2178fc41dc8306672",
}
_VOICE_SIZE = 522320

PACK_FILES: tuple[PackFile, ...] = (
    PackFile(
        KOKORO_REPO, KOKORO_REVISION, "config.json", "kokoro/config.json", 2351,
        "5abb01e2403b072bf03d04fde160443e209d7a0dad49a423be15196b9b43c17f",
    ),
    PackFile(
        KOKORO_REPO, KOKORO_REVISION, "kokoro-v1_0.safetensors", "kokoro/kokoro-v1_0.safetensors", 327115152,
        "4e9ecdf03b8b6cf906070390237feda473dc13327cb8d56a43deaa374c02acd8",
    ),
    *(
        PackFile(
            KOKORO_REPO, KOKORO_REVISION, f"voices/{name}.safetensors", f"kokoro/voices/{name}.safetensors",
            _VOICE_SIZE, _VOICE_HASHES[name],
        )
        for name in ALLOWED_VOICES
    ),
    PackFile(
        SPEAKER_REPO, SPEAKER_REVISION, "voxceleb_resnet34_LM.onnx", "speaker/voxceleb_resnet34_LM.onnx", 26530309,
        "7bb2f06e9df17cdf1ef14ee8a15ab08ed28e8d0ef5054ee135741560df2ec068",
    ),
)

PACK_TOTAL_BYTES = sum(item.size for item in PACK_FILES)

# Cross-platform ONNX Runtime Kokoro voice pack for Windows, Linux, and Intel Macs.
ONNX_KOKORO_REPO = "onnx-community/Kokoro-82M-v1.0-ONNX"
ONNX_KOKORO_REVISION = "main"
_ONNX_MODEL_SIZE = 325_532_387
_ONNX_VOICE_SIZE = 522_368

ONNX_PACK_FILES: tuple[PackFile, ...] = (
    PackFile(
        ONNX_KOKORO_REPO,
        ONNX_KOKORO_REVISION,
        "onnx/model.onnx",
        "kokoro/kokoro-v1_0.onnx",
        _ONNX_MODEL_SIZE,
        "",
    ),
    *(
        PackFile(
            ONNX_KOKORO_REPO,
            ONNX_KOKORO_REVISION,
            f"voices/{name}.bin",
            f"kokoro/voices/{name}.npy",
            _ONNX_VOICE_SIZE,
            "",
        )
        for name in ALLOWED_VOICES
    ),
    PackFile(
        SPEAKER_REPO,
        SPEAKER_REVISION,
        "voxceleb_resnet34_LM.onnx",
        "speaker/voxceleb_resnet34_LM.onnx",
        26530309,
        "7bb2f06e9df17cdf1ef14ee8a15ab08ed28e8d0ef5054ee135741560df2ec068",
    ),
)

ONNX_PACK_TOTAL_BYTES = sum(item.size for item in ONNX_PACK_FILES)


def get_active_pack_files(
    *,
    platform_name: str | None = None,
    machine: str | None = None,
) -> tuple[PackFile, ...]:
    """Return MLX pack files on Apple Silicon macOS and ONNX pack files on all other platforms."""
    import platform as _platform
    import sys as _sys

    plat = _sys.platform if platform_name is None else platform_name
    arch = (_platform.machine() if machine is None else machine).lower()
    if plat == "darwin" and arch in ("arm64", "aarch64"):
        return PACK_FILES
    return ONNX_PACK_FILES


def get_active_pack_total_bytes(
    *,
    platform_name: str | None = None,
    machine: str | None = None,
) -> int:
    return sum(item.size for item in get_active_pack_files(platform_name=platform_name, machine=machine))
