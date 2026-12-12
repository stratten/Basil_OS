import { useEffect, useMemo, useState } from 'react';
import type { BasilBoardTab, BasilBoardVoiceCaptureState } from '../contracts';
import {
  subscribeBoardActivity,
  subscribeConversationVoiceState,
  subscribeDetachedConversations,
} from '../services/boardActivityBridge';
import { computeBoardActivity, tabsOpenInOwnWindow } from './priority';
import type { BoardActivity, BoardActivityNativePayload } from './types';
import { useActiveAgentTasks } from './useActiveAgentTasks';
import { useChatStreamingRequests } from './useChatStreamingRequests';

interface UseBoardActivityOptions {
  tabs: readonly BasilBoardTab[];
  /** Tabs open in a Board window of their own. */
  detachedTabIds: ReadonlySet<string>;
  homeVoiceState: BasilBoardVoiceCaptureState;
}

const CAPABILITY_TAB_IDS = ['agent_tasks', 'todos', 'chats'] as const;

export interface UseBoardActivityResult {
  activity: BoardActivity;
  /** Tabs whose content is open in a window of its own. */
  openElsewhereTabIds: ReadonlySet<string>;
}

/** What the header bubble and each rail item should show, put together from the native client (windows and the meeting), the backend (agent tasks), the Board's socket (chat replies), and voice capture. Everything that is open in a window of its own is left out. */
export function useBoardActivity({ tabs, detachedTabIds, homeVoiceState }: UseBoardActivityOptions): UseBoardActivityResult {
  const [native, setNative] = useState<BoardActivityNativePayload | null>(null);
  const [detachedConversationIds, setDetachedConversationIds] = useState<ReadonlySet<string>>(new Set());
  const [chatVoiceState, setChatVoiceState] = useState<BasilBoardVoiceCaptureState>('idle');

  const presentTabIds = useMemo(() => new Set(tabs.map((tab) => tab.id)), [tabs]);
  const needsAgentTasks = CAPABILITY_TAB_IDS.some((id) => presentTabIds.has(id) && !detachedTabIds.has(id));
  const agentTasks = useActiveAgentTasks(needsAgentTasks);
  const chatStreaming = useChatStreamingRequests(presentTabIds.has('chats') && !detachedTabIds.has('chats'));

  useEffect(() => subscribeBoardActivity(setNative), []);
  useEffect(() => subscribeConversationVoiceState((payload) => setChatVoiceState(payload.state)), []);
  useEffect(
    () => subscribeDetachedConversations((ids) => setDetachedConversationIds(new Set(ids))),
    [],
  );

  const openElsewhereTabIds = useMemo(() => tabsOpenInOwnWindow(detachedTabIds, native), [detachedTabIds, native]);
  const activity = useMemo(
    () => computeBoardActivity({
      presentTabIds,
      detachedTabIds,
      detachedConversationIds,
      native,
      agentTasks,
      chatStreaming,
      chatVoiceState,
      homeVoiceState,
    }),
    [presentTabIds, detachedTabIds, detachedConversationIds, native, agentTasks, chatStreaming, chatVoiceState, homeVoiceState],
  );
  return { activity, openElsewhereTabIds };
}
