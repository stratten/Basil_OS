"""End the scheduled follow-up checks of an Agent Task chain that has just been archived."""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Optional

from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.agent_tasks.mutations.root_summary import (
    root_task_id_for_agent_task,
)
from api.core.knowledge.sqlite.sqlite_knowledge_service_component_services.infrastructure.connection import (
    get_sync_connection,
)

from .follow_up_events import notify_follow_ups_changed

logger = logging.getLogger(__name__)


async def cancel_scheduled_follow_ups_for_archived_chain(knowledge_service: Any, agent_task_id: str) -> None:
    """Archiving ends the chain's automatic checks so a follow-up cannot fire later and pull the archived task back into the main list, and stops any background job the chain started; a failure here must never fail the archive itself."""
    try:
        def resolve_root_task_id() -> Optional[str]:
            connection = get_sync_connection(knowledge_service.db_path, operation_name="agent_task_archive_follow_up_root")
            try:
                return root_task_id_for_agent_task(connection, agent_task_id)
            finally:
                connection.close()

        root_task_id = await asyncio.to_thread(resolve_root_task_id)
        if not root_task_id:
            return
        canceled = await knowledge_service.agent_task_follow_up_repository.cancel_pending_for_root(
            root_task_id, reason="Task archived"
        )
        if canceled:
            await notify_follow_ups_changed([root_task_id])
        from api.services.agent_processing.tools.direct_application_interactions.shell.background_job_manager import (
            get_background_job_manager,
        )

        await get_background_job_manager().stop_chain(root_task_id)
    except Exception as follow_up_error:
        logger.warning("Could not cancel scheduled follow-ups while archiving %s: %s", agent_task_id, follow_up_error)
