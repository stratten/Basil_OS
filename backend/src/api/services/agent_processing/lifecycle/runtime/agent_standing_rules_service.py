"""Orchestration for unified Task-Chain and Global Standing Rules: turn loading, model actions, carry-over, and live broadcasts."""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional, Tuple

from .agent_standing_rules_prompt import (
    SHORT_ID_CHARS,
    build_standing_rules_prompt_section,
    build_standing_rules_verifier_evidence,
    short_rule_id,
)
from .agent_work_ledger_service import AgentWorkLedgerService

logger = logging.getLogger(__name__)

RULES_UPDATED_EVENT = "agent_rules_updated"
RULES_GOAL_FALLBACK = "Agent task standing rules"
MIN_RULE_PREFIX_CHARS = 6


class StandingRulesError(ValueError):
    """A standing-rules request error safe to show to the model or user."""


def rule_for_model(rule: Dict[str, Any]) -> Dict[str, Any]:
    view: Dict[str, Any] = {
        "id": short_rule_id(rule["id"]),
        "scope": rule["scope"],
        "body": rule["body"],
        "enabled": rule["enabled"],
        "origin": rule["origin"],
        "state": rule["state"],
        "last_actor": rule["last_actor"],
    }
    if rule.get("title"):
        view["title"] = rule["title"]
    if rule.get("reason"):
        view["reason"] = rule["reason"]
    if rule.get("promoted_from_rule_id"):
        view["promoted_from_rule_id"] = short_rule_id(rule["promoted_from_rule_id"])
    return view


