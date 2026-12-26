"""Build the single final-narrative prompt shared by every memory source.

One prompt and one output contract makes the narrative consistent across sources. Source adapters decide when an event is terminal before it reaches the model; the model describes that final event and never controls its lifecycle.

The contract covers length as well as shape. MAX_NARRATIVE_CHARS is stated to the model here and enforced by the synthesizer on the reply, because entries are meant to stay succinct; detail beyond that is read from the source record.
"""

from __future__ import annotations

import json
from typing import Any, Dict, Optional

# The gathered context can be large (an agent task's result_data especially);
# cap what reaches the model so a single row cannot blow the context window.
CONTEXT_MAX_CHARS = 6000
GRAPH_CATALOG_MAX_CHARS = 2200

# The stored-narrative length contract. It lives here, beside the instruction
# that states it, and the synthesizer imports it to validate against; keeping one
# constant means a model can never be rejected against a limit it was not told.
# (The reverse direction would be an import cycle: synthesizer imports prompt.)
MAX_NARRATIVE_CHARS = 600

# Each hint names the subject of the summary, not the machinery that captured it.
# "a voice/audio transcription" invited narrating that transcription succeeded,
# which cost roughly a third of every summary and, across a stream dominated by
# dictation, would have made "capture worked" the loudest recurring signal.
_KIND_HINTS = {
    "agent_task": (
        "an autonomous agent task run, possibly multi-step; summarize what the "
        "agent did and what it produced"
    ),
    "transcription": (
        "something you said out loud; summarize what you said, not that audio was "
        "captured or converted to text"
    ),
    "assistant_output": (
        "an assistant response to your request; summarize what the response "
        "actually said or concluded"
    ),
    "scheduled_run": (
        "a scheduled agent task execution; summarize what it did and what it "
        "produced"
    ),
    "conversation_turn": (
        "one user message and its completed, failed, or canceled assistant response; "
        "summarize the exchange and its terminal outcome"
    ),
    "screen_block": (
        "a block of on-screen activity captured over a span of time; summarize "
        "what you were working on"
    ),
    "meeting": (
        "a recorded meeting or call; summarize what it was about and its "
        "substantive outcome, drawing on the transcript and any analysis "
        "provided"
    ),
}


def _bounded_json(value: Any) -> str:
    try:
        encoded = json.dumps(value, ensure_ascii=False, default=str, indent=2)
    except (TypeError, ValueError):
        encoded = str(value)
    if len(encoded) <= CONTEXT_MAX_CHARS:
        return encoded
    return encoded[:CONTEXT_MAX_CHARS] + "\n... [truncated]"


