"""Session glue for approving by voice. This is the trusted channel: the model has no tool for it, the answer is matched by fixed rules on the person's own utterance, approving needs an accepted voiceprint match, and the same approval service the on-screen card uses makes the decision."""

from __future__ import annotations

import logging
from typing import Any, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.execution_approvals.repository import ExecutionApprovalConflictError

from .speech_queue import PRIORITY_PROACTIVE
from .session_support import GENERIC_ERROR_TEXT
from .voice_approval import (
    ALREADY_DECIDED_TEXT,
    APPROVED_NOTE,
    APPROVED_TEXT,
    CHANGED_TEXT,
    DENIED_NOTE,
    DENIED_TEXT,
    EXPLICIT_TEXT,
    READ_BACK_TTL_SECONDS,
    UNVERIFIED_TEXT,
    PendingVoiceApproval,
    approval_verdict,
    read_back_text,
    voice_block_reason,
)

logger = logging.getLogger(__name__)


class SessionApprovalMixin:
    def _approval_service(self) -> Any:
        state = getattr(getattr(self._websocket, "app", None), "state", None)
        service = getattr(state, "execution_approval_service", None)
        if service is None:
            from api.services.agent_processing.tools.safety import ExecutionApprovalService

            service = ExecutionApprovalService()
            if state is not None:
                state.execution_approval_service = service
        return service

    async def _offer_voice_approval(self, event: dict) -> bool:
        """Read an approval back and listen for approve or deny. Returns False when this approval must be decided on screen."""
        if not self._settings_store.load().spoken_approvals or not self._services.gate.is_enrolled():
            return False
        approval_id = str(event.get("approval_id") or "")
        record = await self._directory.approval_record(approval_id) if approval_id else None
        if record is None or voice_block_reason(record) is not None:
            return False
        now = self._clock()
        self._voice_approval = PendingVoiceApproval(approval_id, str(record["agent_task_id"]), int(record["revision"]), now + READ_BACK_TTL_SECONDS)
        self._engaged_until = max(self._engaged_until, now + READ_BACK_TTL_SECONDS)
        self._speak(read_back_text(record), PRIORITY_PROACTIVE)
        return True

    async def _handle_voice_approval(self, text: str, speaker: str) -> bool:
        """Apply a spoken approve or deny to the approval that was just read back. Returns True when the utterance was that answer."""
        pending: Optional[PendingVoiceApproval] = self._voice_approval
        if pending is None:
            return False
        if self._clock() > pending.expires_at:
            self._voice_approval = None
            return False
        verdict = approval_verdict(text)
        if verdict is None:
            return False
        self._extend_engagement()
        if verdict == "explicit":
            self._speak(EXPLICIT_TEXT)
            return True
        approved = verdict == "approve"
        if approved and speaker != "accept":
            self._speak(UNVERIFIED_TEXT)
            return True
        await self._decide_by_voice(pending, approved, speaker)
        return True

    async def _decide_by_voice(self, pending: PendingVoiceApproval, approved: bool, speaker: str) -> None:
        self._voice_approval = None
        record = await self._directory.approval_record(pending.approval_id)
        if record is None or record.get("status") != "pending":
            self._speak(ALREADY_DECIDED_TEXT)
            return
        if int(record["revision"]) != pending.revision or (approved and voice_block_reason(record) is not None):
            self._speak(CHANGED_TEXT)
            return
        try:
            await self._approval_service().handle_approval_response(
                pending.approval_id,
                approved,
                False,
                "exact",
                agent_task_id=pending.task_id,
                expected_revision=pending.revision,
                user_note=APPROVED_NOTE if approved else DENIED_NOTE,
            )
        except ExecutionApprovalConflictError:
            self._speak(ALREADY_DECIDED_TEXT)
            return
        except Exception:
            logger.warning("Voice approval could not be applied to %s", pending.approval_id, exc_info=True)
            self._speak(GENERIC_ERROR_TEXT)
            return
        logger.info("Approval %s was %s by voice (speaker decision: %s)", pending.approval_id, "approved" if approved else "denied", speaker)
        self._speak(APPROVED_TEXT if approved else DENIED_TEXT)
