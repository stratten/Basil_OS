"""Agent tools cannot read, write, or name the substrate store (trusted devices and command ledger)."""

from __future__ import annotations

from pathlib import Path

import pytest

from api.core.config.api_settings import settings
from api.core.security.protected_runtime_paths import is_protected_runtime_path, references_protected_runtime_path


@pytest.fixture
def storage_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(settings, "STORAGE_DIR", tmp_path / "data")
    (tmp_path / "data").mkdir()
    return tmp_path / "data"


@pytest.mark.parametrize("name", ["substrate.sqlite3", "substrate.sqlite3-wal", "substrate.sqlite3-shm", "substrate.sqlite3-journal"])
def test_store_files_are_protected(storage_dir: Path, name: str) -> None:
    assert is_protected_runtime_path(storage_dir / name)
    assert is_protected_runtime_path(str(storage_dir / "." / name))
    assert is_protected_runtime_path(storage_dir / "sub" / ".." / name)


def test_symlink_to_the_store_is_protected(storage_dir: Path, tmp_path: Path) -> None:
    (storage_dir / "substrate.sqlite3").write_bytes(b"x")
    link = tmp_path / "innocent.txt"
    link.symlink_to(storage_dir / "substrate.sqlite3")
    assert is_protected_runtime_path(link)


def test_neighboring_files_are_not_protected(storage_dir: Path) -> None:
    assert not is_protected_runtime_path(storage_dir / "ios_pairing.sqlite3")
    assert not is_protected_runtime_path(storage_dir / "substrate.sqlite3.txt")
    assert not is_protected_runtime_path(storage_dir)


@pytest.mark.parametrize(
    "text",
    ["sqlite3 ~/.basil/data/substrate.sqlite3 'select 1'", "cat '$HOME/.basil/data/substrate'.sqlite3", "cp x SUBSTRATE.SQLITE3-wal", "python -c \"open('substrate.sqlite3')\""],
)
def test_commands_naming_the_store_are_refused(text: str) -> None:
    assert references_protected_runtime_path(text)


def test_existing_protection_is_unchanged(storage_dir: Path, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    assert is_protected_runtime_path(tmp_path / ".basil" / "runtime" / "backend_credentials.json")
    assert references_protected_runtime_path("cat ~/.basil/runtime/backend_credentials.json")
    assert not references_protected_runtime_path("ls ~/Documents")
