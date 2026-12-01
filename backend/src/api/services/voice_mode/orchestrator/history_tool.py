"""The orchestrator's way back into Basil's own record: tasks, meetings, dictation, conversations and what was on screen, from any date. One small tool over the same retrieval service the agent tasks use, so a request that points outside the current session ("what did we decide about pricing in the March call") can be found by its words, not only by guessing a time range."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any, List, Optional

from langchain_core.tools import StructuredTool
from pydantic import BaseModel, ConfigDict, Field, field_validator

from api.services.agent_processing.tools.internal_basil_tools.unified_history_tool import refresh_memory_stream
from api.services.retrieval.contracts import RetrievalBrowseRequest, RetrievalDetailRequest, RetrievalSearchRequest
from api.services.retrieval.factory import get_unified_retrieval_service

from ..model_budget import VoiceBudget, default_voice_budget
from .tools import _as_list

logger = logging.getLogger(__name__)

TRUNCATION_NOTE = " Cut to fit: narrow with a date range, or open one record."
SOURCE_KINDS = ("agent_task", "transcription", "assistant_output", "scheduled_run", "conversation", "screen_block", "meeting", "imported_context")


class LookBackInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: Optional[str] = Field(
        default=None,
        max_length=300,
        description="Words to find, such as a topic, a name or a phrase. Searches everything Basil recorded, from any date. Omit it to list what happened in a time range instead.",
    )
    source_kinds: Optional[List[str]] = Field(
        default=None,
        max_length=8,
        description="Narrow to these kinds: agent_task, transcription, assistant_output, scheduled_run, conversation, screen_block, meeting, imported_context. Omit for everything.",
    )
    start_time: Optional[str] = Field(default=None, max_length=40, description="Start of a time range: an ISO date or time, or today, yesterday, this_week, last_week, this_month, last_month. Optional for a search.")
    end_time: Optional[str] = Field(default=None, max_length=40, description="End of the time range: an ISO date or time, or now.")
    open: Optional[str] = Field(default=None, max_length=200, description="To read one record in full, copy the open value from an earlier result, such as meeting:abc123.")
    transcript: bool = Field(default=False, description="With open on a meeting or recording: also read the start of its transcript.")
    just_finished: bool = Field(default=False, description="Set true when the user means something that just ended and it is missing from the results.")

    @field_validator("source_kinds", mode="before")
    @classmethod
    def _accept_text_list(cls, value: Any) -> Any:
        return _as_list(value)


def _json(payload: Any) -> str:
    return json.dumps(payload, ensure_ascii=False, default=str)


def fit_to_budget(text: str, limit: int) -> str:
    """Keep the answer inside the model's tool-result budget and still valid JSON: an oversized result becomes its first part plus a note, rather than a cut-off string."""
    if len(text) <= limit:
        return text
    kept = max(0, limit - 400)
    while True:
        cut = _json({"success": True, "cut": True, "note": TRUNCATION_NOTE.strip(), "text": text[:kept]})
        if len(cut) <= limit or kept == 0:
            return cut
        kept = max(0, kept - (len(cut) - limit))


def _clip(value: Any, limit: int) -> str:
    text = " ".join(str(value or "").split())
    return text if len(text) <= limit else text[: limit - 3] + "..."


def _open_value(record: dict) -> Optional[str]:
    kind, identifier = record.get("source_kind"), record.get("source_id")
    return f"{kind}:{identifier}" if kind and identifier else None


def _with_open(browsed: Any) -> Any:
    """Give every listed event the same open value a search hit carries, so one copy-and-paste opens it."""
    if isinstance(browsed, dict) and isinstance(browsed.get("events"), list):
        browsed["events"] = [{**event, "open": _open_value(event)} if isinstance(event, dict) and _open_value(event) else event for event in browsed["events"]]
    return browsed


def _slim_hit(hit: dict, excerpt_chars: int) -> dict:
    return {
        "open": _open_value(hit),
        "kind": hit.get("source_kind"),
        "when": hit.get("occurred_at"),
        "title": _clip(hit.get("title"), 120),
        "excerpt": _clip(hit.get("excerpt"), excerpt_chars),
    }


