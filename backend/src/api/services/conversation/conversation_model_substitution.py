"""Records which model really answered a reply when the model the user selected could not be used."""

from __future__ import annotations

from typing import Any, Dict, Optional, Tuple

from ..model_usage_service import ModelSubstitution

MODEL_SUBSTITUTION_METADATA_KEY = "model_substitution"


def describe_model_substitution(
    model: Any,
    substitution: Optional[ModelSubstitution],
) -> Tuple[Optional[str], Dict[str, Any]]:
    """Return the id of the model that really answered and the message metadata that explains the swap.

    Both are empty when the selected model was used. The metadata holds the requested model id, the reason it was unavailable, and the answering model id.
    """
    if substitution is None:
        return None, {}
    raw_name = getattr(model, "model_name", None)
    answering_model_id = raw_name.strip() if isinstance(raw_name, str) and raw_name.strip() else None
    details: Dict[str, Any] = {
        "requested_model_id": substitution.requested_model_id,
        "reason": substitution.reason,
    }
    if answering_model_id:
        details["answered_model_id"] = answering_model_id
    return answering_model_id, {MODEL_SUBSTITUTION_METADATA_KEY: details}


def with_answering_model(substitution_metadata: Dict[str, Any], answering_model_id: str) -> Dict[str, Any]:
    """Return the substitution metadata updated to name a different answering model, such as the local retry model."""
    details = substitution_metadata.get(MODEL_SUBSTITUTION_METADATA_KEY)
    if not isinstance(details, dict):
        return substitution_metadata
    return {MODEL_SUBSTITUTION_METADATA_KEY: {**details, "answered_model_id": answering_model_id}}
