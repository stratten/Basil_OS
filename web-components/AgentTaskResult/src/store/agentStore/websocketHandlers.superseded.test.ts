import { describe, expect, it } from 'vitest';
import { AgentStore } from './websocketHandlers';

describe('a turn that a newer follow-up replaced', () => {
  it('does not cancel the conversation in a window that did not send the follow-up, and still shows the newer turn live', () => {
    const store = new AgentStore();
    store.registerAgent('root-1');
    store.updateStatus('root-1', 'processing');

    store.handleWSEvent({
      event_type: 'agent_task_canceled',
      agent_task_id: 'root-1',
      root_task_id: 'root-1',
      message: 'Superseded by a newer follow-up',
      superseded_by: 'follow-1',
    });

    expect(store.getAgent('root-1')?.isCanceled).toBe(false);
    expect(store.getAgent('root-1')?.status).toBe('processing');

    store.handleWSEvent({
      event_type: 'agent_progress_update',
      agent_task_id: 'follow-1',
      root_task_id: 'root-1',
      timeline_entry: { id: 'step-1', type: 'step', timestamp: '2026-12-18T16:00:00Z', content: 'Reading the inbox', metadata: { progress_status: 'in_progress' } },
    });

    expect(store.getAgent('root-1')?.isCanceled).toBe(false);
    expect(store.getAgent('root-1')?.executionTimeline.map(entry => entry.content)).toContain('Reading the inbox');
  });

  it('still cancels the conversation for an ordinary cancellation', () => {
    const store = new AgentStore();
    store.registerAgent('root-1');
    store.updateStatus('root-1', 'processing');

    store.handleWSEvent({ event_type: 'agent_task_canceled', agent_task_id: 'root-1', root_task_id: 'root-1', message: 'Canceled by the user' });

    expect(store.getAgent('root-1')?.isCanceled).toBe(true);
  });
});
