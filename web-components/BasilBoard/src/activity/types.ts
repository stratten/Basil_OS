/** What a capability, or the Board as a whole, is doing, in the order the bubble weighs it: a hot microphone beats something waiting on the person, which beats work in progress, which beats a paused recording, which beats nothing at all. */
export type BoardActivityKind = 'recording' | 'attention' | 'processing' | 'paused' | 'ready';

/** The rail items that report activity. Home has no capability of its own to report. */
export type BoardCapabilityId = 'chats' | 'agent_tasks' | 'meetings' | 'todos';

export type BoardMeetingActivity = 'idle' | 'recording' | 'paused' | 'processing';

/** What the native client reports through `onBoardActivityChanged`: the things the page cannot see for itself. */
export interface BoardActivityNativePayload {
  /** True while that capability is open in its own window, which takes it off the Board. */
  standaloneVisible: {
    agentTasks: boolean;
    meetings: boolean;
    chats: boolean;
  };
  /** Agent task threads open in their own window; their work does not count on the Board. */
  detachedAgentRootIds: string[];
  meeting: BoardMeetingActivity;
}

/** One running agent task, as `GET /api/v1/agent-tasks/active` lists it. */
export interface ActiveAgentTaskSummary {
  id: string;
  status: string;
  root_task_id?: string | null;
  origin_type?: string | null;
}

/** A reply that is streaming in. `conversationId` is null until the backend has named the conversation. */
export interface ChatStreamingRequest {
  requestId: string;
  conversationId: string | null;
}

export interface BoardActivity {
  /** What the header bubble shows. */
  header: BoardActivityKind;
  /** Only capabilities that are doing something appear; a missing one is idle. */
  capabilities: Partial<Record<BoardCapabilityId, BoardActivityKind>>;
}

export const EMPTY_BOARD_ACTIVITY: BoardActivity = { header: 'ready', capabilities: {} };
