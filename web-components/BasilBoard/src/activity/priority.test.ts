import { describe, expect, it } from 'vitest';
import {
  activityLabel,
  agentTaskActivityKind,
  boardBubblePresentation,
  boardBubbleTitle,
  computeBoardActivity,
  mergeActivityKinds,
  tabsOpenInOwnWindow,
  voiceActivityKind,
  type BoardActivityInputs,
} from './priority';
import type { ActiveAgentTaskSummary, BoardActivityNativePayload } from './types';

const ALL_TABS = new Set(['home', 'chats', 'agent_tasks', 'meetings', 'todos']);

function native(overrides: Partial<BoardActivityNativePayload> = {}): BoardActivityNativePayload {
  return {
    standaloneVisible: { agentTasks: false, meetings: false, chats: false },
    detachedAgentRootIds: [],
    meeting: 'idle',
    ...overrides,
  };
}

function inputs(overrides: Partial<BoardActivityInputs> = {}): BoardActivityInputs {
  return {
    presentTabIds: ALL_TABS,
    detachedTabIds: new Set(),
    detachedConversationIds: new Set(),
    native: native(),
    agentTasks: [],
    chatStreaming: [],
    chatVoiceState: 'idle',
    homeVoiceState: 'idle',
    ...overrides,
  };
}

function task(id: string, status: string, extra: Partial<ActiveAgentTaskSummary> = {}): ActiveAgentTaskSummary {
  return { id, status, root_task_id: id, origin_type: null, ...extra };
}

describe('mergeActivityKinds', () => {
  it('weighs recording over attention over processing over paused over ready', () => {
    expect(mergeActivityKinds(['ready', 'paused', 'processing', 'attention', 'recording'])).toBe('recording');
    expect(mergeActivityKinds(['ready', 'paused', 'processing', 'attention'])).toBe('attention');
    expect(mergeActivityKinds(['ready', 'paused', 'processing'])).toBe('processing');
    expect(mergeActivityKinds(['ready', 'paused'])).toBe('paused');
  });

  it('is ready for nothing at all, for empty entries, and for an unknown kind', () => {
    expect(mergeActivityKinds([])).toBe('ready');
    expect(mergeActivityKinds([null, undefined])).toBe('ready');
    expect(mergeActivityKinds(['bogus' as never])).toBe('ready');
  });
});

describe('agentTaskActivityKind and voiceActivityKind', () => {
  it('reads a task waiting on the person as attention and running work as processing', () => {
    expect(agentTaskActivityKind('awaiting_user_input')).toBe('attention');
    expect(agentTaskActivityKind('routing')).toBe('processing');
    expect(agentTaskActivityKind('processing')).toBe('processing');
    expect(agentTaskActivityKind('capturing')).toBe('processing');
  });

  it('adds nothing for a paused, finished, or unknown task', () => {
    for (const status of ['paused', 'completed', 'failed', 'canceled', '', 'whatever']) {
      expect(agentTaskActivityKind(status)).toBeNull();
    }
  });

  it('reads starting and recording voice as recording and processing as processing', () => {
    expect(voiceActivityKind('starting')).toBe('recording');
    expect(voiceActivityKind('recording')).toBe('recording');
    expect(voiceActivityKind('processing')).toBe('processing');
    expect(voiceActivityKind('idle')).toBeNull();
    expect(voiceActivityKind('error')).toBeNull();
  });
});