def _bounded_catalog_json(catalog: Dict[str, Any]) -> str:
    compact = {
        "allowed_entity_types": catalog.get("allowed_entity_types") or ["topic", "concept"],
        "existing_conceptual_entities": catalog.get("conceptual_entities") or [],
        "active_work_items": catalog.get("active_work") or [],
        "already_linked": catalog.get("existing_links") or [],
    }
    try:
        encoded = json.dumps(compact, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        encoded = str(compact)
    if len(encoded) <= GRAPH_CATALOG_MAX_CHARS:
        return encoded
    return encoded[:GRAPH_CATALOG_MAX_CHARS] + "... [truncated]"


def build_prompt(
    entry: Dict[str, Any],
    context: Dict[str, Any],
    *,
    graph_catalog: Optional[Dict[str, Any]] = None,
) -> str:
    kind = str(entry.get("source_kind") or "event")
    hint = _KIND_HINTS.get(kind, "an application event")
    header = {
        "type": kind,
        "title": entry.get("title"),
        "occurred_at": entry.get("occurred_at"),
        "status": entry.get("source_status"),
        "outcome": entry.get("outcome"),
        "card_summary": entry.get("summary"),
        "metadata": entry.get("payload"),
    }
    if graph_catalog is None:
        json_schema_block = (
            "Provide your answer as a JSON object with exactly this structure:\n"
            "{\n"
            f'  "narrative": "Two to four sentences, under {MAX_NARRATIVE_CHARS} '
            'characters, of the substantive event or intent recorded"\n'
            "}\n\n"
        )
        catalog_section = ""
        graph_guidelines = ""
    else:
        allowed_types = graph_catalog.get("allowed_entity_types") or ["topic", "concept"]
        allowed_types_expr = "|".join(str(t) for t in allowed_types if str(t or "").strip()) or "topic|concept"
        json_schema_block = (
            "Provide your answer as a JSON object with this structure (omit or leave link arrays empty when no grounded entities or links apply):\n"
            "{\n"
            f'  "narrative": "Two to four sentences, under {MAX_NARRATIVE_CHARS} '
            'characters, of the substantive event or intent recorded",\n'
            f'  "conceptual_links": [{{"entity_type": "{allowed_types_expr}", "display_name": "Canonical Name", "existing_entity_id": "optional id from catalog", "edge_type": "belongs_to|about|relates_to|depends_on|blocks", "confidence": 0.9, "reason": "short grounded evidence"}}],\n'
            '  "work_links": [{"target_entity_id": "exact id from active_work_items", "edge_type": "relates_to|depends_on|blocks|annotates", "confidence": 0.85, "reason": "short grounded evidence"}],\n'
            '  "attributes": [{"attr_key": "severity|priority|effort|due_at", "value": "low|medium|high|critical or 1-10 or YYYY-MM-DD", "confidence": 0.85, "reason": "short grounded evidence"}]\n'
            "}\n\n"
        )
        graph_guidelines = (
            "9. For conceptual_links, prefer reusing an existing_entity_id and display_name from EXISTING WORK GRAPH CATALOG rather than creating near-duplicates; never invent generic labels like 'Client', 'Project', or 'Task', and NEVER create conceptual hub entities for raw external ticket/request/issue IDs (such as REQ-2026-1061, INC-1234, JIRA-456, PR numbers, or email message IDs); a conceptual hub must be durable and shared, meaning something many separate pieces of work could link to over time (a client, a project, an initiative, a recurring subject), so NEVER create one for a single step, redo, fix, or one-off deliverable inside a project (such as 'shot 9 redo' or 'fix the footer typo'): that belongs on the work item, not in the graph as a hub\n"
            "10. For work_links, ONLY use target_entity_id values that appear verbatim in active_work_items; never guess IDs\n"
            "11. Calibrate confidence honestly: >= 0.80 only for explicit, unmistakable evidence; 0.55-0.79 for plausible inferences; omit weak guesses\n"
            "12. Never propose a link to an entity that already appears in already_linked, under any edge_type: one link per entity is enough, so do not add an about link beside an existing relates_to link, or the reverse\n"
            "13. For attributes, effort is the estimated size of the work the record describes, on a scale from 1 (trivial) to 10 (a major undertaking). It is a judgment of how much work something takes and never a count of items, fixes, steps, files, or decisions: a record that lists eight proposed fixes says nothing about effort by itself. Give an effort only when the record supports sizing the work, and make the reason say what makes the work that large. priority and severity likewise describe importance and impact, never quantity\n"
        )
        catalog_section = f"\nEXISTING WORK GRAPH CATALOG:\n{_bounded_catalog_json(graph_catalog)}\n"

    return (
        "You summarize a single item from a personal activity log. This item is "
        f"{hint}.\n\n"
        "Write a concise, faithful narrative of the substance recorded here. "
        "Describe what happened or what the record expresses - such as a request, "
        "question, decision, or stated intent. State what was produced or concluded "
        "only when the source material supports it. Do not claim that a requested "
        "action was completed merely because it was requested, and do not describe "
        "how the item was captured or processed. Address the user "
        f'as "you". Two to four sentences, under {MAX_NARRATIVE_CHARS} characters '
        "in total. Do not try to be comprehensive: anything needing more detail than this is read "
        "from the source record instead.\n\n"
        "This is a terminal memory event. Describe its actual outcome faithfully, "
        "including a failure or cancellation when recorded, but do not decide "
        "whether it remains open.\n\n"
        f"{json_schema_block}"
        "IMPORTANT GUIDELINES:\n"
        '1. Address the user as "you" and describe the substantive event or intent; distinguish a request from its outcome\n'
        f"2. Keep the narrative under {MAX_NARRATIVE_CHARS} characters; a longer one is rejected\n"
        "3. Never mention how the item was captured or processed: no tool or model "
        "names, no durations, no character counts, and not whether it succeeded or "
        "failed. All of that is recorded separately. Write only what happened\n"
        "4. Do not invent detail that is not present in the source material\n"
        "5. Do not include reasoning, planning, or commentary outside the JSON object\n"
        "6. Do not use markdown code blocks or backticks - return raw JSON only\n"
        "7. Return exactly one JSON object; do not emit a second one\n"
        "8. Return valid JSON that can be parsed programmatically\n"
        f"{graph_guidelines}\n"
        "ITEM HEADER:\n"
        f"{_bounded_json(header)}\n\n"
        "SOURCE MATERIAL:\n"
        f"{_bounded_json(context)}\n"
        f"{catalog_section}"
    )
