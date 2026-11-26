"""Native math-library thread policy for a backend that runs from source.

The packaged app's launcher (`build/scripts/start_backend.sh`) exports one thread for OpenMP, MKL, and OpenBLAS. A backend started from source (`dev.sh`, `poetry run uvicorn`) did not, so OpenBLAS and OpenMP spawned a worker per core that spun between the short math calls live transcription makes, and two live streams used 11 to 14 cores. The Live ASR CPU Load benchmark measured the same replay at 10.8 cores without these variables and 0.9 cores with them, with the same transcript accuracy.

This module imports only the standard library because `api/__init__.py` imports it before numpy, torch, or ctranslate2 load, and these variables are read when those libraries initialize.
"""

from __future__ import annotations

import os
from typing import Dict, MutableMapping, Optional

DISABLE_ENVIRONMENT_VARIABLE = "BASIL_DISABLE_NATIVE_THREAD_POLICY"

# Identical to the exports in build/scripts/start_backend.sh.
PACKAGED_THREAD_ENVIRONMENT = {
    "OMP_NUM_THREADS": "1",
    "MKL_NUM_THREADS": "1",
    "OPENBLAS_NUM_THREADS": "1",
}


def apply_packaged_thread_policy(environment: Optional[MutableMapping[str, str]] = None) -> Dict[str, str]:
    """Set the packaged app's thread variables that are not already set and return what was applied.

    A variable that is already present is left alone, so the packaged launcher and any developer override win. Setting `BASIL_DISABLE_NATIVE_THREAD_POLICY=1` turns the policy off.
    """
    target = os.environ if environment is None else environment
    if target.get(DISABLE_ENVIRONMENT_VARIABLE) == "1":
        return {}
    applied: Dict[str, str] = {}
    for name, value in PACKAGED_THREAD_ENVIRONMENT.items():
        if name not in target:
            target[name] = value
            applied[name] = value
    return applied
