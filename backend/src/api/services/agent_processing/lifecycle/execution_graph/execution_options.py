"""Generic request-level execution-control flags, model-driven surface escalation judgment, surface context prompting, and ephemeral task promotion/pruning."""

from __future__ import annotations

import json
import logging
import threading
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional, Set

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)

logger = logging.getLogger(__name__)

SURFACE_STEERING_SESSION_TYPE = "surface_steering"
EPHEMERAL_PRUNE_AGE_HOURS = 24

# In-memory registry of active unpromoted surface_steering task IDs so WebSocket broadcasters can drop intermediate run events in O(1) without hitting SQLite on every streaming token or heartbeat.
_SURFACE_STEERING_LOCK = threading.Lock()
_SURFACE_STEERING_TASK_IDS: Set[str] = set()

# Surface-owned events that must always reach BasilBoard even while the driving steering task stays hidden from the AgentTaskResult widget.
_SURFACE_STEERING_PASSTHROUGH_EVENTS = frozenset({
    "graph_view_steered",
    "entity_graph_updated",
    "graph_delegation_proposed",
    "graph_reply_drafted",
})


def register_surface_steering_task(agent_task_id: Optional[str]) -> None:
    """Mark a newly submitted agent_task_id as an unpromoted surface_steering run."""
    if not isinstance(agent_task_id, str) or not agent_task_id.strip():
        return
    with _SURFACE_STEERING_LOCK:
        _SURFACE_STEERING_TASK_IDS.add(agent_task_id.strip())


def unregister_surface_steering_task(agent_task_id: Optional[str]) -> None:
    """Remove a task ID from the hidden surface_steering registry (e.g. after promotion to a normal chain)."""
    if not isinstance(agent_task_id, str) or not agent_task_id.strip():
        return
    with _SURFACE_STEERING_LOCK:
        _SURFACE_STEERING_TASK_IDS.discard(agent_task_id.strip())


def is_surface_steering_task(
    agent_task_id: Optional[str],
    root_task_id: Optional[str] = None,
) -> bool:
    """Return True if either agent_task_id or root_task_id belongs to an active unpromoted surface_steering task."""
    with _SURFACE_STEERING_LOCK:
        if isinstance(agent_task_id, str) and agent_task_id.strip() in _SURFACE_STEERING_TASK_IDS:
            return True
        if isinstance(root_task_id, str) and root_task_id.strip() in _SURFACE_STEERING_TASK_IDS:
            return True
    return False