class AgentStandingRulesService:
    """Service coordinating Task-Chain and Global Standing Rules across turns, tools, routes, and live broadcasts."""

    def __init__(self, knowledge_service: Any) -> None:
        self._knowledge_service = knowledge_service
        self._rules = knowledge_service.agent_standing_rules_repository
        self._sessions = knowledge_service.agent_work_session_repository

    async def session_for_root(self, root_task_id: str, *, create: bool, goal: Optional[str] = None) -> Optional[Dict[str, Any]]:
        if not root_task_id:
            return None
        if not create:
            return await self._sessions.get_latest_session_for_root(root_task_id)
        return await self._sessions.get_or_create_root_session(
            root_task_id=root_task_id,
            goal=goal or RULES_GOAL_FALLBACK,
            collection_type="agent_work",
        )

    async def session_for_context(self, context: Optional[Dict[str, Any]], *, create: bool) -> Optional[Dict[str, Any]]:
        root_task_id = AgentWorkLedgerService.root_task_id(context)
        if not root_task_id:
            return None
        goal = str((context or {}).get("user_agent_task") or "")[:200] or None
        return await self.session_for_root(str(root_task_id), create=create, goal=goal)

    def _ids(self, context: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        return {
            "root_task_id": AgentWorkLedgerService.root_task_id(context),
            "agent_task_id": (context or {}).get("agent_task_id"),
        }

    async def active_rules_and_fingerprint(
        self, context: Optional[Dict[str, Any]]
    ) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], str]:
        """Return (active_chain_rules, active_global_rules, fingerprint). Never creates a session."""
        session = await self.session_for_context(context, create=False)
        session_id = session["id"] if session else None
        active = await self._rules.list_active_for_turn(session_id)
        fingerprint = self._rules.compute_fingerprint(active)
        return active["chain"], active["global"], fingerprint

    async def load_for_turn(
        self, context: Optional[Dict[str, Any]], *, prompt_budget_tokens: Optional[int] = None
    ) -> Tuple[str, str]:
        """Load both Task-Chain and Global Standing Rules in one unified turn-start step. Never raises."""
        try:
            chain_rules, global_rules, fingerprint = await self.active_rules_and_fingerprint(context)
            section = build_standing_rules_prompt_section(
                chain_rules, global_rules, prompt_budget_tokens=prompt_budget_tokens
            )
            return (f"\n{section}" if section else ""), fingerprint
        except Exception:
            logger.warning("Could not load standing rules for turn", exc_info=True)
            return "", ""

    async def snapshot_for_root(self, root_task_id: str) -> Dict[str, Any]:
        session = await self.session_for_root(root_task_id, create=False)
        chain_rules = await self._rules.list_rules(scope="chain", session_id=session["id"]) if session else []
        global_rules = await self._rules.list_rules(scope="global", include_undone=False)
        counts = self._counts(chain_rules, global_rules)
        return {
            "root_task_id": root_task_id,
            "session_id": session["id"] if session else None,
            "chain_rules": chain_rules,
            "global_rules": global_rules,
            "counts": counts,
        }

    @staticmethod
    def _counts(chain_rules: List[Dict[str, Any]], global_rules: List[Dict[str, Any]]) -> Dict[str, int]:
        chain_active = sum(1 for r in chain_rules if r["state"] == "active" and r["enabled"])
        chain_paused = sum(1 for r in chain_rules if r["state"] == "active" and not r["enabled"])
        chain_suggested = sum(1 for r in chain_rules if r["state"] == "suggested")
        global_active = sum(1 for r in global_rules if r["state"] == "active" and r["enabled"])
        global_suggested = sum(1 for r in global_rules if r["state"] == "suggested")
        return {
            "chain_active": chain_active,
            "chain_paused": chain_paused,
            "chain_suggested": chain_suggested,
            "global_active": global_active,
            "global_suggested": global_suggested,
            "suggested_total": chain_suggested + global_suggested,
        }

    async def publish(
        self,
        *,
        scope: str,
        root_task_id: Optional[str] = None,
        agent_task_id: Optional[str] = None,
    ) -> None:
        """Broadcast agent_rules_updated so open windows refresh immediately. Never raises."""
        try:
            from api.services.agent_processing.lifecycle.submission.agent_task_event_broadcaster import (
                AgentTaskEventBroadcaster,
            )

            counts: Dict[str, int]
            if root_task_id:
                snap = await self.snapshot_for_root(root_task_id)
                counts = snap["counts"]
            else:
                global_rules = await self._rules.list_rules(scope="global", include_undone=False)
                counts = self._counts([], global_rules)
            await AgentTaskEventBroadcaster().broadcast({
                "event_type": RULES_UPDATED_EVENT,
                "scope": scope,
                "root_task_id": root_task_id,
                "agent_task_id": agent_task_id,
                "counts": counts,
            })
        except Exception:
            logger.debug("Standing rules update broadcast failed", exc_info=True)

    async def resolve_chain_rule(self, session_id: str, reference: str) -> Dict[str, Any]:
        wanted = str(reference or "").strip()
        if not wanted:
            raise StandingRulesError("rule_id is required.")
        rules = await self._rules.list_rules(scope="chain", session_id=session_id, include_archived=True, include_undone=True)
        for rule in rules:
            if rule["id"] == wanted:
                return rule
        if len(wanted) >= MIN_RULE_PREFIX_CHARS:
            matches = [rule for rule in rules if rule["id"].startswith(wanted)]
            if len(matches) == 1:
                return matches[0]
            if len(matches) > 1:
                raise StandingRulesError(f"Rule id '{wanted}' matches {len(matches)} rules; pass more characters.")
        raise StandingRulesError(f"No chain standing rule matches '{wanted}'.")

    # ------------------------------------------------------------------
    # Model-facing operations (called by the task_rules tool)
    # ------------------------------------------------------------------

    async def model_list(self, context: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        root_task_id = AgentWorkLedgerService.root_task_id(context)
        if root_task_id:
            snap = await self.snapshot_for_root(str(root_task_id))
            chain_rules = [r for r in snap["chain_rules"] if r["state"] in ("active", "suggested")]
            global_rules = [r for r in snap["global_rules"] if r["state"] in ("active", "suggested")]
            counts = snap["counts"]
        else:
            chain_rules = []
            global_rules = await self._rules.list_rules(scope="global", include_undone=False)
            counts = self._counts([], global_rules)
        return {
            "success": True,
            "chain_rules": [rule_for_model(r) for r in chain_rules],
            "global_rules": [rule_for_model(r) for r in global_rules],
            "counts": counts,
        }

    async def model_add_chain_rule(
        self,
        context: Optional[Dict[str, Any]],
        *,
        body: str,
        title: str = "",
        reason: str = "",
    ) -> Dict[str, Any]:
        if not str(reason or "").strip():
            raise StandingRulesError("reason is required when automatically adding a chain rule: quote or anchor the user's explicit standing directive.")
        session = await self.session_for_context(context, create=True)
        if session is None:
            raise StandingRulesError("A running task chain is required to add a chain rule.")
        ids = self._ids(context)
        result = await self._rules.create_rule(
            scope="chain",
            session_id=session["id"],
            title=title,
            body=body,
            enabled=True,
            origin="agent_auto",
            state="active",
            reason=reason,
            source_agent_task_id=ids["agent_task_id"],
            actor="agent",
        )
        if result.get("rejected"):
            return {"success": False, "error": result["rejected"]}
        await self.publish(scope="chain", root_task_id=ids["root_task_id"], agent_task_id=ids["agent_task_id"])
        return {
            "success": True,
            "rule": rule_for_model(result["rule"]),
            "message": "Added active chain rule with one-click undo shown to the user.",
        }

    async def model_suggest_chain_rule(
        self,
        context: Optional[Dict[str, Any]],
        *,
        body: str,
        title: str = "",
        reason: str = "",
    ) -> Dict[str, Any]:
        session = await self.session_for_context(context, create=True)
        if session is None:
            raise StandingRulesError("A running task chain is required to suggest a chain rule.")
        ids = self._ids(context)
        result = await self._rules.create_rule(
            scope="chain",
            session_id=session["id"],
            title=title,
            body=body,
            enabled=True,
            origin="agent_suggested",
            state="suggested",
            reason=reason,
            source_agent_task_id=ids["agent_task_id"],
            actor="agent",
        )
        if result.get("rejected"):
            return {"success": False, "error": result["rejected"]}
        await self.publish(scope="chain", root_task_id=ids["root_task_id"], agent_task_id=ids["agent_task_id"])
        return {
            "success": True,
            "rule": rule_for_model(result["rule"]),
            "message": "Drafted suggested chain rule for the user to approve or dismiss.",
        }

    async def model_propose_promotion(
        self,
        context: Optional[Dict[str, Any]],
        *,
        rule_id: Optional[str] = None,
        body: Optional[str] = None,
        title: Optional[str] = None,
        reason: str = "",
    ) -> Dict[str, Any]:
        ids = self._ids(context)
        promoted_from_id: Optional[str] = None
        resolved_title = str(title or "").strip()
        resolved_body = str(body or "").strip()
        if rule_id:
            session = await self.session_for_context(context, create=False)
            if session is None:
                raise StandingRulesError("No chain rules exist to promote.")
            source = await self.resolve_chain_rule(session["id"], rule_id)
            promoted_from_id = source["id"]
            if not resolved_title:
                resolved_title = source["title"]
            if not resolved_body:
                resolved_body = source["body"]
        if not resolved_body:
            raise StandingRulesError("Provide either rule_id (an existing chain rule) or body to propose a global rule.")
        result = await self._rules.create_rule(
            scope="global",
            session_id=None,
            title=resolved_title,
            body=resolved_body,
            enabled=True,
            origin="agent_suggested",
            state="suggested",
            reason=reason,
            promoted_from_rule_id=promoted_from_id,
            source_agent_task_id=ids["agent_task_id"],
            actor="agent",
        )
        if result.get("rejected"):
            return {"success": False, "error": result["rejected"]}
        await self.publish(scope="global", root_task_id=ids["root_task_id"], agent_task_id=ids["agent_task_id"])
        return {
            "success": True,
            "rule": rule_for_model(result["rule"]),
            "message": "Proposed global standing rule for the user to review and accept (not active globally until accepted).",
        }

    async def model_update_chain_rule(
        self,
        context: Optional[Dict[str, Any]],
        *,
        rule_id: str,
        title: Optional[str] = None,
        body: Optional[str] = None,
        reason: Optional[str] = None,
    ) -> Dict[str, Any]:
        session = await self.session_for_context(context, create=False)
        if session is None:
            raise StandingRulesError("No chain rules exist to update.")
        target = await self.resolve_chain_rule(session["id"], rule_id)
        changes = {k: v for k, v in (("title", title), ("body", body), ("reason", reason)) if v is not None}
        if not changes:
            raise StandingRulesError("Provide title, body, or reason to update.")
        result = await self._rules.update_rule(
            rule_id=target["id"],
            changes=changes,
            actor="agent",
            scope="chain",
            session_id=session["id"],
        )
        if not result:
            raise StandingRulesError("That standing rule no longer exists.")
        if result.get("forbidden"):
            return {"success": False, "error": result["forbidden"]}
        ids = self._ids(context)
        if result.get("changed"):
            await self.publish(scope="chain", root_task_id=ids["root_task_id"], agent_task_id=ids["agent_task_id"])
        return {"success": True, "rule": rule_for_model(result["rule"])}

    async def carry_over(
        self,
        *,
        from_root_task_id: str,
        to_root_task_id: str,
        goal: Optional[str] = None,
        agent_task_id: Optional[str] = None,
    ) -> int:
        source = await self.session_for_root(from_root_task_id, create=False)
        if source is None or from_root_task_id == to_root_task_id:
            return 0
        source_rules = await self._rules.list_rules(scope="chain", session_id=source["id"], include_undone=False)
        if not any(r["state"] == "active" for r in source_rules):
            return 0
        target = await self.session_for_root(to_root_task_id, create=True, goal=goal)
        copied = await self._rules.copy_carryable_rules(
            from_session_id=source["id"],
            to_session_id=target["id"],
            agent_task_id=agent_task_id,
        )
        if copied:
            await self.publish(scope="chain", root_task_id=to_root_task_id, agent_task_id=agent_task_id)
        return copied


async def finalizer_standing_rules_block(context: Optional[Dict[str, Any]]) -> str:
    """Read-only active standing-rules evidence for the post-turn outcome verifier. Never raises and never creates a session."""
    try:
        from api.dependencies import get_sqlite_knowledge_service

        chain_rules, global_rules, _ = await AgentStandingRulesService(
            get_sqlite_knowledge_service()
        ).active_rules_and_fingerprint(context)
        return build_standing_rules_verifier_evidence(chain_rules, global_rules)
    except Exception:
        logger.warning("Could not read standing rules for the finalizer", exc_info=True)
        return ""


__all__ = [
    "AgentStandingRulesService",
    "RULES_UPDATED_EVENT",
    "SHORT_ID_CHARS",
    "StandingRulesError",
    "finalizer_standing_rules_block",
    "rule_for_model",
]
