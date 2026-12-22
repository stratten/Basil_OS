import type { BasilBoardVoiceCaptureState } from '../contracts';
import type {
  ActiveAgentTaskSummary,
  BoardActivity,
  BoardActivityKind,
  BoardActivityNativePayload,
  BoardCapabilityId,
  ChatStreamingRequest,
} from './types';

const KIND_ORDER: readonly BoardActivityKind[] = ['recording', 'attention', 'processing', 'paused', 'ready'];

/** The most urgent of the kinds, or ready when there are none. */
export function mergeActivityKinds(kinds: ReadonlyArray<BoardActivityKind | null | undefined>): BoardActivityKind {
  let best = KIND_ORDER.length - 1;
  for (const kind of kinds) {
    if (!kind) continue;
    const rank = KIND_ORDER.indexOf(kind);
    if (rank >= 0 && rank < best) best = rank;
  }
  return KIND_ORDER[best];
}

/** What a running agent task adds to the Board. A paused task adds nothing, as the Agent Tasks header does for the other tasks it is not showing. */
export function agentTaskActivityKind(status: string): BoardActivityKind | null {
  if (status === 'awaiting_user_input') return 'attention';
  if (status === 'capturing' || status === 'routing' || status === 'processing') return 'processing';
  return null;
}

/** What a voice capture adds to the Board. */
export function voiceActivityKind(state: BasilBoardVoiceCaptureState): BoardActivityKind | null {
  if (state === 'starting' || state === 'recording') return 'recording';
  if (state === 'processing') return 'processing';
  return null;
}

export interface BoardActivityInputs {
  /** Every tab in the rail. A capability whose tab is not there is not on the Board. */
  presentTabIds: ReadonlySet<string>;
  /** Tabs that are open in a Board window of their own. */
  detachedTabIds: ReadonlySet<string>;
  detachedConversationIds: ReadonlySet<string>;
  native: BoardActivityNativePayload | null;
  agentTasks: readonly ActiveAgentTaskSummary[];
  chatStreaming: readonly ChatStreamingRequest[];
  chatVoiceState: BasilBoardVoiceCaptureState;
  homeVoiceState: BasilBoardVoiceCaptureState;
}

/** The tabs whose content is open in a window of its own, so the rail has nothing to offer to detach: a Board window for To-Dos, the capability's own window for the others. */
export function tabsOpenInOwnWindow(
  detachedTabIds: ReadonlySet<string>,
  native: BoardActivityNativePayload | null,
): ReadonlySet<string> {
  const open = new Set(detachedTabIds);
  if (native?.standaloneVisible.agentTasks) open.add('agent_tasks');
  if (native?.standaloneVisible.meetings) open.add('meetings');
  if (native?.standaloneVisible.chats) open.add('chats');
  return open;
}

const TODO_ORIGINS: ReadonlySet<string> = new Set(['todo', 'todo_workspace']);

/** Works out what the header bubble and each rail item should show. A capability that is open in its own window contributes nothing, because it is no longer part of the Board. */
export function computeBoardActivity(inputs: BoardActivityInputs): BoardActivity {
  const { presentTabIds, detachedTabIds, detachedConversationIds, native } = inputs;
  const isEmbedded = (tabId: BoardCapabilityId, standalone: boolean): boolean =>
    presentTabIds.has(tabId) && !detachedTabIds.has(tabId) && !standalone;

  const detachedRoots = new Set(native?.detachedAgentRootIds ?? []);
  const boardTasks = inputs.agentTasks.filter((task) => !detachedRoots.has(task.root_task_id || task.id));
  const taskKinds = (include: (task: ActiveAgentTaskSummary) => boolean) =>
    boardTasks.filter(include).map((task) => agentTaskActivityKind(task.status));

  const capabilityKinds: Record<BoardCapabilityId, BoardActivityKind | null> = {
    agent_tasks: null,
    todos: null,
    chats: null,
    meetings: null,
  };

  if (isEmbedded('agent_tasks', native?.standaloneVisible.agentTasks ?? false)) {
    capabilityKinds.agent_tasks = mergeOrNull(taskKinds(() => true));
  }

  if (isEmbedded('todos', false)) {
    capabilityKinds.todos = mergeOrNull(taskKinds((task) => TODO_ORIGINS.has(task.origin_type ?? '')));
  }

  if (isEmbedded('chats', native?.standaloneVisible.chats ?? false)) {
    const streaming = inputs.chatStreaming
      .filter((request) => !request.conversationId || !detachedConversationIds.has(request.conversationId))
      .map((): BoardActivityKind => 'processing');
    capabilityKinds.chats = mergeOrNull([
      ...taskKinds((task) => task.origin_type === 'conversation'),
      ...streaming,
      voiceActivityKind(inputs.chatVoiceState),
    ]);
  }

  if (isEmbedded('meetings', native?.standaloneVisible.meetings ?? false)) {
    const meeting = native?.meeting ?? 'idle';
    capabilityKinds.meetings = meeting === 'idle' ? null : meeting;
  }

  const capabilities: Partial<Record<BoardCapabilityId, BoardActivityKind>> = {};
  for (const id of Object.keys(capabilityKinds) as BoardCapabilityId[]) {
    const kind = capabilityKinds[id];
    if (kind) capabilities[id] = kind;
  }

  return {
    header: mergeActivityKinds([...Object.values(capabilities), voiceActivityKind(inputs.homeVoiceState)]),
    capabilities,
  };
}

function mergeOrNull(kinds: ReadonlyArray<BoardActivityKind | null>): BoardActivityKind | null {
  const present = kinds.filter((kind): kind is BoardActivityKind => kind !== null);
  return present.length === 0 ? null : mergeActivityKinds(present);
}

/** How the header bubble draws each kind: the same colors the Agent Tasks header and the Notetaker use for the same state. */
export interface BoardBubblePresentation {
  mode: 'ambient' | 'audioResponsive' | 'processing';
  baseColor: string;
  accentColor: string;
  accentDeepen: number;
}

export function boardBubblePresentation(kind: BoardActivityKind): BoardBubblePresentation {
  switch (kind) {
    case 'recording':
      return { mode: 'audioResponsive', baseColor: 'var(--recording-base)', accentColor: 'var(--recording-accent)', accentDeepen: 0 };
    case 'attention':
      return { mode: 'processing', baseColor: 'var(--warning-base)', accentColor: '#FFFFFF', accentDeepen: 0.55 };
    case 'processing':
      return { mode: 'processing', baseColor: 'var(--processing-base)', accentColor: 'var(--processing-accent)', accentDeepen: 0 };
    case 'paused':
      return { mode: 'ambient', baseColor: 'var(--text-tertiary)', accentColor: '#FFFFFF', accentDeepen: 0 };
    case 'ready':
      return { mode: 'ambient', baseColor: 'var(--ready-base)', accentColor: 'var(--ready-accent)', accentDeepen: 0 };
  }
}

/** The hover tooltip on the header bubble for each kind. */
export function boardBubbleTitle(kind: BoardActivityKind): string {
  switch (kind) {
    case 'recording': return 'Recording: your microphone is open';
    case 'attention': return 'Needs your input';
    case 'processing': return 'Working on it';
    case 'paused': return 'Paused';
    case 'ready': return 'Ready';
  }
}

/** The words a screen reader gets for a rail item's activity. */
export function activityLabel(kind: BoardActivityKind): string {
  switch (kind) {
    case 'recording': return 'recording';
    case 'attention': return 'needs your input';
    case 'processing': return 'working';
    case 'paused': return 'paused';
    case 'ready': return 'ready';
  }
}
