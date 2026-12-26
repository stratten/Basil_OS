"""The one place that knows Basil's own HTTP routes.

Reads and commands go through the backend's real FastAPI app over an in-process loopback connection that carries the webview credential,
so validation, the request guard, revision conflicts and error mapping are identical to a click in the desktop UI. The webview credential
(never the host credential) makes settings and whitelist routes structurally unreachable (Companion 4, P0 corrections).
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple

import httpx

from .canonical import format_timestamp, now_timestamp
from .ports import (
    ArtifactEntry,
    ChecklistEntry,
    DispatchResult,
    TaskSnapshot,
    TurnEntry,
    WaitingEntry,
)

logger = logging.getLogger(__name__)

API = "/api/v1/agent-tasks"
TERMINAL_STATUSES = frozenset({"completed", "failed", "canceled", "archived", "skipped"})
HISTORY_LIMIT = 40
CHECKLIST_DONE = ("done", "archived", "skipped", "dropped")
YES_NO = (("Yes", "Yes"), ("No", "No"))
TOKEN_HEADER = "X-Basil-Token"

ClientFactory = Callable[[], Awaitable[httpx.AsyncClient]]


def default_client_factory() -> ClientFactory:
    async def make() -> httpx.AsyncClient:
        from api.core.security.backend_credentials import get_backend_credential_store
        from api.main import app

        token = get_backend_credential_store().current().webview_token
        transport = httpx.ASGITransport(app=app, client=("127.0.0.1", 50505))
        return httpx.AsyncClient(
            transport=transport, base_url="http://127.0.0.1", headers={TOKEN_HEADER: token}, timeout=httpx.Timeout(60.0)
        )

    return make


def _protocol_time(value: Any) -> str:
    """Basil timestamps are ISO strings with a zone; the protocol wants exactly three fractional digits and a Z."""
    if isinstance(value, str):
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=timezone.utc)
            return format_timestamp(parsed)
        except ValueError:
            pass
    return now_timestamp()


def _reason_for(status: int, detail: str) -> Tuple[str, str]:
    if status == 404:
        return "item_not_found", detail
    if status == 409:
        lowered = detail.lower()
        if "terminal" in lowered or "finished" in lowered or "completed" in lowered:
            return "task_terminal", detail
        if "revision" in lowered or "stale" in lowered or "changed" in lowered:
            return "stale_revision", detail
        return "item_already_resolved", detail
    if status in (400, 422):
        return "invalid_args", detail
    return "internal_error", detail


class LoopbackClient:
    def __init__(self, factory: Optional[ClientFactory] = None) -> None:
        self._factory = factory or default_client_factory()
        self._client: Optional[httpx.AsyncClient] = None

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = await self._factory()
        return self._client

    async def close(self) -> None:
        client, self._client = self._client, None
        if client is not None:
            await client.aclose()

    async def call(self, method: str, path: str, *, json: Any = None, params: Optional[dict] = None) -> Tuple[int, Any]:
        client = await self._get_client()
        try:
            response = await client.request(method, f"{API}{path}", json=json, params=params)
        except (httpx.HTTPError, OSError) as exc:
            logger.warning("substrate loopback %s %s failed: %s", method, path, type(exc).__name__)
            return 599, {"detail": "the local backend did not answer"}
        try:
            payload = response.json()
        except ValueError:
            payload = {}
        return response.status_code, payload

    async def get_ok(self, path: str, **kwargs) -> Any:
        status, payload = await self.call("GET", path, **kwargs)
        return payload if status == 200 else None


def _detail_text(payload: Any) -> str:
    if isinstance(payload, dict):
        detail = payload.get("detail")
        if isinstance(detail, str):
            return detail
    return ""


def _outcome(status: int, payload: Any, success_message: str = "", result: Optional[Dict[str, Any]] = None) -> DispatchResult:
    if 200 <= status < 300:
        return DispatchResult.applied(success_message, result)
    reason, detail = _reason_for(status, _detail_text(payload))
    return DispatchResult.rejected(reason, detail or f"the desktop answered {status}")


class BackendTaskSource:
    """Reads task chains through the same routes the desktop UI uses."""

    def __init__(self, client: LoopbackClient) -> None:
        self._client = client

    async def list_chain_ids(self) -> List[str]:
        ids: List[str] = []
        active = await self._client.get_ok("/active")
        for agent in (active or {}).get("agents", []):
            root = agent.get("root_task_id") or agent.get("id")
            if root and root not in ids:
                ids.append(root)
        history = await self._client.get_ok("/history", params={"limit": HISTORY_LIMIT})
        for item in (history or {}).get("agentTasks", []):
            if item.get("id") and item["id"] not in ids:
                ids.append(item["id"])
        return ids

    async def snapshot(self, task_id: str) -> Optional[TaskSnapshot]:
        detail = await self._client.get_ok(f"/{task_id}", params={"timeline": "lean"})
        if not isinstance(detail, dict):
            return None
        chain = [detail] + [item for item in detail.get("follow_ups", []) if isinstance(item, dict)]
        turns: List[TurnEntry] = []
        for item in chain:
            stamp = _protocol_time(item.get("timestamp"))
            prompt = item.get("display_prompt_markdown") or item.get("original_prompt") or ""
            if prompt:
                turns.append(TurnEntry(f"{item['id']}:user", "user", prompt, stamp))
            answer = item.get("result_message") or item.get("error_message") or ""
            if answer:
                turns.append(TurnEntry(f"{item['id']}:assistant", "assistant", answer, stamp))
        latest = chain[-1]
        status = str(latest.get("status") or detail.get("status") or "unknown")
        waiting: List[WaitingEntry] = []
        for item in chain:
            if str(item.get("status") or "") in TERMINAL_STATUSES:
                continue
            waiting.extend(await self._waiting_for_turn(item["id"]))
        clarification = self._clarification(detail, chain)
        if clarification is not None:
            waiting.append(clarification)
        checklist_entries, checklist_waiting = await self._checklist(task_id)
        waiting.extend(checklist_waiting)
        terminal = status in TERMINAL_STATUSES
        files = detail.get("files") or latest.get("files") or []
        return TaskSnapshot(
            task_id=task_id,
            title=str(detail.get("title") or detail.get("original_prompt") or "")[:500],
            status=status,
            created_at=_protocol_time(detail.get("timestamp")),
            updated_at=_protocol_time(latest.get("timestamp")),
            origin_platform="",
            waiting=tuple(waiting),
            turns=tuple(turns),
            checklist=tuple(checklist_entries),
            result_summary=latest.get("result_message") if terminal else None,
            artifacts=tuple(
                ArtifactEntry(str(f.get("id") or f.get("path") or index), str(f.get("name") or f.get("filename") or ""), str(f.get("kind") or "file"), int(f.get("size_bytes") or 0))
                for index, f in enumerate(files[:50])
                if isinstance(f, dict)
            ),
            can_pause=status == "processing",
            can_resume=status == "paused",
            can_cancel=not terminal,
            can_send_note=status == "processing",
            can_retry=status == "failed",
            current_turn_id=str(latest["id"]),
        )

    async def _waiting_for_turn(self, turn_id: str) -> List[WaitingEntry]:
        entries: List[WaitingEntry] = []
        approvals = await self._client.get_ok(f"/{turn_id}/execution-approvals/pending")
        for approval in (approvals or {}).get("approvals", []):
            context = approval.get("context") or {}
            action = {
                "approval_id": approval["approval_id"], "command": approval["command"], "risk_level": approval["risk_level"],
                "task_id": turn_id, "working_directory": str(context.get("cwd") or ""),
            }
            detail = approval["command"] if not approval.get("script_content") else f"{approval['command']}\n\n{approval['script_content']}"
            entries.append(WaitingEntry(
                approval["approval_id"], "approval", str(approval.get("reason") or "Approval needed"), detail,
                approval["risk_level"] if approval["risk_level"] in ("low", "medium", "high") else "unknown", action,
                int(approval.get("revision") or 0), now_timestamp(),
            ))
        inputs = await self._client.get_ok(f"/{turn_id}/command-input/pending")
        for request in (inputs or {}).get("requests", []):
            secret = bool(request.get("secret"))
            action = {"request_id": request["request_id"], "prompt": str(request.get("prompt") or ""), "task_id": turn_id, "sensitive": secret}
            entries.append(WaitingEntry(
                request["request_id"], "command_input", str(request.get("prompt") or "A command is asking for input"),
                str(request.get("command") or ""), "unknown", action, 0, _protocol_time(request.get("created_at")), sensitive=secret,
            ))
        interaction = await self._client.get_ok(f"/{turn_id}/provider-interactions/pending")
        pending = (interaction or {}).get("interaction")
        if pending:
            fields = tuple(_provider_field(field) for field in pending.get("fields", []))
            action = {"interaction_id": pending["id"], "prompt": str(pending.get("message") or ""), "fields": list(fields), "task_id": turn_id}
            entries.append(WaitingEntry(
                pending["id"], "provider_interaction", str(pending.get("message") or "A connected service needs input"), "", "low",
                action, 0, now_timestamp(), fields=fields,
            ))
        return entries

    @staticmethod
    def _clarification(detail: Dict[str, Any], chain: List[Dict[str, Any]]) -> Optional[WaitingEntry]:
        latest = chain[-1]
        checkpoint = detail.get("checkpoint_data")
        if str(latest.get("status") or "") not in ("awaiting_user_input", "needs_clarification") or not isinstance(checkpoint, dict):
            return None
        question = str(checkpoint.get("prompt") or checkpoint.get("question") or latest.get("result_message") or "")
        if not question:
            return None
        item_id = f"clarify-{latest['id']}"
        action = {"clarification_id": item_id, "question": question, "task_id": latest["id"]}
        return WaitingEntry(item_id, "clarification", question[:2000], "", "unknown", action, 0, _protocol_time(latest.get("timestamp")))

    async def _checklist(self, task_id: str) -> Tuple[List[ChecklistEntry], List[WaitingEntry]]:
        payload = await self._client.get_ok(f"/{task_id}/checklist")
        entries: List[ChecklistEntry] = []
        waiting: List[WaitingEntry] = []
        for item in (payload or {}).get("items", []):
            status = str(item.get("status") or "pending")
            entries.append(ChecklistEntry(str(item["id"]), str(item.get("title") or ""), status))
            proposal = item.get("proposal")
            decision = item.get("decision") or {}
            if not isinstance(proposal, dict) or status in CHECKLIST_DONE:
                continue
            if decision.get("state") == "submitted" and int(decision.get("proposal_revision") or 0) == int(proposal.get("revision") or 0):
                continue
            input_type = str(proposal.get("input_type") or "text")
            if input_type == "yes_no":
                options: Optional[Tuple[Tuple[str, str], ...]] = YES_NO
            elif input_type == "text":
                options = None
            else:
                options = tuple((str(option), str(option)) for option in proposal.get("options", []))
            action = {"item_id": str(item["id"]), "options": [list(pair) for pair in options or ()], "task_id": task_id, "title": str(item.get("title") or "")}
            entries_detail = str(proposal.get("details_markdown") or proposal.get("details") or "")
            waiting.append(WaitingEntry(
                str(item["id"]), "checklist_decision", str(proposal.get("prompt") or item.get("title") or "A decision is needed"),
                entries_detail, "low", action, int(proposal.get("revision") or 1), now_timestamp(), options=options,
            ))
        return entries, waiting


def _provider_field(field: Dict[str, Any]) -> Dict[str, Any]:
    choices = [str(choice) for choice in field.get("choices", field.get("options", [])) if choice]
    return {
        "name": str(field.get("name") or field.get("id") or "value"),
        "label": str(field.get("label") or field.get("title") or field.get("name") or ""),
        "required": bool(field.get("required", False)),
        "kind": "choice" if choices else "text",
        "choices": choices,
    }


class LoopbackDispatcher:
    """Applies commands by calling the same routes the desktop UI calls."""

    def __init__(self, client: LoopbackClient) -> None:
        self._client = client

    async def start_task(self, prompt: str, origin_peer_id: str) -> DispatchResult:
        status, payload = await self._client.call("POST", "/process", json={"agent_task": prompt})
        started = payload.get("agent_task_id") if isinstance(payload, dict) else None
        return _outcome(status, payload, "started", {"task_id": started} if started else None)

    async def follow_up(self, task: TaskSnapshot, text: str) -> DispatchResult:
        status, payload = await self._client.call(
            "POST", "/process",
            json={"agent_task": text, "root_task_id": task.task_id, "previous_task_id": task.current_turn_id or task.task_id},
        )
        return _outcome(status, payload, "follow-up started")

    async def decide_approval(self, task: TaskSnapshot, entry: WaitingEntry, approved: bool, note: str) -> DispatchResult:
        body = {
            "approval_id": entry.item_id, "command": entry.action["command"], "approved": approved, "remember_choice": False,
            "pattern_type": "exact", "agent_task_id": entry.action["task_id"], "expected_revision": entry.expected_revision,
        }
        if note:
            body["user_note"] = note
        status, payload = await self._client.call("POST", "/approval/decide", json=body)
        return _outcome(status, payload, "approved" if approved else "denied")

    async def answer_clarification(self, task: TaskSnapshot, entry: WaitingEntry, text: str) -> DispatchResult:
        status, payload = await self._client.call(
            "POST", f"/{entry.action['task_id']}/clarifications",
            json={"agent_task_id": entry.action["task_id"], "clarification_text": text},
        )
        if status == 200 and isinstance(payload, dict) and payload.get("success") is False:
            return DispatchResult.rejected("invalid_args", str(payload.get("error") or payload.get("message") or ""))
        return _outcome(status, payload, "answered")

    async def answer_command_input(self, task: TaskSnapshot, entry: WaitingEntry, action: str, value: Optional[str]) -> DispatchResult:
        body: Dict[str, Any] = {"action": action, "agent_task_id": entry.action["task_id"]}
        if value is not None:
            body["value"] = value
        status, payload = await self._client.call("POST", f"/command-input/{entry.item_id}/respond", json=body)
        return _outcome(status, payload, "answered")

    async def answer_provider_interaction(self, task: TaskSnapshot, entry: WaitingEntry, outcome: str, values: Dict[str, str]) -> DispatchResult:
        status, payload = await self._client.call(
            "POST", f"/{entry.action['task_id']}/provider-interactions/{entry.item_id}/respond",
            json={"outcome": outcome, "values": values if outcome == "accept" else None},
        )
        return _outcome(status, payload, "answered")

    async def submit_checklist_decisions(self, task: TaskSnapshot, decisions: List[Tuple[WaitingEntry, str, str]]) -> DispatchResult:
        staged: List[str] = []
        for entry, choice, text in decisions:
            answer: Dict[str, Any] = {"text": text}
            if choice:
                answer["selected"] = [choice]
            status, payload = await self._client.call(
                "PUT", f"/{task.task_id}/checklist/items/{entry.item_id}/decision",
                json={"proposal_revision": entry.expected_revision, "answer": answer},
            )
            if not 200 <= status < 300:
                await self._revert(task, staged)
                return _outcome(status, payload)
            staged.append(entry.item_id)
        status, payload = await self._client.call("POST", f"/{task.task_id}/checklist/decisions/submit", json={"item_ids": staged})
        if not 200 <= status < 300:
            await self._revert(task, staged)
            return _outcome(status, payload)
        messages = payload.get("messages", []) if isinstance(payload, dict) else []
        submitted = [item for item in staged if item not in {s.get("item_id") for s in payload.get("skipped", [])}]
        if not messages or not submitted:
            await self._revert(task, staged)
            return DispatchResult.rejected("invalid_args", "the decisions did not fit in one message")
        delivered, body = await self._client.call(
            "POST", f"/sessions/{task.current_turn_id or task.task_id}/message", json={"text": messages[0], "reference_paths": [], "decision_item_ids": submitted}
        )
        if not 200 <= delivered < 300 or (isinstance(body, dict) and body.get("success") is False):
            await self._revert(task, submitted)
            if 200 <= delivered < 300:
                return DispatchResult.rejected("task_terminal", "the run has finished, so nothing could take the answer")
            return _outcome(delivered, body)
        return DispatchResult.applied("answered", {"items": len(submitted)})

    async def _revert(self, task: TaskSnapshot, item_ids: List[str]) -> None:
        if item_ids:
            await self._client.call("POST", f"/{task.task_id}/checklist/decisions/revert", json={"item_ids": item_ids})

    async def send_note(self, task: TaskSnapshot, text: str) -> DispatchResult:
        status, payload = await self._client.call(
            "POST", f"/sessions/{task.current_turn_id or task.task_id}/message", json={"text": text, "reference_paths": [], "decision_item_ids": []}
        )
        if 200 <= status < 300 and isinstance(payload, dict) and payload.get("success") is False:
            return DispatchResult.rejected("task_terminal", "the run has finished, so nothing could take the note")
        return _outcome(status, payload, "note queued")

    async def run_control(self, task: TaskSnapshot, action: str) -> DispatchResult:
        turn = task.current_turn_id or task.task_id
        if action == "pause":
            status, payload = await self._client.call("POST", f"/sessions/{turn}/pause")
        elif action == "resume":
            status, payload = await self._client.call("POST", f"/sessions/{turn}/resume", json={})
        elif action == "cancel":
            status, payload = await self._client.call("POST", f"/sessions/{turn}/cancel", json={"reason": "Canceled from a paired device"})
        elif action == "retry":
            status, payload = await self._client.call("POST", f"/{turn}/retry")
        else:
            return DispatchResult.rejected("command_not_allowed", "unknown run control")
        return _outcome(status, payload, action)
