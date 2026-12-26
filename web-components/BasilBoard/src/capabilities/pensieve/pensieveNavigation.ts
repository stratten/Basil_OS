import {
  enqueueAgentTaskOriginNavigation,
  openConversationThreadWindow,
  openDetachedAgentTaskWindow,
  openExternalUrl,
  openMeetingWorkspace,
} from '../../services/bridge';
import type { GraphNavigationAdapter } from '@shared/graph/types';

export interface NavigableTarget {
  entity_type: string;
  source_record_id?: string | null;
  owner_session_id?: string | null;
  canonical_key?: string | null;
  display_name: string;
}

function extractHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.match(/https?:\/\/[^\s<>"')\]]+/i);
  return match ? match[0] : null;
}

export function isNavigableTarget(target: NavigableTarget): boolean {
  if (target.entity_type === 'agent_task' && target.source_record_id) return true;
  if (target.entity_type === 'checklist_item' && target.owner_session_id) return true;
  if (target.entity_type === 'todo' && target.source_record_id) return true;
  if (target.entity_type === 'meeting' && target.source_record_id) return true;
  if (target.entity_type === 'conversation' && target.source_record_id) return true;
  if (target.entity_type === 'external_record' && (extractHttpUrl(target.canonical_key) || extractHttpUrl(target.display_name))) {
    return true;
  }
  return false;
}

/** Opens the record behind a node or link in its native surface; returns false when the target has nothing to open. */
export function openTargetRecord(target: NavigableTarget): boolean {
  if (target.entity_type === 'agent_task' && target.source_record_id) {
    openDetachedAgentTaskWindow(target.source_record_id);
    return true;
  }
  if (target.entity_type === 'checklist_item' && target.owner_session_id) {
    openDetachedAgentTaskWindow(target.owner_session_id);
    return true;
  }
  if (target.entity_type === 'todo' && target.source_record_id) {
    enqueueAgentTaskOriginNavigation({ originType: 'todo', originId: target.source_record_id });
    return true;
  }
  if (target.entity_type === 'meeting' && target.source_record_id) {
    openMeetingWorkspace(target.source_record_id);
    return true;
  }
  if (target.entity_type === 'conversation' && target.source_record_id) {
    openConversationThreadWindow(target.source_record_id);
    return true;
  }
  if (target.entity_type === 'external_record') {
    const url = extractHttpUrl(target.canonical_key) || extractHttpUrl(target.display_name);
    if (url) {
      openExternalUrl(url);
      return true;
    }
  }
  return false;
}

/** How Pensieve opens an item's own record in a separate window. The map, the grouped cards and the table all use this one adapter. */
export const PENSIEVE_NAVIGATION: GraphNavigationAdapter = {
  openTask: (rootTaskId) => openDetachedAgentTaskWindow(rootTaskId),
  openTodo: (todoId) => enqueueAgentTaskOriginNavigation({ originType: 'todo', originId: todoId }),
  openMeeting: (meetingId) => openMeetingWorkspace(meetingId),
  openConversation: (conversationId) => openConversationThreadWindow(conversationId),
  openExternalUrl: (url) => openExternalUrl(url),
};
