import ast
import importlib
import importlib.util
import sys
from pathlib import Path

import pytest


def _vendor_directory() -> Path:
    spec = importlib.util.find_spec("api.vendor.mlx_kokoro")
    assert spec is not None and spec.submodule_search_locations, "the vendored mlx_kokoro package is missing"
    return Path(list(spec.submodule_search_locations)[0])


def test_the_vendored_directory_has_the_expected_files_and_provenance():
    directory = _vendor_directory()
    names = {item.name for item in directory.iterdir() if item.is_file()}
    assert {"__init__.py", "LICENSE", "UPSTREAM.txt", "base.py", "dsp.py", "interpolate.py", "istftnet.py", "kokoro.py", "modules.py"} <= names
    upstream = (directory / "UPSTREAM.txt").read_text(encoding="utf-8")
    assert "0.6.8" in upstream
    assert "MIT" in (directory / "LICENSE").read_text(encoding="utf-8")


def test_the_vendored_code_never_imports_espeak_or_the_upstream_pipeline():
    directory = _vendor_directory()
    for source in directory.glob("*.py"):
        tree = ast.parse(source.read_text(encoding="utf-8"))
        imported: list[str] = []
        defined: list[str] = []
        names: list[str] = []
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported.extend(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                imported.append(node.module or "")
                imported.extend(alias.name for alias in node.names)
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                defined.append(node.name)
            elif isinstance(node, ast.Name):
                names.append(node.id)
        assert not any("espeak" in item.lower() for item in imported), source.name
        assert not any(item == "mlx_audio" or item.startswith("mlx_audio.") for item in imported), source.name
        assert "_get_pipeline" not in defined and "KokoroPipeline" not in names, source.name


def test_importing_the_vendored_model_does_not_pull_in_espeak_or_mlx_audio():
    pytest.importorskip("mlx.core")
    importlib.import_module("api.vendor.mlx_kokoro.kokoro")
    assert "misaki.espeak" not in sys.modules
    assert not any(name == "mlx_audio" or name.startswith("mlx_audio.") for name in sys.modules)
