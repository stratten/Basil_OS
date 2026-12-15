"""Tests for final-only exact-NumPy indexer behavior."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pytest

from api.core.knowledge.sqlite.schema import get_schema_statements
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.schema_management.fts.tables import (
    ensure_fts_tables,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.schema_management.core_migrations import (
    migrate_retrieval_tables,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.schema_management.zettel_migrations import (
    migrate_zettel_backreference,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.retrieval.repository import (
    RetrievalRepository,
)
from api.services.retrieval.contracts import RetrievalDocument
from api.services.retrieval.indexer import RetrievalIndexer, DEFAULT_EMBEDDING_MODEL
from api.services.retrieval.numpy_vector_sidecar import NumpyVectorSidecar
from api.services.retrieval.registry import build_default_retrieval_registry
from api.services.zettel import store
from api.services.zettel.sources.base import ZettelDraft


def apply_zettel_schema(connection: sqlite3.Connection) -> None:
    for statement in get_schema_statements():
        connection.execute(statement)
    migrate_zettel_backreference(connection)


@pytest.fixture()
def db_path(tmp_path: Path) -> str:
    path = tmp_path / "retrieval.db"
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    apply_zettel_schema(conn)
    migrate_retrieval_tables(conn)
    ensure_fts_tables(conn)
    conn.commit()
    conn.close()
    return str(path)


def _insert_final(conn, source_id: str, narrative: str) -> None:
    draft = ZettelDraft(
        source_kind="transcription",
        source_id=source_id,
        event_type="transcription",
        occurred_at="2026-07-24T10:00:00+00:00",
        title=f"Title {source_id}",
        summary=f"Summary {source_id}",
    )
    store.insert_card(conn, draft)
    store.write_narrative(
        conn,
        f"transcription:{source_id}",
        narrative=narrative,
        model="m",
        is_open=False,
        open_note=None,
    )


def _fake_manager(monkeypatch, dimension: int = 4):
    manager = MagicMock()
    model = MagicMock()

    def _encode(texts, **kwargs):
        count = len(texts)
        return np.ones((count, dimension), dtype=np.float32)

    model.encode.side_effect = _encode
    manager.get.return_value = model
    monkeypatch.setattr(
        "api.services.retrieval.indexer.get_global_embedding_manager",
        lambda: manager,
    )
    return manager


def test_rebuild_if_stale_skips_current_generation(db_path, monkeypatch):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _insert_final(conn, "one", "First narrative.")
    conn.commit()
    conn.close()

    _fake_manager(monkeypatch)
    published = {"count": 0}

    class FakeSidecar:
        def __init__(self, *args, **kwargs):
            pass

        def snapshot_current_manifest(self):
            return None

        def publish(self, generation_id, vectors, dimension, count):
            assert vectors.dtype == np.float32
            assert vectors.shape == (count, dimension)
            published["count"] += 1

        def load(self, generation_id, dimension, count):
            return np.ones((count, dimension), dtype=np.float32)

        def restore_current_manifest(self, manifest):
            pass

        def remove_current_generation(self):
            pass

        def remove_legacy_faiss_generations(self):
            pass

    monkeypatch.setattr("api.services.retrieval.indexer.NumpyVectorSidecar", FakeSidecar)
    indexer = RetrievalIndexer(db_path, build_default_retrieval_registry())

    first = indexer.rebuild_if_stale()
    second = indexer.rebuild_if_stale()

    assert first["rebuilt"] is True
    assert second["rebuilt"] is False
    assert second["reason"] == "current"
    assert published["count"] == 1


def test_rebuild_after_narrative_change(db_path, monkeypatch):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _insert_final(conn, "one", "First narrative.")
    conn.commit()
    conn.close()

    _fake_manager(monkeypatch)
    published = {"count": 0}

    class FakeSidecar:
        def __init__(self, *args, **kwargs):
            pass

        def snapshot_current_manifest(self):
            return None

        def publish(self, generation_id, vectors, dimension, count):
            assert vectors.dtype == np.float32
            assert vectors.shape == (count, dimension)
            published["count"] += 1

        def restore_current_manifest(self, manifest):
            pass

        def remove_current_generation(self):
            pass

        def remove_legacy_faiss_generations(self):
            pass

    monkeypatch.setattr("api.services.retrieval.indexer.NumpyVectorSidecar", FakeSidecar)
    indexer = RetrievalIndexer(db_path, build_default_retrieval_registry())
    indexer.rebuild_if_stale()

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    store.write_narrative(
        conn,
        "transcription:one",
        narrative="Updated narrative.",
        model="m",
        is_open=False,
        open_note=None,
    )
    conn.commit()
    conn.close()

    result = indexer.rebuild_if_stale()
    assert result["rebuilt"] is True
    assert published["count"] == 2


def test_legacy_faiss_manifest_forces_numpy_generation_rebuild(db_path, monkeypatch):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _insert_final(conn, "one", "First narrative.")
    conn.commit()
    conn.close()

    _fake_manager(monkeypatch)
    indexer = RetrievalIndexer(db_path, build_default_retrieval_registry())
    first = indexer.rebuild_if_stale()
    sidecar = NumpyVectorSidecar(db_path, DEFAULT_EMBEDDING_MODEL)
    sidecar.manifest_path.write_text(
        json.dumps(
            {
                "generation_id": first["generation_id"],
                "model": DEFAULT_EMBEDDING_MODEL,
                "dimension": first["dimension"],
                "document_count": first["document_count"],
                "index_file": "legacy.faiss",
            }
        )
    )
    (sidecar.root / "legacy.faiss").write_bytes(b"legacy")

    rebuilt = indexer.rebuild_if_stale()

    assert rebuilt["rebuilt"] is True
    assert sidecar.load(
        rebuilt["generation_id"],
        rebuilt["dimension"],
        rebuilt["document_count"],
    ) is not None
    assert not (sidecar.root / "legacy.faiss").exists()


def test_empty_corpus_publishes_zero_generation(db_path, monkeypatch):
    _fake_manager(monkeypatch)
    removed = {"current": False, "legacy": False}

    class FakeSidecar:
        def __init__(self, *args, **kwargs):
            pass

        def snapshot_current_manifest(self):
            return None

        def publish(self, *args, **kwargs):
            raise AssertionError("publish should not be called for empty corpus")

        def restore_current_manifest(self, manifest):
            pass

        def remove_current_generation(self):
            removed["current"] = True

        def remove_legacy_faiss_generations(self):
            removed["legacy"] = True

    monkeypatch.setattr("api.services.retrieval.indexer.NumpyVectorSidecar", FakeSidecar)
    indexer = RetrievalIndexer(db_path, build_default_retrieval_registry())
    result = indexer.rebuild()

    assert result["document_count"] == 0
    assert result["dimension"] == 0
    assert removed == {"current": True, "legacy": True}


def test_failure_preserves_last_successful_generation(db_path, monkeypatch):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _insert_final(conn, "one", "First narrative.")
    conn.commit()
    conn.close()

    _fake_manager(monkeypatch)
    publish_calls = {"count": 0}

    class FakeSidecar:
        def __init__(self, *args, **kwargs):
            pass

        def snapshot_current_manifest(self):
            return None

        def publish(self, generation_id, vectors, dimension, count):
            assert vectors.dtype == np.float32
            assert vectors.shape == (count, dimension)
            publish_calls["count"] += 1
            if publish_calls["count"] > 1:
                raise RuntimeError("publish failed")

        def restore_current_manifest(self, manifest):
            pass

        def remove_current_generation(self):
            pass

        def remove_legacy_faiss_generations(self):
            pass

    monkeypatch.setattr("api.services.retrieval.indexer.NumpyVectorSidecar", FakeSidecar)
    indexer = RetrievalIndexer(db_path, build_default_retrieval_registry())
    first = indexer.rebuild_if_stale()
    assert first["rebuilt"] is True

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    store.write_narrative(
        conn,
        "transcription:one",
        narrative="Changed narrative.",
        model="m",
        is_open=False,
        open_note=None,
    )
    conn.commit()
    state_before = RetrievalRepository(db_path).state(conn, DEFAULT_EMBEDDING_MODEL)
    conn.close()

    with pytest.raises(RuntimeError):
        indexer.rebuild_if_stale()

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    state_after = RetrievalRepository(db_path).state(conn, DEFAULT_EMBEDDING_MODEL)
    conn.close()

    assert state_after["generation_id"] == state_before["generation_id"]
    assert state_after["document_count"] == state_before["document_count"]
    assert state_after["last_error"]


def test_metadata_commit_failure_restores_previous_manifest(db_path, monkeypatch):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _insert_final(conn, "one", "First narrative.")
    conn.commit()
    conn.close()

    _fake_manager(monkeypatch)
    events = []

    class FakeSidecar:
        def __init__(self, *args, **kwargs):
            pass

        def snapshot_current_manifest(self):
            return b'{"generation_id":"previous"}'

        def publish(self, *args, **kwargs):
            events.append("publish")

        def restore_current_manifest(self, manifest):
            events.append(("restore", manifest))

        def remove_current_generation(self):
            pass

        def remove_legacy_faiss_generations(self):
            pass

    monkeypatch.setattr("api.services.retrieval.indexer.NumpyVectorSidecar", FakeSidecar)
    indexer = RetrievalIndexer(db_path, build_default_retrieval_registry())

    def fail_replace(*args, **kwargs):
        raise sqlite3.OperationalError("metadata write failed")

    monkeypatch.setattr(indexer._repository, "replace_generation", fail_replace)

    with pytest.raises(sqlite3.OperationalError):
        indexer.rebuild()

    assert events == ["publish", ("restore", b'{"generation_id":"previous"}')]


def test_embedding_manager_use_is_balanced(db_path, monkeypatch):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _insert_final(conn, "one", "First narrative.")
    conn.commit()
    conn.close()

    manager = _fake_manager(monkeypatch)

    class FakeSidecar:
        def __init__(self, *args, **kwargs):
            pass

        def snapshot_current_manifest(self):
            return None

        def publish(self, generation_id, vectors, dimension, count):
            assert vectors.dtype == np.float32
            assert vectors.shape == (count, dimension)
            pass

        def restore_current_manifest(self, manifest):
            pass

        def remove_current_generation(self):
            pass

        def remove_legacy_faiss_generations(self):
            pass

    monkeypatch.setattr("api.services.retrieval.indexer.NumpyVectorSidecar", FakeSidecar)
    indexer = RetrievalIndexer(db_path, build_default_retrieval_registry())
    indexer.rebuild_if_stale()

    assert manager.begin_use.call_count == manager.end_use.call_count


def _deterministic_manager(monkeypatch, dimension: int = 4):
    """Deterministic text-hashed encoder that records every encoded batch and kwargs."""
    manager = MagicMock()
    model = MagicMock()
    calls: list[tuple[list[str], dict]] = []

    def _encode(texts, **kwargs):
        calls.append((list(texts), dict(kwargs)))
        rows = []
        for text in texts:
            seed = sum((idx + 1) * ord(ch) for idx, ch in enumerate(text)) % 997
            vec = np.asarray(
                [(seed + i * 31) % 101 + 1.0 for i in range(dimension)],
                dtype=np.float32,
            )
            vec /= np.linalg.norm(vec)
            rows.append(vec)
        return np.asarray(rows, dtype=np.float32)

    model.encode.side_effect = _encode
    manager.get.return_value = model
    monkeypatch.setattr(
        "api.services.retrieval.indexer.get_global_embedding_manager",
        lambda: manager,
    )
    return manager, calls


def test_incremental_add_edit_delete_reuses_unchanged_vectors_and_prunes_old_generations(
    db_path, monkeypatch
):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _insert_final(conn, "a", "Alpha narrative.")
    _insert_final(conn, "b", "Beta narrative.")
    _insert_final(conn, "c", "Gamma narrative.")
    conn.commit()
    conn.close()

    manager, calls = _deterministic_manager(monkeypatch, dimension=4)
    indexer = RetrievalIndexer(db_path, build_default_retrieval_registry())
    sidecar = NumpyVectorSidecar(db_path, DEFAULT_EMBEDDING_MODEL)

    # 1. Initial build encodes all 3 docs in full mode with progress bar suppressed.
    first = indexer.rebuild_if_stale()
    assert first["rebuilt"] is True
    assert first["mode"] == "full"
    assert first["reused_count"] == 0
    assert first["encoded_count"] == 3
    assert len(calls) == 1
    assert calls[0][1]["show_progress_bar"] is False
    assert sorted(p.name for p in sidecar.root.glob("*.npy")) == [f"{first['generation_id']}.npy"]

    # 1b. Even when already current, orphaned .npy files from prior versions are pruned.
    orphan = sidecar.root / "stale-orphan.npy"
    orphan.write_bytes(b"orphan")
    noop = indexer.rebuild_if_stale()
    assert noop["rebuilt"] is False
    assert noop["reason"] == "current"
    assert not orphan.exists()
    assert sorted(p.name for p in sidecar.root.glob("*.npy")) == [f"{first['generation_id']}.npy"]

    # 2. Add one doc + edit one doc -> encodes only those 2, reuses 2 unchanged docs.
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _insert_final(conn, "d", "Delta narrative.")
    store.write_narrative(
        conn,
        "transcription:b",
        narrative="Beta narrative updated.",
        model="m",
        is_open=False,
        open_note=None,
    )
    conn.commit()
    conn.close()

    second = indexer.rebuild_if_stale()
    assert second["rebuilt"] is True
    assert second["mode"] == "incremental"
    assert second["document_count"] == 4
    assert second["reused_count"] == 2
    assert second["encoded_count"] == 2
    assert len(calls) == 2
    assert len(calls[1][0]) == 2
    assert sorted(p.name for p in sidecar.root.glob("*.npy")) == [f"{second['generation_id']}.npy"]

    inc_vectors = sidecar.load(second["generation_id"], second["dimension"], second["document_count"])
    assert inc_vectors is not None

    # 3. Pure delete -> zero model encode calls, reuses all 3 surviving vectors.
    conn = sqlite3.connect(db_path)
    conn.execute("DELETE FROM zettel_entries WHERE id = ?", ("transcription:c",))
    conn.commit()
    conn.close()

    third = indexer.rebuild_if_stale()
    assert third["rebuilt"] is True
    assert third["mode"] == "incremental"
    assert third["document_count"] == 3
    assert third["reused_count"] == 3
    assert third["encoded_count"] == 0
    assert len(calls) == 2  # No encode call made for pure deletion.
    assert sorted(p.name for p in sidecar.root.glob("*.npy")) == [f"{third['generation_id']}.npy"]

    after_delete_vectors = sidecar.load(
        third["generation_id"], third["dimension"], third["document_count"]
    )
    assert after_delete_vectors is not None

    # 4. Explicit rebuild() forces a full re-encode and matches incremental vectors bit-for-bit.
    forced = indexer.rebuild()
    assert forced["rebuilt"] is True
    assert forced["mode"] == "full"
    assert forced["reused_count"] == 0
    assert forced["encoded_count"] == 3
    assert len(calls) == 3
    assert len(calls[2][0]) == 3
    full_vectors = sidecar.load(
        forced["generation_id"], forced["dimension"], forced["document_count"]
    )
    assert full_vectors is not None
    assert np.array_equal(after_delete_vectors, full_vectors)
    assert manager.begin_use.call_count == manager.end_use.call_count


def test_incremental_falls_back_to_full_on_corrupt_sidecar_and_dimension_change(
    db_path, monkeypatch
):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _insert_final(conn, "a", "Alpha narrative.")
    _insert_final(conn, "b", "Beta narrative.")
    conn.commit()
    conn.close()

    _deterministic_manager(monkeypatch, dimension=4)
    indexer = RetrievalIndexer(db_path, build_default_retrieval_registry())
    sidecar = NumpyVectorSidecar(db_path, DEFAULT_EMBEDDING_MODEL)
    first = indexer.rebuild_if_stale()
    assert first["mode"] == "full"

    # Corrupt the .npy file and add a doc -> must fall back cleanly to full rebuild.
    (sidecar.root / f"{first['generation_id']}.npy").write_bytes(b"corrupt")
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _insert_final(conn, "c", "Gamma narrative.")
    conn.commit()
    conn.close()

    recovered = indexer.rebuild_if_stale()
    assert recovered["rebuilt"] is True
    assert recovered["mode"] == "full"
    assert recovered["encoded_count"] == 3
    assert recovered["reused_count"] == 0
    assert sidecar.load(
        recovered["generation_id"], recovered["dimension"], recovered["document_count"]
    ) is not None

    # Swap model to output 8-dim vectors under the same model name -> must fall back to full rebuild.
    _deterministic_manager(monkeypatch, dimension=8)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    _insert_final(conn, "d", "Delta narrative.")
    conn.commit()
    conn.close()

    dim_changed = indexer.rebuild_if_stale()
    assert dim_changed["rebuilt"] is True
    assert dim_changed["mode"] == "full"
    assert dim_changed["dimension"] == 8
    assert dim_changed["document_count"] == 4
    assert dim_changed["encoded_count"] == 4
    assert dim_changed["reused_count"] == 0
    assert sidecar.load(dim_changed["generation_id"], 8, 4) is not None

