"""Tells a client whether speech can be transcribed before the person starts talking."""

import logging
from typing import Any, Dict

from fastapi import APIRouter, Depends

from api.core.models.preferences import Preferences
from api.core.services.model_service import ModelService, get_model_service
from api.services.transcription.readiness import check_transcription_readiness


logger = logging.getLogger(__name__)
router = APIRouter()


@router.get("/transcription/readiness")
def get_transcription_readiness(model_service: ModelService = Depends(get_model_service)) -> Dict[str, Any]:
    """Whether the saved transcription model is installed, and one model to switch to or download when it is not.

    This reads the saved choice and the installed-models map only. It loads no model and starts no download. A failure to read either is reported as ready, because an unreadable state is not evidence that speech will fail and the transcription itself still reports its own error.
    """
    try:
        preferences = Preferences.load()
        installed_models = model_service.model_downloader.get_installed_models()
        readiness = check_transcription_readiness(
            selected_model=preferences.models.transcription_model,
            use_api_models=preferences.models.use_api_transcription_models,
            installed_models=installed_models,
        )
        return readiness.as_dict()
    except Exception as exc:
        logger.warning("Transcription readiness check could not run: %s", exc)
        return {"ready": True, "code": "unknown", "selected_model": "", "message": "", "installed_alternative": None, "recommended": None}
