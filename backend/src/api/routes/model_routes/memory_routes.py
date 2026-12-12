"""Live memory for local models: a preflight verdict, the models Basil holds in memory, and a force unload."""

import asyncio
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from api.core.models.loaded_models import list_loaded_models, unload_loaded_model
from api.core.runtime.hardware_capability_service import HardwareCapabilityService
from api.core.runtime.live_memory import read_live_memory, top_memory_consumers
from api.core.runtime.local_model_memory_preflight import assess_local_model_load

router = APIRouter(prefix="/models/memory", tags=["Model Memory"])


class MemoryConsumerResponse(BaseModel):
    name: str
    memory_gb: float


class MemoryPreflightResponse(BaseModel):
    verdict: str
    message: str
    weights_gb: float
    available_gb: Optional[float] = None
    total_gb: Optional[float] = None
    consumers: List[MemoryConsumerResponse]


class LoadedModelResponse(BaseModel):
    cache_key: str
    name: str
    engine: str
    size_gb: float
    context_tokens: Optional[int] = None


class LoadedModelsResponse(BaseModel):
    models: List[LoadedModelResponse]
    available_gb: Optional[float] = None
    total_gb: Optional[float] = None


class UnloadRequest(BaseModel):
    cache_key: str


class UnloadResponse(BaseModel):
    unloaded: bool


@router.get("/preflight", response_model=MemoryPreflightResponse)
async def memory_preflight(
    weights_gb: float = Query(..., gt=0, le=1024),
    model_name: str = Query("this model", max_length=200),
) -> MemoryPreflightResponse:
    """Whether a local model of this size would load right now. Interactive screens show the answer and the apps using the most memory before they start a load."""
    budget = HardwareCapabilityService().get_profile().local_model_memory_budget_gb
    # Reads the process table, so it runs off the event loop.
    result = await asyncio.to_thread(
        assess_local_model_load,
        model_name=model_name,
        weights_gb=weights_gb,
        static_budget_gb=budget,
    )
    consumers = result.consumers or await asyncio.to_thread(top_memory_consumers)
    return MemoryPreflightResponse(
        verdict=result.verdict,
        message=result.message,
        weights_gb=round(result.weights_gb, 1),
        available_gb=None if result.available_gb is None else round(result.available_gb, 1),
        total_gb=None if result.total_gb is None else round(result.total_gb, 1),
        consumers=[MemoryConsumerResponse(name=item.name, memory_gb=item.memory_gb) for item in consumers],
    )


@router.get("/loaded", response_model=LoadedModelsResponse)
async def loaded_models() -> LoadedModelsResponse:
    """The local models Basil holds in memory now, with the Mac's free memory."""
    models = await asyncio.to_thread(list_loaded_models)
    live = read_live_memory()
    return LoadedModelsResponse(
        models=[
            LoadedModelResponse(
                cache_key=model.cache_key,
                name=model.name,
                engine=model.engine,
                size_gb=model.size_gb,
                context_tokens=model.context_tokens,
            )
            for model in models
        ],
        available_gb=None if live is None else round(live.available_gb, 1),
        total_gb=None if live is None else round(live.total_gb, 1),
    )


@router.post("/unload", response_model=UnloadResponse)
async def unload_loaded(request: UnloadRequest) -> UnloadResponse:
    """Release one loaded local model. It waits for a generation still running on that model, so a reply is never cut off."""
    known = {model.cache_key for model in await asyncio.to_thread(list_loaded_models)}
    if request.cache_key not in known:
        raise HTTPException(status_code=404, detail="That model is not loaded.")
    return UnloadResponse(unloaded=await asyncio.to_thread(unload_loaded_model, request.cache_key))
