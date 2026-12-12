"""The live-memory routes: preflight, loaded models, and force unload."""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.core.models.reasoning import llama_cpp_model
from api.core.runtime.live_memory import LiveMemory, MemoryConsumer
from api.routes.model_routes import memory_routes


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(memory_routes, "read_live_memory", lambda: LiveMemory(16.0, 3.0, 80.0))
    monkeypatch.setattr(
        "api.core.runtime.local_model_memory_preflight.read_live_memory",
        lambda: LiveMemory(16.0, 3.0, 80.0),
    )
    monkeypatch.setattr(
        "api.core.runtime.local_model_memory_preflight.top_memory_consumers",
        lambda: [MemoryConsumer("Chrome", 4.2)],
    )
    monkeypatch.setattr(memory_routes, "top_memory_consumers", lambda: [MemoryConsumer("Chrome", 4.2)])
    app = FastAPI()
    app.include_router(memory_routes.router)
    return TestClient(app)


def test_preflight_refuses_a_model_that_cannot_fit_and_names_the_apps_to_close(client):
    body = client.get("/models/memory/preflight", params={"weights_gb": 6, "model_name": "Qwen"}).json()
    assert body["verdict"] == "refuse"
    assert body["available_gb"] == 3.0
    assert body["consumers"] == [{"name": "Chrome", "memory_gb": 4.2}]
    assert "Qwen" in body["message"]


def test_preflight_rejects_a_nonpositive_size(client):
    assert client.get("/models/memory/preflight", params={"weights_gb": 0}).status_code == 422
    assert client.get("/models/memory/preflight").status_code == 422


def test_loaded_models_and_unload_round_trip(client, monkeypatch, tmp_path):
    gguf = tmp_path / "Loaded.gguf"
    gguf.write_bytes(b"x" * 2048)
    closed = []

    class Native:
        def n_ctx(self):
            return 4096

        def close(self):
            closed.append(True)

    monkeypatch.setitem(llama_cpp_model._MODEL_CACHE, str(gguf), Native())

    listing = client.get("/models/memory/loaded").json()
    assert listing["available_gb"] == 3.0
    assert [model["name"] for model in listing["models"]] == ["Loaded"]
    assert listing["models"][0]["context_tokens"] == 4096

    assert client.post("/models/memory/unload", json={"cache_key": str(gguf)}).json() == {"unloaded": True}
    assert closed == [True]
    assert client.get("/models/memory/loaded").json()["models"] == []


def test_unloading_a_model_that_is_not_loaded_is_a_404(client):
    response = client.post("/models/memory/unload", json={"cache_key": "/not/loaded.gguf"})
    assert response.status_code == 404
