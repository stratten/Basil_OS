"""On-demand, cancellable historical Entity Graph re-linking pass reusing Zettel's synthesizer, sources, and run policy."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from typing import Any, Dict, List, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)
from api.services.entity_graph.zettel_graph_linker import (
    LINKABLE_ZETTEL_SOURCE_KINDS,
    apply_zettel_graph_links,
    load_graph_linking_catalog_sync,
)
from api.services.zettel import store
from api.services.zettel.narrative.enricher import get_zettel_enricher
from api.services.zettel.narrative.narrative_processing_run_policy import (
    NarrativeProcessingRunPolicy,
    resolve_narrative_processing_run_policy,
)
from api.services.zettel.narrative.synthesizer import (
    ModelUnavailableError,
    SynthesisError,
    synthesize,
)
from api.services.zettel.normalization import utc_now_iso

logger = logging.getLogger(__name__)


@dataclass
class HistoricalRelinkProgress:
    active: bool = False
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    total: int = 0
    processed: int = 0
    linked: int = 0
    failed: int = 0
    skipped: int = 0
    cancel_requested: bool = False
    last_error: Optional[str] = None

    def as_dict(self) -> Dict[str, Any]:
        return {
            "active": self.active,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "total": self.total,
            "processed": self.processed,
            "linked": self.linked,
            "failed": self.failed,
            "skipped": self.skipped,
            "cancel_requested": self.cancel_requested,
            "last_error": self.last_error,
        }


class HistoricalGraphRelinker:
    """Re-links already-finalized Zettel entries lacking graph_linked_at using ZettelEnricher's exact model/semaphore policy."""

    def __init__(self) -> None:
        self._progress = HistoricalRelinkProgress()
        self._cancel_requested = False
        self._background_task: Optional[asyncio.Task[Any]] = None

    def get_progress(self) -> Dict[str, Any]:
        return self._progress.as_dict()

    def request_cancel(self) -> bool:
        if not self._progress.active:
            return False
        self._cancel_requested = True
        self._progress.cancel_requested = True
        return True

    def start_background(self, *, max_records: int = 100, batch_size: int = 20) -> Dict[str, Any]:
        if self._progress.active and self._background_task and not self._background_task.done():
            return {"started": False, "already_running": True, "progress": self.get_progress()}
        loop = asyncio.get_running_loop()
        self._background_task = loop.create_task(
            self.run_pass(max_records=max_records, batch_size=batch_size),
            name="historical-graph-relink",
        )
        return {"started": True, "already_running": False, "progress": self.get_progress()}

    async def run_pass(
        self,
        *,
        max_records: int = 100,
        batch_size: int = 20,
        run_policy: Optional[NarrativeProcessingRunPolicy] = None,
    ) -> Dict[str, Any]:
        from api.dependencies import get_sqlite_knowledge_service

        ks = get_sqlite_knowledge_service()
        enricher = get_zettel_enricher()
        self._cancel_requested = False

        if run_policy is None:
            try:
                from api.core.preferences.preferences_io import load_preferences

                prefs = load_preferences()
                model_id = str(getattr(getattr(prefs, "zettel", None), "narrative_model", "") or "").strip() or None
            except Exception:
                model_id = None
            run_policy = resolve_narrative_processing_run_policy(
                model_id or "",
                is_manual_backlog_run=True,
            )

        def _count_backlog() -> int:
            with get_sync_connection(ks.db_path) as conn:
                store.ensure_graph_linked_column(conn)
                return min(
                    max_records,
                    store.count_unlinked_finalized(conn, source_kinds=sorted(LINKABLE_ZETTEL_SOURCE_KINDS)),
                )

        total = await asyncio.to_thread(_count_backlog)
        self._progress = HistoricalRelinkProgress(
            active=True,
            started_at=utc_now_iso(),
            total=total,
        )

        try:
            if total <= 0:
                return self.get_progress()

            remaining = max_records
            while remaining > 0 and not self._cancel_requested:
                chunk_limit = min(batch_size, remaining)

                def _load_chunk() -> List[Dict[str, Any]]:
                    with get_sync_connection(ks.db_path) as conn:
                        store.ensure_graph_linked_column(conn)
                        entries = store.load_unlinked_finalized(
                            conn,
                            source_kinds=sorted(LINKABLE_ZETTEL_SOURCE_KINDS),
                            limit=chunk_limit,
                        )
                        if not entries:
                            return []
                        ids_by_kind: Dict[str, List[str]] = {}
                        for entry in entries:
                            ids_by_kind.setdefault(entry.source_kind, []).append(entry.source_id)
                        ctx_by_kind: Dict[str, Dict[str, Dict[str, Any]]] = {}
                        for kind, ids in ids_by_kind.items():
                            source = enricher._sources.get(kind)
                            if source is None:
                                continue
                            try:
                                ctx_by_kind[kind] = source.gather_context(conn, ids)
                            except Exception:
                                ctx_by_kind[kind] = {}
                        work: List[Dict[str, Any]] = []
                        for entry in entries:
                            catalog = load_graph_linking_catalog_sync(
                                conn,
                                source_kind=entry.source_kind,
                                source_id=entry.source_id,
                                payload=entry.payload,
                            )
                            work.append(
                                {
                                    "entry": {
                                        "entry_id": entry.entry_id,
                                        "source_kind": entry.source_kind,
                                        "source_id": entry.source_id,
                                        "event_type": entry.event_type,
                                        "occurred_at": entry.occurred_at,
                                        "title": entry.title,
                                        "summary": entry.summary,
                                        "outcome": entry.outcome,
                                        "source_status": entry.source_status,
                                        "payload": entry.payload,
                                    },
                                    "context": ctx_by_kind.get(entry.source_kind, {}).get(entry.source_id, {}),
                                    "catalog": catalog,
                                }
                            )
                        return work

                items = await asyncio.to_thread(_load_chunk)
                if not items:
                    break

                for item in items:
                    if self._cancel_requested:
                        break
                    entry = item["entry"]
                    catalog = item["catalog"]
                    if catalog is None:
                        def _mark_skip(eid: str = entry["entry_id"]) -> None:
                            with get_sync_connection(ks.db_path) as conn:
                                store.mark_graph_linked(conn, eid)
                                conn.commit()

                        await asyncio.to_thread(_mark_skip)
                        self._progress.processed += 1
                        self._progress.skipped += 1
                        remaining -= 1
                        continue

                    try:
                        async with enricher._model_stage_semaphore:
                            synthesis = await synthesize(
                                entry,
                                item["context"],
                                model_id=run_policy.model_id,
                                graph_catalog=catalog,
                            )
                        allowed_work = [w["id"] for w in (catalog or {}).get("active_work", [])]
                        stats = await apply_zettel_graph_links(
                            ks,
                            source_kind=str(entry["source_kind"]),
                            source_id=str(entry["source_id"]),
                            payload=entry.get("payload") or {},
                            bundle=synthesis.graph_links,
                            allowed_work_ids=allowed_work,
                            source_agent_task_id=str(entry["source_id"]) if entry["source_kind"] == "agent_task" else None,
                        )
                        def _mark_done(eid: str = entry["entry_id"]) -> None:
                            with get_sync_connection(ks.db_path) as conn:
                                store.mark_graph_linked(conn, eid)
                                conn.commit()

                        await asyncio.to_thread(_mark_done)
                        self._progress.processed += 1
                        if (
                            stats.get("applied_edges", 0)
                            + stats.get("suggested_edges", 0)
                            + stats.get("applied_attrs", 0)
                            + stats.get("suggested_attrs", 0)
                            > 0
                        ):
                            self._progress.linked += 1
                        else:
                            self._progress.skipped += 1
                    except ModelUnavailableError as exc:
                        self._progress.last_error = str(exc)
                        return self.get_progress()
                    except (SynthesisError, Exception) as exc:
                        self._progress.processed += 1
                        self._progress.failed += 1
                        self._progress.last_error = str(exc)[:240]
                    remaining -= 1
        finally:
            self._progress.active = False
            self._progress.finished_at = utc_now_iso()

        return self.get_progress()


_relinker_singleton: Optional[HistoricalGraphRelinker] = None


def get_historical_graph_relinker() -> HistoricalGraphRelinker:
    global _relinker_singleton
    if _relinker_singleton is None:
        _relinker_singleton = HistoricalGraphRelinker()
    return _relinker_singleton