def prepare_surface_steering_broadcast(message_data: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Tag WebSocket payloads belonging to active surface_steering runs without suppressing them.

    Returns:
        - message_data unchanged for non-steering tasks and surface-owned events (`graph_view_steered`, `entity_graph_updated`, `graph_delegation_proposed`, `graph_reply_drafted`);
        - a shallow copy tagged with `session_type='surface_steering'` for every task lifecycle/progress/result event so the originating UI surface (e.g. Pensieve) can display live granular progress while unrelated task boards naturally ignore non-board tasks.
    """
    if not isinstance(message_data, dict):
        return message_data
    event_type = str(message_data.get("event_type") or message_data.get("type") or "")
    if event_type in _SURFACE_STEERING_PASSTHROUGH_EVENTS:
        return message_data
    agent_task_id = message_data.get("agent_task_id")
    root_task_id = message_data.get("root_task_id")
    is_steering = (
        message_data.get("session_type") == SURFACE_STEERING_SESSION_TYPE
        or is_surface_steering_task(
            agent_task_id if isinstance(agent_task_id, str) else None,
            root_task_id if isinstance(root_task_id, str) else None,
        )
    )
    if not is_steering:
        return message_data
    if message_data.get("session_type") == SURFACE_STEERING_SESSION_TYPE:
        return message_data
    tagged = dict(message_data)
    tagged["session_type"] = SURFACE_STEERING_SESSION_TYPE
    return tagged

_ESCALATION_DECISION_MAX_TOKENS = 250


@dataclass(frozen=True)
class SurfaceSteeringDecision:
    """The agent model's judgment on whether a surface-context request must escalate to the full pipeline."""

    escalate: bool
    reason: str


def extract_execution_options(context: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Read execution_options from top-level context or accumulated_artifacts."""
    if not isinstance(context, dict):
        return {}
    opts = context.get("execution_options")
    if isinstance(opts, dict):
        return opts
    artifacts = context.get("accumulated_artifacts")
    if isinstance(artifacts, dict) and isinstance(artifacts.get("execution_options"), dict):
        return artifacts["execution_options"]
    return {}


def extract_surface_context(context: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Read surface_context from execution_options or top-level context."""
    opts = extract_execution_options(context)
    if isinstance(opts.get("surface_context"), dict):
        return opts["surface_context"]
    if isinstance(context, dict) and isinstance(context.get("surface_context"), dict):
        return context["surface_context"]
    return {}


async def decide_surface_steering_escalation(
    model: Any,
    user_request: str,
    surface_context: Optional[Dict[str, Any]] = None,
) -> SurfaceSteeringDecision:
    """Ask the reasoning model whether a surface-originated request requires full-pipeline escalation.

    Escalation is always decided semantically by the model using the request and active surface context—never by regex or keyword matching. Any missing model, missing context, or unparseable decision fails safe to escalate=True so real work is never trapped in the stripped-down steering path.
    """
    text = (user_request or "").strip()
    if not text or not isinstance(surface_context, dict) or not surface_context:
        return SurfaceSteeringDecision(escalate=True, reason="Missing user request or active surface context.")

    if model is None:
        return SurfaceSteeringDecision(escalate=True, reason="No reasoning model available for escalation judgment.")

    from .agent_json_decision import parse_json_object_response
    from .agent_model_caller import call_agent_model_with_messages

    surface = str(surface_context.get("surface") or "ui_surface").strip()
    current_spec = surface_context.get("current_spec")
    recent_turns = surface_context.get("recent_turns") or []

    context_lines = [f"ACTIVE SURFACE: {surface}"]
    if isinstance(current_spec, dict) and current_spec:
        context_lines.append(f"CURRENT VIEW SPEC: {json.dumps(current_spec, ensure_ascii=False, default=str)[:1200]}")
    if isinstance(recent_turns, list) and recent_turns:
        context_lines.append(f"RECENT SURFACE TURNS: {json.dumps(recent_turns[-4:], ensure_ascii=False, default=str)[:700]}")

    system_message = (
        "You decide whether a user request submitted from an interactive Basil UI surface can be completely satisfied by lightweight, read-only view steering, OR whether it must escalate to Basil's full agent pipeline (saved skills, standing rules, durable task visibility, external connectors, and mutations).\n\n"
        "Choose escalate=false ONLY when the request is purely read-only reshaping or inspection of the existing data in this UI view—for example: filtering, focusing on an existing item, changing layout (table, cards, 2D, 3D), grouping, sorting, resetting the view, or answering a quick question strictly from what is already in the graph.\n\n"
        "What this view can already do without any agent: filter by item type, work state, waiting-on-the-user, archived tasks, and search text; focus on one item and its linked neighborhood; keep only items linked to a named item; change layout, grouping, and sorting; style items conditionally with render rules (color, glow, size, opacity); save the view; and answer questions from what the view contains. A request that asks to see a STATE or condition of existing items (for example what is waiting on the user, overdue, stale, or done) is satisfied by those capabilities and must not escalate. The deliverable of a request made from a view is the view itself, not files or documents.\n\n"
        "Choose escalate=true whenever the request requires or implies anything beyond pure read-only view reshaping, including: creating/defining/editing/linking/merging entities or attributes, scanning historical tasks/meetings/transcripts to discover and connect unlinked items, fetching or refreshing external systems (email, calendar, CRM, Linear, Slack, web, etc.), drafting or sending messages, creating tasks/to-dos/reminders, delegating or running follow-up work, or whenever you are uncertain whether read-only view steering is sufficient.\n\n"
        "Judge intent semantically using the request and recent turns. Respond with ONLY a JSON object and no other text:\n"
        '{"escalate": true or false, "reason": "<one short sentence>"}'
    )
    user_message = (
        "\n".join(context_lines)
        + f"\n\nUSER REQUEST:\n{text}\n\n"
        + "Should this request escalate to the full agent pipeline?"
    )

    try:
        response_text = await call_agent_model_with_messages(
            model,
            [
                {"role": "system", "content": system_message},
                {"role": "user", "content": user_message},
            ],
            enable_web_search=False,
            max_tokens=_ESCALATION_DECISION_MAX_TOKENS,
        )
    except Exception as exc:
        logger.warning("Surface escalation judgment failed; escalating safely. error=%s", exc)
        return SurfaceSteeringDecision(escalate=True, reason="Escalation judgment call failed.")

    try:
        payload = parse_json_object_response(response_text)
    except (TypeError, json.JSONDecodeError) as exc:
        preview = (str(response_text) or "").strip().replace("\n", "\\n")[:240]
        logger.info("Surface escalation judgment returned non-JSON; escalating safely. error=%s preview=%r", exc, preview)
        return SurfaceSteeringDecision(escalate=True, reason="Model escalation response was not valid JSON.")

    escalate_raw = payload.get("escalate")
    reason = str(payload.get("reason") or "").strip() or "No reason provided."
    if not isinstance(escalate_raw, bool):
        logger.info("Surface escalation judgment missing boolean 'escalate'; escalating safely. payload=%r", payload)
        return SurfaceSteeringDecision(escalate=True, reason="Model escalation response lacked a boolean decision.")

    return SurfaceSteeringDecision(escalate=escalate_raw, reason=reason)


def build_surface_context_prompt_section(surface_context: Optional[Dict[str, Any]], *, delegation_gated: bool = False) -> str:
    """Build a compact prompt block describing the user's active UI surface (e.g. Pensieve Constellation/Tracker)."""
    if not isinstance(surface_context, dict) or not surface_context:
        return ""
    surface = str(surface_context.get("surface") or "ui_surface").strip()
    instance_id = str(surface_context.get("surface_instance_id") or "").strip()
    saved_view_id = str(surface_context.get("saved_view_id") or "").strip()
    current_spec = surface_context.get("current_spec")
    recent_turns = surface_context.get("recent_turns") or []

    import json as _json

    lines = [
        f"\n\nACTIVE UI SURFACE CONTEXT ({surface}):",
        "The user submitted this request while looking directly at this view.",
    ]
    if instance_id:
        lines.append(f"- surface_instance_id: {instance_id}")
    if saved_view_id:
        lines.append(f"- saved_view_id: {saved_view_id}")
    if isinstance(current_spec, dict):
        # The scope fields are listed separately because the spec below is truncated and they are usually its last keys.
        visible_scope = {
            key: current_spec[key]
            for key in (
                "focus_entity_id",
                "max_hops",
                "filter_linked_entity_ids",
                "search_query",
                "entity_types",
                "work_states",
                "hide_finished",
                "active_within_days",
                "field_filters",
                "attribute_filters",
                "waiting_on_user_only",
                "include_archived_tasks",
            )
            if current_spec.get(key)
        }
        if visible_scope:
            lines.append(f"- visible_scope: {_json.dumps(visible_scope, ensure_ascii=False, default=str)[:600]}")
        lines.append(f"- current_view_spec: {_json.dumps(current_spec, ensure_ascii=False, default=str)[:1400]}")
        lines.append(
            "- current_view_spec describes exactly what is on screen right now, including any focused solar system (focus_entity_id with max_hops) and any linked-item filter (filter_linked_entity_ids), as summarized in visible_scope. When the user asks about what is visible, shown, or filtered (for example, to summarize the open items in this view), call work_ledger(action='query_view', view_spec=current_view_spec) and answer from that result instead of querying the whole graph. Steering this view changes what is shown; answering a question about it does not require steer_view."
        )
    if isinstance(recent_turns, list) and recent_turns:
        compact_turns = recent_turns[-4:]
        lines.append(f"- recent_surface_turns: {_json.dumps(compact_turns, ensure_ascii=False, default=str)[:700]}")
    lines.append(
        "- The user is looking directly at this Basil UI view (not an external browser or desktop app). If the user wants to reshape, filter, focus, group, apply conditional visual styling (via view_spec.render_rules for color, glow, scale, or opacity), or change layout on this view, resolve any named entity via work_ledger(action='find_related_work' or 'query_view') if needed, call work_ledger(action='steer_view', view_spec=..., reason='1-sentence summary') so the view updates live immediately, and STOP right after steer_view succeeds with a brief 1-sentence confirmation. Do NOT inspect desktop windows, open browsers, or run AppleScript or shell commands to locate this view."
    )
    lines.append(
        "- A state or condition of existing items (waiting on the user, overdue, open, done, stale) is a filter or render rule on the view (work_states, hide_finished to leave out done and canceled items while keeping people and topics, active_within_days for recent activity such as tasks with a turn in the last four days, field_filters for a condition on any field such as no activity in the last two months (field 'activity', op 'older_than_days') or due before a date, attribute_filters for the fields the user defined, waiting_on_user_only, render_rules, and field_matches inside a render rule to style items by any field), never an entity. The view spec can already filter by state, by recent activity, and by any field, so those requests are steer_view or query_view calls, never an agent to delegate. Do not create entities, hub types, or attributes to represent a state."
    )
    lines.append(
        "- Apply every condition in the user's request to the view. Use sort_by only to order the items, never as a stand-in for a condition such as an age or a date range: express that with field_filters. If part of the request still cannot be expressed in the view spec, say which part in your one-sentence reply instead of applying the rest silently."
    )
    lines.append(
        "- Create a hub entity only for a real-world subject that items should be grouped around and that does not exist yet, such as a client, project, person, or topic. If the user asks to graph or map such a subject that does not exist or is sparsely linked, check work_ledger(action='list_schema'), reuse or define a hub entity type, create/resolve the entity, run work_ledger(action='sweep_entity_links') once to link matching local history automatically, and then steer_view (and optionally save_view with refresh_kind='local_derived')."
    )
    lines.append(
        "- The deliverable of a request made from this view is the view itself. Do not create files, CSV exports, documents, or reports to answer it: steer or query the view and answer in chat."
    )
    lines.append(
        "- If the user wants to answer an item that is waiting on them (an agent task or checklist item), call work_ledger(action='draft_reply', target_entity_id=<the item's entity id>, draft_text=<the reply>) so the user can edit and send it from the view. Never send a reply yourself."
    )
    if delegation_gated:
        lines.append(
            "- The user asked to approve before Basil starts agents or uses other tools from this view, so you may only use work_ledger. If the request needs an agent, external systems, or other tools, call work_ledger(action='propose_delegation', delegation_prompt=<a complete, self-contained instruction for the agent>, reason=<one sentence>) and tell the user in one sentence that you offered to start it. Do not attempt the work yourself."
        )
    else:
        lines.append(
            "- If the user asks to refresh external data, create or edit entities, or kick off follow-up actions or delegation, use your full Basil tools and connectors normally."
        )
    return "\n".join(lines) + "\n"


def promote_ephemeral_task_sync(
    db_path: str,
    *,
    agent_task_id: Optional[str],
    root_task_id: Optional[str] = None,
) -> bool:
    """Promote an ephemeral surface_steering task to a normal visible 'chain' task when it escalates to real work."""
    ids = [tid for tid in (agent_task_id, root_task_id) if tid]
    if not ids:
        return False
    for tid in ids:
        unregister_surface_steering_task(tid)
    try:
        with get_sync_connection(db_path) as conn:
            ph = ",".join("?" for _ in ids)
            cur = conn.execute(
                f"""
                UPDATE agent_tasks
                SET session_type = 'chain'
                WHERE id IN ({ph}) AND session_type = ?
                """,
                (*ids, SURFACE_STEERING_SESSION_TYPE),
            )
            conn.commit()
            return cur.rowcount > 0
    except Exception:
        logger.debug("Failed to promote ephemeral task %s", agent_task_id, exc_info=True)
        return False


def prune_expired_ephemeral_tasks_sync(
    db_path: str,
    *,
    max_age_hours: int = EPHEMERAL_PRUNE_AGE_HOURS,
) -> int:
    """Delete unpromoted surface_steering tasks older than max_age_hours."""
    cutoff = (datetime.now(timezone.utc) - timedelta(hours=max(1, int(max_age_hours)))).strftime("%Y-%m-%dT%H:%M:%S")
    try:
        with get_sync_connection(db_path) as conn:
            cur = conn.execute(
                """
                DELETE FROM agent_tasks
                WHERE session_type = ?
                  AND timestamp < ?
                  AND status IN ('completed', 'failed', 'canceled')
                """,
                (SURFACE_STEERING_SESSION_TYPE, cutoff),
            )
            conn.commit()
            return cur.rowcount
    except Exception:
        logger.debug("Failed to prune expired surface_steering tasks", exc_info=True)
        return 0
