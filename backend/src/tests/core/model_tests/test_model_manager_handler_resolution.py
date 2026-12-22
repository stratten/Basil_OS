"""A local registry entry loads through its own handler, whatever its provider prefix is."""

import asyncio

import pytest

from api.core.models.models_registry import get_local_reasoning_models
from api.core.services.model_service import ModelService


def _a_model_id_for_each_local_provider_prefix() -> dict:
    """One local registry model id for each provider prefix, such as Google, Microsoft, Mistral, HuggingFace and Qwen."""
    found = {}
    for model_id, config in get_local_reasoning_models().items():
        if config.get("location") == "local":
            found.setdefault(model_id.split("-", 1)[0], model_id)
    return found


@pytest.fixture
def model_service(tmp_path):
    service = ModelService(tmp_path)
    service.initialize()
    return service


def test_every_local_provider_prefix_gets_past_the_type_lookup(model_service):
    prefixes = _a_model_id_for_each_local_provider_prefix()
    # The prefixes with no class registered under their own name are the ones that used to fail with "Unknown model type".
    assert {"Google", "Microsoft", "Mistral", "HuggingFace"} <= set(prefixes)

    async def attempt_every_load():
        for prefix, model_id in prefixes.items():
            try:
                await model_service.model_manager.load_model(model_id, prefix)
            except ValueError as error:
                pytest.fail(f"{model_id} failed on its provider type {prefix}: {error}")
            except Exception:
                # An empty models folder makes the load fail at the file check or in the loader, which is after the type lookup this test pins.
                pass

    asyncio.run(attempt_every_load())


def test_a_type_with_no_registry_entry_still_fails_as_an_unknown_type(model_service):
    with pytest.raises(ValueError, match="Unknown model type: Nowhere"):
        asyncio.run(model_service.model_manager.load_model("Nowhere-not-a-model", "Nowhere"))
