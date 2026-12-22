"""Work-ledger actions that put a proposal or a draft in front of the user on their open Pensieve surface. Neither action performs the work: the user starts the delegation or sends the reply."""

from __future__ import annotations

import json
import logging
from typing import Any, Dict, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.entity_graph import EntityGraphError

logger = logging.getLogger(__name__)

GRAPH_DELEGATION_PROPOSED_EVENT = "graph_delegation_proposed"
GRAPH_REPLY_DRAFTED_EVENT = "graph_reply_drafted"
MAX_DELEGATION_PROMPT_CHARS = 8000
MAX_DRAFT_CHARS = 4000
# Entity types a reply can be sent to: an agent task (note, answer, or follow-up) and a checklist item (a decision).
REPLYABLE_ENTITY_TYPES = frozenset({"agent_task", "checklist_item"})


def _resolve_instance_id(surface_instance_id: Optional[str], surface_ctx: Dict[str, Any]) -> Optional[str]:
    return (surface_instance_id or "").strip() or str(surface_ctx.get("surface_instance_id") or "").strip() or None


async def _broadcast(payload: Dict[str, Any]) -> None:
    try:
        from api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster import (
            AgentTaskEventBroadcaster,
        )

        await AgentTaskEventBroadcaster().broadcast(payload)
    except Exception:
        logger.debug("%s broadcast failed", payload.get("event_type"), exc_info=True)


async def propose_delegation_action(
    *,
    delegation_prompt: Optional[str],
    reason: Optional[str],
    surface_instance_id: Optional[str],
    surface_ctx: Dict[str, Any],
    agent_task_id: Optional[str],
    root_task_id: Optional[str],
) -> str:
    prompt = (delegation_prompt or "").strip()
    if not prompt:
        raise EntityGraphError("delegation_prompt is required for propose_delegation.")
    if len(prompt) > MAX_DELEGATION_PROMPT_CHARS:
        raise EntityGraphError(f"delegation_prompt is too long ({len(prompt)} characters; the limit is {MAX_DELEGATION_PROMPT_CHARS}).")
    summary = (reason or "").strip() or "Basil can do this with an agent."
    instance_id = _resolve_instance_id(surface_instance_id, surface_ctx)
    await _broadcast(
        {
            "event_type": GRAPH_DELEGATION_PROPOSED_EVENT,
            "surface_instance_id": instance_id,
            "agent_task_id": agent_task_id,
            "root_task_id": root_task_id,
            "prompt": prompt,
            "summary": summary,
        }
    )
    return json.dumps(
        {"success": True, "proposed": True, "surface_instance_id": instance_id, "summary": summary},
        ensure_ascii=False,
    )


async def draft_reply_action(
    *,
    repository: Any,
    target_entity_id: Optional[str],
    draft_text: Optional[str],
    reason: Optional[str],
    surface_instance_id: Optional[str],
    surface_ctx: Dict[str, Any],
    agent_task_id: Optional[str],
    root_task_id: Optional[str],
) -> str:
    entity_id = (target_entity_id or "").strip()
    if not entity_id:
        raise EntityGraphError("target_entity_id is required for draft_reply.")
    text = (draft_text or "").strip()
    if not text:
        raise EntityGraphError("draft_text is required for draft_reply.")
    if len(text) > MAX_DRAFT_CHARS:
        raise EntityGraphError(f"draft_text is too long ({len(text)} characters; the limit is {MAX_DRAFT_CHARS}).")
    entity = await repository.get_entity(entity_id)
    if not entity:
        raise EntityGraphError(f"No entity {entity_id} to reply to.")
    entity_type = str(entity.get("entity_type") or "")
    if entity_type not in REPLYABLE_ENTITY_TYPES:
        raise EntityGraphError("Only agent tasks and checklist items can be replied to.")
    summary = (reason or "").strip() or "Drafted a reply for you to review."
    instance_id = _resolve_instance_id(surface_instance_id, surface_ctx)
    await _broadcast(
        {
            "event_type": GRAPH_REPLY_DRAFTED_EVENT,
            "surface_instance_id": instance_id,
            "agent_task_id": agent_task_id,
            "root_task_id": root_task_id,
            "entity_id": entity_id,
            "entity_type": entity_type,
            "display_name": str(entity.get("display_name") or ""),
            "draft_text": text,
            "summary": summary,
        }
    )
    return json.dumps(
        {"success": True, "drafted": True, "entity_id": entity_id, "surface_instance_id": instance_id, "summary": summary},
        ensure_ascii=False,
    )
