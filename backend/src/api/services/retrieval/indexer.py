"""Atomic, incremental-capable rebuild of the local exact-NumPy retrieval sidecar."""

from __future__ import annotations

import uuid
from typing import Any, Optional

import numpy as np

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.retrieval.repository import (
    RetrievalRepository,
)
from api.core.models.embeddings.embedding_model_manager import get_global_embedding_manager
from api.services.retrieval.contracts import RetrievalDocument
from api.services.retrieval.zettel_projection import iter_finalized_zettel_documents

from .numpy_vector_sidecar import NumpyVectorSidecar

DEFAULT_EMBEDDING_MODEL = "all-MiniLM-L6-v2"


class RetrievalIndexer:
    def __init__(self, db_path: str, registry, model: str = DEFAULT_EMBEDDING_MODEL) -> None:
        self.db_path = db_path
        self.registry = registry
        self.model = model
        self._repository = RetrievalRepository(db_path)

    def rebuild(self) -> dict[str, Any]:
        """Force a full re-encode of every finalized document."""
        return self._rebuild_documents(self._collect_documents(), allow_incremental=False)

    def rebuild_if_stale(self) -> dict[str, Any]:
        """Reconcile the vector sidecar incrementally when possible, or rebuild in full on mismatch."""
        documents = self._collect_documents()
        with get_sync_connection(self.db_path) as conn:
            state = self._repository.state(conn, self.model)
            if self._repository.matches_generation(conn, self.model, documents):
                sidecar = NumpyVectorSidecar(self.db_path, self.model)
                if not documents or (
                    state is not None
                    and sidecar.load(
                        state["generation_id"],
                        int(state["embedding_dimension"]),
                        int(state["document_count"]),
                    )
                    is not None
                ):
                    if state is not None and state["generation_id"]:
                        prune_fn = getattr(sidecar, "prune_superseded_generations", None)
                        if callable(prune_fn):
                            prune_fn(state["generation_id"])
                    return {
                        "rebuilt": False,
                        "reason": "current",
                        "document_count": len(documents),
                    }
        return self._rebuild_documents(documents, allow_incremental=True)

    def _collect_documents(self) -> list[RetrievalDocument]:
        with get_sync_connection(self.db_path) as conn:
            documents = list(iter_finalized_zettel_documents(conn))
        documents.sort(key=lambda item: (item.source_kind, item.occurred_at, item.document_id))
        return documents

    def _load_reusable_generation(
        self,
        sidecar: NumpyVectorSidecar,
    ) -> tuple[Optional[np.ndarray], dict[str, tuple[str, int]], int]:
        """Load the prior generation's vectors and digest map when valid, else return (None, {}, 0)."""
        load_fn = getattr(sidecar, "load", None)
        if not callable(load_fn):
            return None, {}, 0
        with get_sync_connection(self.db_path) as conn:
            state = self._repository.state(conn, self.model)
            if not state or not state["generation_id"]:
                return None, {}, 0
            prev_dim = int(state["embedding_dimension"] or 0)
            prev_count = int(state["document_count"] or 0)
            if prev_dim <= 0 or prev_count <= 0:
                return None, {}, 0
            prev_map = self._repository.active_vector_map(conn, self.model)
        if not prev_map:
            return None, {}, 0
        prev_vectors = load_fn(state["generation_id"], prev_dim, prev_count)
        if (
            prev_vectors is None
            or prev_vectors.dtype != np.float32
            or prev_vectors.shape != (prev_count, prev_dim)
        ):
            return None, {}, 0
        return prev_vectors, prev_map, prev_dim

    @staticmethod
    def _encode_texts(model: Any, texts: list[str]) -> np.ndarray:
        return np.asarray(
            model.encode(
                texts,
                convert_to_numpy=True,
                normalize_embeddings=True,
                show_progress_bar=False,
            ),
            dtype=np.float32,
        )

    def _assemble_vectors(
        self,
        documents: list[RetrievalDocument],
        sidecar: NumpyVectorSidecar,
        *,
        allow_incremental: bool,
    ) -> tuple[np.ndarray, int, str, int, int]:
        """Build the exact float32 matrix for documents, reusing unchanged rows when safe."""
        prev_vectors: Optional[np.ndarray] = None
        prev_map: dict[str, tuple[str, int]] = {}
        prev_dim = 0

        if allow_incremental:
            prev_vectors, prev_map, prev_dim = self._load_reusable_generation(sidecar)

        reusable_pairs: list[tuple[int, int]] = []
        delta_indices: list[int] = []
        if prev_vectors is not None and prev_dim > 0:
            prev_limit = int(prev_vectors.shape[0])
            for target_idx, doc in enumerate(documents):
                prior = prev_map.get(doc.document_id)
                if (
                    prior is not None
                    and prior[0] == doc.content_digest
                    and 0 <= prior[1] < prev_limit
                ):
                    reusable_pairs.append((target_idx, prior[1]))
                else:
                    delta_indices.append(target_idx)

        # Case 1: Pure deletions/reordering — all surviving rows are reusable with zero encoding.
        if prev_vectors is not None and reusable_pairs and not delta_indices:
            vectors = np.empty((len(documents), prev_dim), dtype=np.float32)
            target_arr = np.asarray([t for t, _ in reusable_pairs], dtype=np.intp)
            source_arr = np.asarray([s for _, s in reusable_pairs], dtype=np.intp)
            vectors[target_arr] = prev_vectors[source_arr]
            return vectors, prev_dim, "incremental", len(reusable_pairs), 0

        # Need embedding model for either incremental delta or full rebuild.
        manager = get_global_embedding_manager()
        manager.begin_use(self.model)
        try:
            model = manager.get(self.model)

            # Case 2: Incremental delta — encode only new/modified docs and verify dimension parity.
            if prev_vectors is not None and reusable_pairs and delta_indices:
                delta_texts = [documents[i].search_text for i in delta_indices]
                delta_vectors = self._encode_texts(model, delta_texts)
                if delta_vectors.ndim == 2 and int(delta_vectors.shape[1]) == prev_dim:
                    vectors = np.empty((len(documents), prev_dim), dtype=np.float32)
                    target_arr = np.asarray([t for t, _ in reusable_pairs], dtype=np.intp)
                    source_arr = np.asarray([s for _, s in reusable_pairs], dtype=np.intp)
                    vectors[target_arr] = prev_vectors[source_arr]
                    delta_arr = np.asarray(delta_indices, dtype=np.intp)
                    vectors[delta_arr] = delta_vectors
                    return vectors, prev_dim, "incremental", len(reusable_pairs), len(delta_indices)
                # Embedding dimension changed under the same model name — fall back to full rebuild.

            # Case 3: Full rebuild (initial build, forced rebuild, corrupt/missing sidecar, or dimension change).
            vectors = self._encode_texts(model, [document.search_text for document in documents])
            dimension = int(vectors.shape[1])
            return vectors, dimension, "full", 0, len(documents)
        finally:
            manager.end_use(self.model)

    def _rebuild_documents(
        self,
        documents: list[RetrievalDocument],
        *,
        allow_incremental: bool = True,
    ) -> dict[str, Any]:
        sidecar = NumpyVectorSidecar(self.db_path, self.model)
        try:
            if not documents:
                generation_id = str(uuid.uuid4())
                with get_sync_connection(self.db_path) as conn:
                    self._repository.replace_generation(
                        conn, self.model, 0, generation_id, []
                    )
                    conn.commit()
                sidecar.remove_current_generation()
                sidecar.remove_legacy_faiss_generations()
                prune_fn = getattr(sidecar, "prune_superseded_generations", None)
                if callable(prune_fn):
                    prune_fn(generation_id)
                return {
                    "rebuilt": True,
                    "mode": "full",
                    "generation_id": generation_id,
                    "document_count": 0,
                    "reused_count": 0,
                    "encoded_count": 0,
                    "dimension": 0,
                }

            vectors, dimension, mode, reused_count, encoded_count = self._assemble_vectors(
                documents,
                sidecar,
                allow_incremental=allow_incremental,
            )
            generation_id = str(uuid.uuid4())
            previous_manifest = sidecar.snapshot_current_manifest()
            sidecar.publish(generation_id, vectors, dimension, len(documents))
            try:
                with get_sync_connection(self.db_path) as conn:
                    self._repository.replace_generation(
                        conn, self.model, dimension, generation_id, documents
                    )
                    conn.commit()
            except Exception:
                sidecar.restore_current_manifest(previous_manifest)
                raise
            sidecar.remove_legacy_faiss_generations()
            prune_fn = getattr(sidecar, "prune_superseded_generations", None)
            if callable(prune_fn):
                prune_fn(generation_id)
            return {
                "rebuilt": True,
                "mode": mode,
                "generation_id": generation_id,
                "document_count": len(documents),
                "reused_count": reused_count,
                "encoded_count": encoded_count,
                "dimension": dimension,
            }
        except Exception as exc:
            with get_sync_connection(self.db_path) as conn:
                self._repository.mark_failed(conn, self.model, str(exc))
                conn.commit()
            raise