describe('computeBoardActivity', () => {
  it('is ready with nothing on any rail item when nothing is happening', () => {
    expect(computeBoardActivity(inputs())).toEqual({ header: 'ready', capabilities: {} });
  });

  it('shows a recording meeting on the header and its rail item even though another tab is showing', () => {
    const activity = computeBoardActivity(inputs({ native: native({ meeting: 'recording' }) }));

    expect(activity.header).toBe('recording');
    expect(activity.capabilities).toEqual({ meetings: 'recording' });
  });

  it('shows both a running agent task and a recording meeting, and the header follows the recording', () => {
    const activity = computeBoardActivity(inputs({
      native: native({ meeting: 'recording' }),
      agentTasks: [task('a', 'processing')],
    }));

    expect(activity.capabilities).toEqual({ meetings: 'recording', agent_tasks: 'processing' });
    expect(activity.header).toBe('recording');
  });

  it('shows a task waiting on the person as attention above work in progress', () => {
    const activity = computeBoardActivity(inputs({ agentTasks: [task('a', 'processing'), task('b', 'awaiting_user_input')] }));

    expect(activity.capabilities.agent_tasks).toBe('attention');
    expect(activity.header).toBe('attention');
  });

  it('shows a paused meeting on the header but ignores a paused agent task', () => {
    expect(computeBoardActivity(inputs({ native: native({ meeting: 'paused' }) })).header).toBe('paused');
    expect(computeBoardActivity(inputs({ agentTasks: [task('a', 'paused')] }))).toEqual({ header: 'ready', capabilities: {} });
  });

  it('shows meeting processing as processing', () => {
    expect(computeBoardActivity(inputs({ native: native({ meeting: 'processing' }) })).capabilities.meetings).toBe('processing');
  });

  it('leaves out a capability open in its own window', () => {
    const activity = computeBoardActivity(inputs({
      native: native({ meeting: 'recording', standaloneVisible: { agentTasks: true, meetings: true, chats: true } }),
      agentTasks: [task('a', 'processing')],
      chatVoiceState: 'recording',
    }));

    expect(activity).toEqual({ header: 'ready', capabilities: {} });
  });

  it('leaves out a tab that is open in a Board window of its own', () => {
    const activity = computeBoardActivity(inputs({
      detachedTabIds: new Set(['todos', 'meetings']),
      native: native({ meeting: 'recording' }),
      agentTasks: [task('a', 'processing', { origin_type: 'todo' })],
    }));

    expect(activity.capabilities).toEqual({ agent_tasks: 'processing' });
  });

  it('leaves out an agent task whose thread is open in its own window, by root or by its own id', () => {
    const activity = computeBoardActivity(inputs({
      native: native({ detachedAgentRootIds: ['root-1', 'solo'] }),
      agentTasks: [task('follow-up', 'processing', { root_task_id: 'root-1' }), task('solo', 'awaiting_user_input', { root_task_id: null })],
    }));

    expect(activity).toEqual({ header: 'ready', capabilities: {} });
  });

  it('still counts the other tasks when one thread is detached', () => {
    const activity = computeBoardActivity(inputs({
      native: native({ detachedAgentRootIds: ['root-1'] }),
      agentTasks: [task('a', 'processing', { root_task_id: 'root-1' }), task('b', 'processing')],
    }));

    expect(activity.capabilities.agent_tasks).toBe('processing');
  });

  it('leaves out a capability whose tab is not in the rail', () => {
    const activity = computeBoardActivity(inputs({
      presentTabIds: new Set(['home', 'chats']),
      native: native({ meeting: 'recording' }),
      agentTasks: [task('a', 'processing')],
    }));

    expect(activity).toEqual({ header: 'ready', capabilities: {} });
  });

  it('counts a to-do task on the To-Dos item and a conversation task on the Chats item, and every task on Agents', () => {
    const activity = computeBoardActivity(inputs({
      agentTasks: [
        task('t', 'processing', { origin_type: 'todo' }),
        task('w', 'awaiting_user_input', { origin_type: 'todo_workspace' }),
        task('c', 'processing', { origin_type: 'conversation' }),
        task('s', 'processing', { origin_type: 'scheduled_task' }),
      ],
    }));

    expect(activity.capabilities).toEqual({ agent_tasks: 'attention', todos: 'attention', chats: 'processing' });
  });

  it('keeps counting a to-do task on the To-Dos item while the Agent Tasks window is open', () => {
    const activity = computeBoardActivity(inputs({
      native: native({ standaloneVisible: { agentTasks: true, meetings: false, chats: false } }),
      agentTasks: [task('t', 'processing', { origin_type: 'todo' })],
    }));

    expect(activity.capabilities).toEqual({ todos: 'processing' });
  });

  it('shows a streaming chat reply, but not one in a conversation that is open in its own window', () => {
    const streaming = [{ requestId: 'r1', conversationId: 'c1' }];

    expect(computeBoardActivity(inputs({ chatStreaming: streaming })).capabilities).toEqual({ chats: 'processing' });
    expect(computeBoardActivity(inputs({ chatStreaming: streaming, detachedConversationIds: new Set(['c1']) })))
      .toEqual({ header: 'ready', capabilities: {} });
    expect(computeBoardActivity(inputs({
      chatStreaming: [{ requestId: 'r2', conversationId: null }],
      detachedConversationIds: new Set(['c1']),
    })).capabilities).toEqual({ chats: 'processing' });
  });

  it('shows chat voice capture on the Chats item and Home voice capture only on the header', () => {
    const chatVoice = computeBoardActivity(inputs({ chatVoiceState: 'recording' }));
    expect(chatVoice.capabilities).toEqual({ chats: 'recording' });
    expect(chatVoice.header).toBe('recording');

    const homeVoice = computeBoardActivity(inputs({ homeVoiceState: 'processing' }));
    expect(homeVoice.capabilities).toEqual({});
    expect(homeVoice.header).toBe('processing');
  });

  it('treats a missing native report as an idle meeting with nothing open in a window', () => {
    expect(computeBoardActivity(inputs({ native: null, agentTasks: [task('a', 'processing')] })).capabilities)
      .toEqual({ agent_tasks: 'processing' });
  });
});

