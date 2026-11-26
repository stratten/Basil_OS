"""A local model answers ``model_name`` like every API model does, so fallback paths that read it do not crash."""

from pathlib import Path

from api.core.models.models_registry import get_local_reasoning_models
from api.core.models.reasoning.llama_cpp_model import LlamaCppModel
from api.core.models.reasoning.model_runtime_profile import resolve_runtime_model_profile


def _model_at(path: Path) -> LlamaCppModel:
    model = LlamaCppModel.__new__(LlamaCppModel)
    model.model_path = path
    return model


def _registered_local_model() -> tuple[str, str]:
    for model_id, config in get_local_reasoning_models().items():
        on_disk_name = str(config.get("on_disk_name") or "").strip()
        if on_disk_name:
            return model_id, on_disk_name
    raise AssertionError("the registry lists no local reasoning model")


def test_a_registered_local_model_reports_its_registry_id():
    model_id, on_disk_name = _registered_local_model()

    model = _model_at(Path("/models") / f"{on_disk_name}.gguf")

    assert model.model_name == model_id
    assert resolve_runtime_model_profile(model).model_id == model_id


def test_an_unregistered_local_model_reports_its_file_name_instead_of_crashing():
    assert _model_at(Path("/models/some-custom-model.gguf")).model_name == "some-custom-model"


def test_the_model_name_can_still_be_assigned():
    model = _model_at(Path("/models/some-custom-model.gguf"))

    model.model_name = "assigned-id"

    assert model.model_name == "assigned-id"
