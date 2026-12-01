"""Limits for a small structured model call that follow from the model itself: how many tokens it may write and how long the call may take. A fixed token count or timeout fits one model on one machine, and truncates or abandons a reasoning model that spends its output thinking, so both are derived from the model's own registry entry."""

from __future__ import annotations

from typing import Any

from api.core.models.reasoning.model_runtime_profile import get_langchain_max_output_tokens, resolve_runtime_model_profile

# The slowest generation speed a working model is assumed to keep up, in tokens a second. A call is given the time to write its whole output budget at this speed, so a model that thinks at length is not cut off mid-answer, and one that is slower than this is treated as unavailable rather than waited on indefinitely.
SLOW_TOKENS_PER_SECOND = 20.0
# The shortest a call is ever given, which is what these calls were always given, and the longest, which is the most a whole voice turn is allowed.
FLOOR_CALL_SECONDS = 15.0
CEILING_CALL_SECONDS = 120.0


def structured_output_tokens(model: Any) -> int:
    """The most the model itself can emit, from its registry entry, or the repository's conservative default when it declares none. A reasoning model spends part of its output on thinking before it answers, so a budget sized for the answer alone fails the call. A model stops when it is done, so the ceiling costs nothing for one that answers directly."""
    return get_langchain_max_output_tokens(resolve_runtime_model_profile(model), model)


def structured_call_seconds(output_tokens: int) -> float:
    """How long a call to a model with this output budget may take before it is abandoned."""
    return max(FLOOR_CALL_SECONDS, min(CEILING_CALL_SECONDS, output_tokens / SLOW_TOKENS_PER_SECOND))