describe('boardBubblePresentation and activityLabel', () => {
  it('draws each kind in the color the rest of the app draws it', () => {
    expect(boardBubblePresentation('recording')).toMatchObject({ mode: 'audioResponsive', baseColor: 'var(--recording-base)' });
    expect(boardBubblePresentation('attention')).toMatchObject({ mode: 'processing', baseColor: 'var(--warning-base)', accentColor: '#FFFFFF' });
    expect(boardBubblePresentation('processing')).toMatchObject({ mode: 'processing', baseColor: 'var(--processing-base)' });
    expect(boardBubblePresentation('paused')).toMatchObject({ mode: 'ambient', baseColor: 'var(--text-tertiary)' });
    expect(boardBubblePresentation('ready')).toMatchObject({ mode: 'ambient', baseColor: 'var(--ready-base)' });
  });

  it('names each kind for a screen reader', () => {
    expect(activityLabel('recording')).toBe('recording');
    expect(activityLabel('attention')).toBe('needs your input');
    expect(activityLabel('processing')).toBe('working');
    expect(activityLabel('paused')).toBe('paused');
    expect(activityLabel('ready')).toBe('ready');
  });
});

describe('tabsOpenInOwnWindow', () => {
  it('combines Board windows with the capabilities that have a window of their own', () => {
    const open = tabsOpenInOwnWindow(
      new Set(['todos']),
      native({ standaloneVisible: { agentTasks: true, meetings: false, chats: true } }),
    );

    expect([...open].sort()).toEqual(['agent_tasks', 'chats', 'todos']);
  });

  it('is just the Board windows before native has reported', () => {
    expect([...tabsOpenInOwnWindow(new Set(['todos']), null)]).toEqual(['todos']);
  });
});

describe('boardBubbleTitle', () => {
  it('gives every activity kind its own hover text, including the paused and attention states that share a mode with others', () => {
    const kinds = ['recording', 'attention', 'processing', 'paused', 'ready'] as const;
    const titles = kinds.map(boardBubbleTitle);

    expect(titles).toEqual(['Recording: your microphone is open', 'Needs your input', 'Working on it', 'Paused', 'Ready']);
    expect(new Set(titles).size).toBe(kinds.length);
  });
});
