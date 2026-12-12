import type { ConversationVoiceCaptureStatePayload, DetachedConversationsChangedPayload } from '../contracts';
import type { BoardActivityNativePayload, BoardMeetingActivity } from '../activity/types';

/**
 * The native client's always-on view for the Board: which capabilities are open in their own window and what the meeting is doing.
 * It is kept apart from `bridge.ts`, which is near its size limit, and it fans out to any number of listeners because the single-handler registrations in `bridge.ts` belong to the tabs that mount and unmount.
 */

const MEETING_ACTIVITIES: readonly BoardMeetingActivity[] = ['idle', 'recording', 'paused', 'processing'];

type ActivityListener = (payload: BoardActivityNativePayload) => void;
type ConversationVoiceListener = (payload: ConversationVoiceCaptureStatePayload) => void;
type DetachedConversationsListener = (conversationIds: string[]) => void;

const activityListeners = new Set<ActivityListener>();
const conversationVoiceListeners = new Set<ConversationVoiceListener>();
const detachedConversationsListeners = new Set<DetachedConversationsListener>();

let latestActivity: BoardActivityNativePayload | null = null;
let latestDetachedConversationIds: string[] = [];

/** Reads the native payload, or returns null for one that is not shaped as expected. */
export function parseBoardActivityPayload(payload: unknown): BoardActivityNativePayload | null {
  if (!payload || typeof payload !== 'object') return null;
  const candidate = payload as Partial<BoardActivityNativePayload>;
  const standalone = candidate.standaloneVisible;
  if (!standalone || typeof standalone !== 'object') return null;
  if (!Array.isArray(candidate.detachedAgentRootIds)) return null;
  if (!MEETING_ACTIVITIES.includes(candidate.meeting as BoardMeetingActivity)) return null;
  return {
    standaloneVisible: {
      agentTasks: standalone.agentTasks === true,
      meetings: standalone.meetings === true,
      chats: standalone.chats === true,
    },
    detachedAgentRootIds: candidate.detachedAgentRootIds.filter((id): id is string => typeof id === 'string' && id.length > 0),
    meeting: candidate.meeting as BoardMeetingActivity,
  };
}

export function enqueueBoardActivityChanged(payload: unknown): void {
  const parsed = parseBoardActivityPayload(payload);
  if (!parsed) return;
  latestActivity = parsed;
  for (const listener of [...activityListeners]) listener(parsed);
}

/** Calls the listener with the latest activity, if native has reported any, and again on every change. */
export function subscribeBoardActivity(listener: ActivityListener): () => void {
  activityListeners.add(listener);
  if (latestActivity) listener(latestActivity);
  return () => {
    activityListeners.delete(listener);
  };
}

export function subscribeConversationVoiceState(listener: ConversationVoiceListener): () => void {
  conversationVoiceListeners.add(listener);
  return () => {
    conversationVoiceListeners.delete(listener);
  };
}

export function notifyConversationVoiceState(payload: ConversationVoiceCaptureStatePayload): void {
  for (const listener of [...conversationVoiceListeners]) listener(payload);
}

/** Calls the listener with the conversations open in their own window, and again on every change. */
export function subscribeDetachedConversations(listener: DetachedConversationsListener): () => void {
  detachedConversationsListeners.add(listener);
  listener(latestDetachedConversationIds);
  return () => {
    detachedConversationsListeners.delete(listener);
  };
}

export function notifyDetachedConversations(payload: DetachedConversationsChangedPayload): void {
  latestDetachedConversationIds = payload.conversationIds.filter((id): id is string => typeof id === 'string');
  for (const listener of [...detachedConversationsListeners]) listener(latestDetachedConversationIds);
}

window.basilBoardBridge = {
  ...window.basilBoardBridge,
  onBoardActivityChanged: (payload) => enqueueBoardActivityChanged(payload),
};

/** Test-only: forgets what native last reported. */
export function resetBoardActivityBridgeForTesting(): void {
  latestActivity = null;
  latestDetachedConversationIds = [];
  activityListeners.clear();
  conversationVoiceListeners.clear();
  detachedConversationsListeners.clear();
}