FILLER_WORDS = frozenset({"the", "a", "an", "one", "ones", "that", "this", "those", "these", "it", "thing", "things", "stuff", "with", "about", "from", "and", "for", "uh", "um", "was", "were", "had", "have", "which", "what", "who", "when", "where", "something", "anything", "whatever", "last", "time", "other"})


def _has_content_word(query: str) -> bool:
    """A search for only filler such as "the one with the" matches everything and nothing, so it is refused before it reaches the index."""
    words = re.findall(r"[\w'-]+", query.lower())
    return any(len(word) >= 3 and word not in FILLER_WORDS for word in words)


def _kinds(source_kinds: Optional[List[str]]) -> Optional[list[str]]:
    chosen = [kind for kind in (source_kinds or []) if kind in SOURCE_KINDS]
    return chosen or None


def create_look_back_tool(budget: Optional[VoiceBudget] = None) -> StructuredTool:
    """Built per turn for the model that will read the result, so how many records come back, how long each excerpt is and how much one result may weigh all follow that model's own prompt budget."""
    sizes = budget or default_voice_budget()

    async def look_back(
        query: Optional[str] = None,
        source_kinds: Optional[List[str]] = None,
        start_time: Optional[str] = None,
        end_time: Optional[str] = None,
        open: Optional[str] = None,
        transcript: bool = False,
        just_finished: bool = False,
    ) -> str:
        try:
            if just_finished:
                await refresh_memory_stream()
            service = get_unified_retrieval_service()
            if open:
                open_kind, _, open_id = open.partition(":")
                if not (open_kind.strip() and open_id.strip()):
                    return _json({"success": False, "error": "open must be copied from an earlier result, in the form kind:id."})
                open_kind, open_id = open_kind.strip(), open_id.strip()
                sections = ("metadata", "analyses", "transcript") if transcript else ("metadata", "analyses")
                detail = await asyncio.to_thread(service.detail, RetrievalDetailRequest(source_kind=open_kind, source_id=open_id, sections=sections, transcript_limit=sizes.tool_result_chars // 2))
                return fit_to_budget(_json(detail), sizes.tool_result_chars)
            if (query or "").strip():
                if not _has_content_word(query):
                    return _json({"success": False, "error": "Those words are too vague to search for. Ask the user what they mean instead of searching."})
                found = await asyncio.to_thread(service.search, RetrievalSearchRequest(query=query.strip(), source_kinds=_kinds(source_kinds), start=start_time, end=end_time, mode="hybrid", limit=sizes.lookup_results))
                results = [_slim_hit(hit, sizes.excerpt_chars) for hit in found.get("results", [])]
                return fit_to_budget(_json({"success": bool(found.get("success", True)), "query": query.strip(), "count": len(results), "truncated": bool(found.get("truncated")), "results": results,
                                   "note": "No match in what Basil recorded." if not results else "To read more, call again with open set to a result's open value."}), sizes.tool_result_chars)
            browsed = await asyncio.to_thread(service.browse, RetrievalBrowseRequest(source_kinds=_kinds(source_kinds), start=start_time or "today", end=end_time, limit=sizes.lookup_results * 2, view="compact", max_output_chars=sizes.tool_result_chars))
            return fit_to_budget(_json(_with_open(browsed)), sizes.tool_result_chars)
        except Exception as exc:
            logger.warning("Voice orchestrator history lookup failed: %s", exc, exc_info=True)
            return _json({"success": False, "error": "The history lookup failed. Tell the user, or offer to start a task that looks for it."})

    return StructuredTool.from_function(
        coroutine=look_back,
        name="look_back",
        description=(
            "Find anything Basil recorded, from any date, including before this session: past tasks and their results, meetings, dictation, conversations and what was on screen. "
            "Give query to search by words; omit it to list a time range. Read one record in full by passing a result's open value as open. "
            "Use it only when the user clearly asks a question about the past. When the user asks you to do something, such as find, send, make or change, start a task instead of looking first. A request for a detailed breakdown, a full report or an analysis is something to do, not a question: call start_agent_task and do not look anything up yourself. Never search for words you did not hear. If it cannot find it, offer to start a task that searches harder."
        ),
        args_schema=LookBackInput,
    )
