"""FastAPI routes for the Global Entity Graph, Shared Work Ledger, Indexed Attributes, and Declarative GraphViewSpec."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import (
    EntityGraphError,
    EntityGraphPermissionError,
)
from api.dependencies import get_sqlite_knowledge_service
from api.services.entity_graph.attribute_values import get_attribute_values
from api.services.entity_graph.entity_details import get_entity_details
from api.services.entity_graph.entity_removal import (
    list_removed_entities,
    removal_impact,
    remove_entity_from_pensieve,
    restore_entity_to_pensieve,
    update_graph_only_entity,
)
from api.services.entity_graph.service import EntityGraphService
from api.services.entity_graph.view_query import GraphViewQueryEngine, GraphViewSpec

router = APIRouter(prefix="/api/v1/graph", tags=["entity-graph"])


class ResolveEntityRequest(BaseModel):
    entity_type: str
    display_name: Optional[str] = None
    source_record_id: Optional[str] = None
    canonical_key: Optional[str] = None
    summary: str = ""


class CreateEdgeRequest(BaseModel):
    from_entity_id: str
    to_entity_id: str
    edge_type: str = "relates_to"
    role: str = ""
    suggested: bool = False
    reason: str = ""


class ReviewActionRequest(BaseModel):
    action: Literal["undo", "accept", "dismiss"]


class MergeEntityRequest(BaseModel):
    target_entity_id: str


class UpdateEntityRequest(BaseModel):
    display_name: Optional[str] = None
    summary: Optional[str] = None
    add_aliases: List[str] = Field(default_factory=list)
    remove_aliases: List[str] = Field(default_factory=list)


class DefineEntityTypeRequest(BaseModel):
    type_key: str
    label: str
    plural_label: Optional[str] = None
    description: str = ""
    icon_hint: str = "tag"
    is_hub: bool = True
    default_layout: Literal["grouped_cards", "table", "force_2d", "constellation_3d"] = "table"


class UpdateEntityTypeRequest(BaseModel):
    label: Optional[str] = None
    plural_label: Optional[str] = None
    description: Optional[str] = None
    icon_hint: Optional[str] = None
    is_hub: Optional[bool] = None
    default_layout: Optional[Literal["grouped_cards", "table", "force_2d", "constellation_3d"]] = None
    status: Optional[Literal["active", "archived"]] = None


class BulkResolveEntitiesRequest(BaseModel):
    items: List[Dict[str, Any]] = Field(default_factory=list, max_length=100)


class ScopedEntitySweepRequest(BaseModel):
    terms: List[str] = Field(default_factory=list)
    edge_type: str = "belongs_to"
    include_turn_content: bool = True
    max_candidates: int = Field(default=120, ge=1, le=150)
    score_with_model: bool = True


class DefineAttributeRequest(BaseModel):
    key: str
    label: str
    value_type: Literal["text", "number", "enum", "date", "boolean", "entity_ref", "json"]
    entity_type: Optional[str] = None
    enum_values: Optional[List[str]] = None
    target_entity_type: Optional[str] = None
    description: str = ""


class UpdateAttributeDefinitionRequest(BaseModel):
    """Only the fields sent are changed. The key, type, and scope of a field are fixed once values exist under them."""

    label: Optional[str] = None
    description: Optional[str] = None
    enum_values: Optional[List[str]] = None
    ui_editable: Optional[bool] = None
    ui_filterable: Optional[bool] = None


class SetAttributeRequest(BaseModel):
    attr_key: str
    value: Any
    value_type: Optional[str] = None
    reason: str = ""


class RelatedWorkRequest(BaseModel):
    external_refs: List[Dict[str, str]] = Field(default_factory=list)
    entity_ids: List[str] = Field(default_factory=list)
    query: str = ""
    exclude_session_id: Optional[str] = None
    include_done: bool = True
    limit: int = Field(default=25, ge=1, le=100)


class AnnotateWorkRequest(BaseModel):
    from_root_task_id: str
    target_entity_id: str
    note: str


class SaveViewRequest(BaseModel):
    view_id: Optional[str] = None
    name: str
    description: str = ""
    spec: GraphViewSpec
    pinned: bool = False
    refresh_recipe: Optional[Dict[str, Any]] = None
    refresh_kind: Literal["none", "local_derived", "external_sync"] = "none"
    last_refreshed_at: Optional[str] = None
    stale_after_hours: int = Field(default=24, ge=1, le=24 * 90)


def _service() -> EntityGraphService:
    return EntityGraphService(get_sqlite_knowledge_service())


def _handle_error(exc: Exception) -> None:
    if isinstance(exc, EntityGraphPermissionError):
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    if isinstance(exc, EntityGraphError):
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    raise HTTPException(status_code=500, detail="Entity graph operation failed.") from exc


@router.get("/entities")
async def search_entities(
    query: str = Query(default=""),
    entity_type: Optional[List[str]] = Query(default=None),
    limit: int = Query(default=30, ge=1, le=200),
) -> Dict[str, Any]:
    ks = get_sqlite_knowledge_service()
    items = await ks.entity_graph_repository.search_entities(query=query, entity_types=entity_type, limit=limit)
    return {"entities": items}


@router.post("/entities/resolve")
async def resolve_entity(body: ResolveEntityRequest) -> Dict[str, Any]:
    try:
        entity = await _service().resolve_record_entity(
            entity_type=body.entity_type,
            source_record_id=body.source_record_id,
            display_name=body.display_name,
            canonical_key=body.canonical_key,
            summary=body.summary,
            origin="user",
            actor="user",
        )
        return {"entity": entity}
    except Exception as exc:
        _handle_error(exc)


@router.post("/entities/bulk-resolve")
async def bulk_resolve_entities(body: BulkResolveEntitiesRequest) -> Dict[str, Any]:
    try:
        return await _service().bulk_upsert_entities(
            items=body.items,
            origin="user",
            actor="user",
        )
    except Exception as exc:
        _handle_error(exc)


@router.post("/entities/{entity_id}/sweep-links")
async def sweep_entity_links(entity_id: str, body: ScopedEntitySweepRequest) -> Dict[str, Any]:
    try:
        return await _service().sweep_entity_links(
            entity_id=entity_id,
            terms=body.terms or None,
            edge_type=body.edge_type,
            include_turn_content=body.include_turn_content,
            max_candidates=body.max_candidates,
            score_with_model=body.score_with_model,
        )
    except Exception as exc:
        _handle_error(exc)


@router.get("/entities/removed")
async def list_removed_from_pensieve(limit: int = Query(default=200, ge=1, le=500)) -> Dict[str, Any]:
    ks = get_sqlite_knowledge_service()
    return {"entities": await list_removed_entities(ks.db_path, limit=limit)}


@router.get("/entities/{entity_id}/removal-impact")
async def get_entity_removal_impact(entity_id: str) -> Dict[str, Any]:
    try:
        impact = await removal_impact(get_sqlite_knowledge_service().db_path, entity_id=entity_id)
        if impact is None:
            raise HTTPException(status_code=404, detail="Entity not found.")
        return impact
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.get("/records/{entity_type}/{source_record_id}/removal-impact")
async def get_record_removal_impact(entity_type: str, source_record_id: str) -> Dict[str, Any]:
    try:
        impact = await removal_impact(
            get_sqlite_knowledge_service().db_path, entity_type=entity_type, source_record_id=source_record_id
        )
        if impact is None:
            raise HTTPException(status_code=404, detail="Record not found.")
        return impact
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.post("/entities/{entity_id}/remove")
async def remove_entity_from_pensieve_route(entity_id: str) -> Dict[str, Any]:
    try:
        removed = await remove_entity_from_pensieve(get_sqlite_knowledge_service().db_path, entity_id)
        if removed is None:
            raise HTTPException(status_code=404, detail="Entity not found.")
        await _service().broadcast_update(entity_id=entity_id, entity_type=removed["entity_type"], kind="entity_removed")
        return removed
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.post("/entities/{entity_id}/restore")
async def restore_entity_to_pensieve_route(entity_id: str) -> Dict[str, Any]:
    try:
        restored = await restore_entity_to_pensieve(get_sqlite_knowledge_service().db_path, entity_id)
        if restored is None:
            raise HTTPException(status_code=404, detail="Entity not found.")
        await _service().broadcast_update(entity_id=entity_id, entity_type=restored["entity_type"], kind="entity_restored")
        return restored
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.patch("/entities/{entity_id}")
async def update_graph_only_entity_route(entity_id: str, body: UpdateEntityRequest) -> Dict[str, Any]:
    try:
        updated = await update_graph_only_entity(
            get_sqlite_knowledge_service().db_path,
            entity_id,
            display_name=body.display_name,
            summary=body.summary,
            add_aliases=body.add_aliases,
            remove_aliases=body.remove_aliases,
        )
        if updated is None:
            raise HTTPException(status_code=404, detail="Entity not found.")
        await _service().broadcast_update(entity_id=entity_id, entity_type=updated["entity_type"], kind="entity_edited")
        return updated
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.get("/entities/{entity_id}")
async def get_entity_neighborhood(entity_id: str) -> Dict[str, Any]:
    ks = get_sqlite_knowledge_service()
    neighborhood = await ks.entity_graph_repository.get_entity_neighborhood(entity_id, include_suggested=True)
    if neighborhood is None:
        raise HTTPException(status_code=404, detail="Entity not found.")
    return neighborhood


@router.get("/entities/{entity_id}/details")
async def get_entity_details_route(entity_id: str) -> Dict[str, Any]:
    ks = get_sqlite_knowledge_service()
    details = await get_entity_details(ks.db_path, entity_id)
    if details is None:
        raise HTTPException(status_code=404, detail="Entity not found.")
    return details


@router.post("/entities/{source_entity_id}/merge")
async def merge_entity(source_entity_id: str, body: MergeEntityRequest) -> Dict[str, Any]:
    try:
        return await _service().merge_entities(
            source_entity_id=source_entity_id,
            target_entity_id=body.target_entity_id,
            actor="user",
        )
    except Exception as exc:
        _handle_error(exc)


@router.get("/records/{entity_type}/{source_record_id}/context")
async def get_record_graph_context(entity_type: str, source_record_id: str) -> Dict[str, Any]:
    try:
        return await _service().get_record_graph_context(entity_type=entity_type, source_record_id=source_record_id)
    except Exception as exc:
        _handle_error(exc)


@router.get("/tasks/{root_task_id}/context")
async def get_task_graph_context(root_task_id: str) -> Dict[str, Any]:
    try:
        return await _service().get_task_graph_context(root_task_id)
    except Exception as exc:
        _handle_error(exc)


@router.post("/edges")
async def create_edge(body: CreateEdgeRequest) -> Dict[str, Any]:
    try:
        edge = await _service().link_entities(
            from_entity_id=body.from_entity_id,
            to_entity_id=body.to_entity_id,
            edge_type=body.edge_type,
            role=body.role,
            origin="user",
            actor="user",
            suggested=body.suggested,
            reason=body.reason,
        )
        return {"edge": edge}
    except Exception as exc:
        _handle_error(exc)


@router.post("/edges/{edge_id}/review")
async def review_edge(edge_id: str, body: ReviewActionRequest) -> Dict[str, Any]:
    try:
        edge = await _service().undo_or_review_edge(edge_id=edge_id, action=body.action, actor="user")
        if edge is None:
            raise HTTPException(status_code=404, detail="Edge not found.")
        return {"edge": edge}
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.get("/entity-types")
async def list_entity_types(include_archived: bool = Query(default=False)) -> Dict[str, Any]:
    ks = get_sqlite_knowledge_service()
    return {
        "entity_types": await ks.entity_graph_repository.list_entity_type_definitions(
            include_archived=include_archived
        )
    }


@router.post("/entity-types")
async def define_entity_type(body: DefineEntityTypeRequest) -> Dict[str, Any]:
    try:
        defn = await _service().define_entity_type(
            type_key=body.type_key,
            label=body.label,
            plural_label=body.plural_label,
            description=body.description,
            icon_hint=body.icon_hint,
            is_hub=body.is_hub,
            default_layout=body.default_layout,
        )
        return {"entity_type": defn}
    except Exception as exc:
        _handle_error(exc)


@router.patch("/entity-types/{type_key}")
async def update_entity_type(type_key: str, body: UpdateEntityTypeRequest) -> Dict[str, Any]:
    try:
        updated = await _service().update_entity_type(
            type_key=type_key,
            label=body.label,
            plural_label=body.plural_label,
            description=body.description,
            icon_hint=body.icon_hint,
            is_hub=body.is_hub,
            default_layout=body.default_layout,
            status=body.status,
        )
        if updated is None:
            raise HTTPException(status_code=404, detail="Entity type not found.")
        return {"entity_type": updated}
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.delete("/entities/{entity_id}")
async def delete_entity(entity_id: str) -> Dict[str, Any]:
    try:
        deleted = await _service().delete_entity(entity_id)
        if deleted is None:
            raise HTTPException(status_code=404, detail="Entity not found.")
        return deleted
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.delete("/entity-types/{type_key}")
async def delete_entity_type(
    type_key: str,
    delete_entities: bool = Query(default=True),
) -> Dict[str, Any]:
    try:
        deleted = await _service().delete_entity_type(type_key, delete_entities=delete_entities)
        if deleted is None:
            raise HTTPException(status_code=404, detail="Entity type not found.")
        return deleted
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.get("/attribute-definitions")
async def list_attribute_definitions(entity_type: Optional[str] = Query(default=None)) -> Dict[str, Any]:
    ks = get_sqlite_knowledge_service()
    return {
        "definitions": await ks.entity_graph_repository.list_attribute_definitions(entity_type=entity_type)
    }


@router.post("/attribute-definitions")
async def define_attribute(body: DefineAttributeRequest) -> Dict[str, Any]:
    ks = get_sqlite_knowledge_service()
    try:
        defn = await ks.entity_graph_repository.define_attribute(
            key=body.key,
            label=body.label,
            value_type=body.value_type,
            entity_type=body.entity_type,
            enum_values=body.enum_values,
            target_entity_type=body.target_entity_type,
            description=body.description,
        )
        return {"definition": defn}
    except Exception as exc:
        _handle_error(exc)


@router.delete("/attribute-definitions/{definition_id}")
async def delete_attribute_definition(definition_id: str) -> Dict[str, Any]:
    try:
        deleted = await _service().delete_attribute_definition(definition_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Attribute definition not found.")
        return {"deleted": True, "id": definition_id}
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.get("/attribute-values")
async def attribute_values(key: str = Query(min_length=1), entity_types: Optional[List[str]] = Query(default=None)) -> Dict[str, Any]:
    ks = get_sqlite_knowledge_service()
    return await get_attribute_values(ks.db_path, key, entity_types)


@router.get("/attribute-definitions/{definition_id}/usage")
async def attribute_definition_usage(definition_id: str) -> Dict[str, Any]:
    ks = get_sqlite_knowledge_service()
    try:
        usage = await ks.entity_graph_repository.count_attribute_definition_usage(definition_id)
        if usage is None:
            raise HTTPException(status_code=404, detail="Attribute definition not found.")
        return usage
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.patch("/attribute-definitions/{definition_id}")
async def update_attribute_definition(definition_id: str, body: UpdateAttributeDefinitionRequest) -> Dict[str, Any]:
    try:
        updated = await _service().update_attribute_definition(definition_id, **body.model_dump(exclude_unset=True))
        if updated is None:
            raise HTTPException(status_code=404, detail="Attribute definition not found.")
        return {"definition": updated}
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.delete("/entities/{entity_id}/attributes/{attr_key}")
async def delete_entity_attribute(entity_id: str, attr_key: str) -> Dict[str, Any]:
    try:
        return await _service().delete_entity_attribute(entity_id=entity_id, attr_key=attr_key, actor="user")
    except Exception as exc:
        _handle_error(exc)


@router.post("/entities/{entity_id}/attributes")
async def set_entity_attribute(entity_id: str, body: SetAttributeRequest) -> Dict[str, Any]:
    try:
        result = await _service().set_entity_attribute(
            entity_id=entity_id,
            attr_key=body.attr_key,
            value=body.value,
            value_type=body.value_type,
            origin="user",
            actor="user",
            reason=body.reason,
        )
        return {"result": result}
    except Exception as exc:
        _handle_error(exc)


@router.post("/attributes/{attribute_id}/review")
async def review_attribute(attribute_id: str, body: ReviewActionRequest) -> Dict[str, Any]:
    try:
        attr = await _service().undo_or_review_attribute(attribute_id=attribute_id, action=body.action, actor="user")
        if attr is None:
            raise HTTPException(status_code=404, detail="Attribute not found.")
        return {"attribute": attr}
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.post("/work/related")
async def find_related_work(body: RelatedWorkRequest) -> Dict[str, Any]:
    try:
        return await _service().find_related_work(
            external_refs=body.external_refs,
            entity_ids=body.entity_ids,
            query=body.query,
            exclude_session_id=body.exclude_session_id,
            include_done=body.include_done,
            limit=body.limit,
        )
    except Exception as exc:
        _handle_error(exc)


@router.post("/work/annotate")
async def annotate_work(body: AnnotateWorkRequest) -> Dict[str, Any]:
    try:
        edge = await _service().annotate_foreign_work(
            from_root_task_id=body.from_root_task_id,
            target_entity_id=body.target_entity_id,
            note=body.note,
        )
        return {"edge": edge}
    except Exception as exc:
        _handle_error(exc)


@router.post("/work/backfill")
async def backfill_work(limit: int = Query(default=250, ge=1, le=1000)) -> Dict[str, Any]:
    counts = await _service().backfill_active_work(limit=limit)
    return {"backfilled": counts}


@router.post("/work/relink-history")
async def start_historical_graph_relink(
    max_records: int = Query(default=100, ge=1, le=500),
    batch_size: int = Query(default=20, ge=1, le=50),
) -> Dict[str, Any]:
    from api.services.entity_graph.historical_relink import get_historical_graph_relinker

    # Run deterministic backfill first so contacts, conversations, todo_references, and consolidated canonical anchors appear immediately.
    backfilled = await _service().backfill_active_work(limit=250)
    relink = get_historical_graph_relinker().start_background(
        max_records=max_records,
        batch_size=batch_size,
    )
    return {**relink, "backfilled": backfilled}


@router.get("/work/relink-history/progress")
async def get_historical_graph_relink_progress() -> Dict[str, Any]:
    from api.services.entity_graph.historical_relink import get_historical_graph_relinker

    return {"progress": get_historical_graph_relinker().get_progress()}


@router.post("/work/relink-history/cancel")
async def cancel_historical_graph_relink() -> Dict[str, Any]:
    from api.services.entity_graph.historical_relink import get_historical_graph_relinker

    relinker = get_historical_graph_relinker()
    canceled = relinker.request_cancel()
    return {"canceled": canceled, "progress": relinker.get_progress()}


@router.post("/views/query")
async def query_graph_view(spec: GraphViewSpec) -> Dict[str, Any]:
    ks = get_sqlite_knowledge_service()
    engine = GraphViewQueryEngine(ks.db_path)
    try:
        return await engine.execute(spec)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/views")
async def list_saved_views() -> Dict[str, Any]:
    ks = get_sqlite_knowledge_service()
    return {"views": await ks.entity_graph_repository.list_saved_views()}


@router.post("/views")
async def save_view(body: SaveViewRequest) -> Dict[str, Any]:
    try:
        saved = await _service().save_view(
            view_id=body.view_id,
            name=body.name,
            description=body.description,
            spec=body.spec.model_dump(),
            origin="user",
            pinned=body.pinned,
            refresh_recipe=body.refresh_recipe,
            refresh_kind=body.refresh_kind,
            last_refreshed_at=body.last_refreshed_at,
            stale_after_hours=body.stale_after_hours,
        )
        return {"view": saved}
    except Exception as exc:
        _handle_error(exc)


@router.delete("/views/{view_id}")
async def delete_saved_view(view_id: str) -> Dict[str, Any]:
    try:
        deleted = await _service().delete_saved_view(view_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Saved view not found.")
        return {"deleted": True, "view_id": view_id}
    except HTTPException:
        raise
    except Exception as exc:
        _handle_error(exc)


@router.post("/views/{view_id}/refresh")
async def refresh_saved_view(view_id: str) -> Dict[str, Any]:
    """Dispatch a standard read-only Basil agent task to refresh a saved Constellation or derived tracker view."""
    from api.dependencies import get_agent_task_submission_service

    ks = get_sqlite_knowledge_service()
    saved = await ks.entity_graph_repository.get_saved_view(view_id)
    if saved is None:
        raise HTTPException(status_code=404, detail="Saved view not found.")

    recipe = saved.get("refresh_recipe") or {}
    recipe_prompt = str(recipe.get("prompt") or "").strip()
    connectors = recipe.get("connectors") or []
    refresh_kind = saved.get("refresh_kind") or "none"
    if recipe_prompt:
        task_prompt = (
            f"Refresh the saved Pensieve view '{saved['name']}' (view_id='{view_id}'). "
            f"{recipe_prompt} "
            f"Use strictly read-only queries, update matching entities/external records via work_ledger, "
            f"and save the updated view with view_id='{view_id}' so last_refreshed_at is stamped."
        )
    elif refresh_kind == "local_derived":
        task_prompt = (
            f"Run a full local sweep to refresh the saved Pensieve view '{saved['name']}' (view_id='{view_id}'). "
            f"Inspect recent local Basil records matching this view's scope, update any derived entity links or attributes via work_ledger, "
            f"and save the view with view_id='{view_id}' and refresh_kind='local_derived'."
        )
    else:
        conn_hint = f" across {', '.join(str(c) for c in connectors)}" if connectors else ""
        task_prompt = (
            f"Refresh the saved Pensieve view '{saved['name']}' (view_id='{view_id}'){conn_hint} using strictly read-only queries. "
            f"Update external_record projections and work states via work_ledger(action='upsert_external_record') (up to 30 active items per source) "
            f"and re-save the view with view_id='{view_id}' so freshness is updated."
        )

    submission_service = get_agent_task_submission_service()
    result = await submission_service.process_agent_task_direct(
        agent_task=task_prompt,
        origin_type="graph_view_refresh",
        origin_id=view_id,
    )
    return {
        "view_id": view_id,
        "agent_task_id": result.get("agent_task_id"),
        "success": bool(result.get("success", True)),
        "message": result.get("message", "Refresh started."),
    }
