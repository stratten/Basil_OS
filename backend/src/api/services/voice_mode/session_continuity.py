"""Session glue for continuity: the digest of the last session, what the profile says about the person, and vague references to earlier work."""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any, Optional

from .intent import VoiceContext
from .orchestrator.depth import depth_hint
from .orchestrator.references import has_reference_cue, rank_matches, render_matches
from .orchestrator.result_hint import result_hint
from .session_digest import build_digest, digest_is_fresh, render_digest
from .session_support import bounded

logger = logging.getLogger(__name__)

DIGEST_TURNS_SHOWN = 3
REFERENCE_LOOKUP_SECONDS = 5.0
INSTRUCTIONS_CHARS = 400


async def load_user_profile() -> Optional[Any]:
    """The personalization profile, or None when there is none. Separate so tests can replace it."""
    from api.core.knowledge.personalization_service import PersonalizationService

    return await PersonalizationService().get_user_profile()


def render_about_user(profile: Optional[Any]) -> str:
    """A short description of the person for the model. Email and other contact details are left out on purpose."""
    if profile is None:
        return ""
    name = (getattr(profile, "preferred_name", None) or getattr(profile, "full_name", None) or "").strip()
    title = (getattr(profile, "job_title", None) or "").strip()
    company = (getattr(profile, "company_name", None) or "").strip()
    instructions = " ".join((getattr(profile, "custom_instructions", None) or "").split())[:INSTRUCTIONS_CHARS]
    facts = []
    if name:
        facts.append(f"they like to be called {name}")
    if title and company:
        facts.append(f"they work as {title} at {company}")
    elif title or company:
        facts.append(f"they work as {title}" if title else f"they work at {company}")
    if instructions:
        facts.append(f'standing instructions they wrote for all their work: "{instructions}"')
    if not facts:
        return ""
    return "About the user, from their profile: " + "; ".join(facts) + ". Use their name sparingly. Apply the standing instructions only where they matter for a spoken answer."


class SessionContinuityMixin:
    def _record_session_task(self, task_id: str, title: str) -> None:
        self._session_tasks.append((task_id, title))

    def _write_session_digest(self) -> None:
        """Remember how this session ended. A session where the person said nothing leaves the previous digest alone."""
        if self._mode != "session" or not self._started:
            return
        active = self._focus.active
        try:
            digest = build_digest(
                now=datetime.now().astimezone(),
                exchange=list(self._recent),
                tasks=list(self._session_tasks),
                focus=(active.title, active.task_id) if active is not None else None,
            )
            if digest is not None:
                self._state_store.save_digest(digest)
        except Exception:
            logger.warning("Voice Mode could not save its session digest", exc_info=True)

    def _previous_session_text(self) -> str:
        if self._digest_turns >= DIGEST_TURNS_SHOWN:
            return ""
        if not self._digest_loaded:
            self._digest_loaded = True
            self._loaded_digest = self._state_store.load().session_digest
        now = datetime.now().astimezone()
        if not digest_is_fresh(self._loaded_digest, now):
            return ""
        return render_digest(self._loaded_digest, now)

    async def _about_user_text(self) -> str:
        if self._about_user is None:
            try:
                self._about_user = render_about_user(await load_user_profile())
            except Exception:
                logger.warning("Voice Mode could not read the user's profile", exc_info=True)
                self._about_user = ""
        return self._about_user

    async def _reference_text(self, utterance: str) -> str:
        if not has_reference_cue(utterance):
            return ""
        completed, pool = await bounded(self._directory.candidate_pool(), REFERENCE_LOOKUP_SECONDS, "the task list")
        if not completed or not pool:
            return ""
        return render_matches(rank_matches(utterance, pool, datetime.now().astimezone()))

    async def _enrich_context(self, context: VoiceContext, utterance: str) -> None:
        """Add what only the orchestrator needs: the profile, the last session while it is still fresh, and likely matches for a vague reference."""
        context.about_user = await self._about_user_text()
        context.previous_session = self._previous_session_text()
        if context.previous_session:
            self._digest_turns += 1
        context.possible_matches = await self._reference_text(utterance)
        context.depth_hint = depth_hint(utterance)
        context.result_hint = result_hint(utterance, context.focus, context.recent_tasks)
