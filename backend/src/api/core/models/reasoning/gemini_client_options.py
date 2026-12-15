"""Single definition of the Gemini API version Basil talks to.

google-genai 3.x changed its default Gemini API version from v1beta to v1, and several models are served only on v1beta. Every place that builds a genai.Client uses this helper so the version is pinned once. Pinning is also correct on google-genai 2.x, whose default is already v1beta.
"""

from __future__ import annotations

from typing import Any

GEMINI_API_VERSION = "v1beta"


def build_gemini_http_options() -> Any:
    """Return google.genai.types.HttpOptions pinned to GEMINI_API_VERSION."""
    from google.genai import types as genai_types

    return genai_types.HttpOptions(api_version=GEMINI_API_VERSION)
