import { describe, expect, it } from 'vitest';
import type { WSEvent } from '../../types';
import { AgentStore } from './websocketHandlers';

const event = (fields: Record<string, unknown>) => fields as unknown as WSEvent;

describe('AgentStore events that have no handler', () => {
  it('never open a task this window does not hold, whatever the event is called', () => {
    const store = new AgentStore();

    for (const eventType of ['some_future_sidecar_update', 'agent_task_follow_up_changed_v2', 'background_jobs_snapshot']) {
      store.handleWSEvent(event({ event_type: eventType, agent_task_id: 'old-chain', root_task_id: 'old-chain' }));
    }

    expect(store.getAgent('old-chain')).toBeUndefined();
    expect(store.getAllAgents()).toHaveLength(0);
    expect(store.getSelectedAgentId()).toBeNull();
  });

  it('are also dropped when they name a turn of a chain the window does not hold', () => {
    const store = new AgentStore();

    store.handleWSEvent(event({ event_type: 'some_future_sidecar_update', agent_task_id: 'turn-2', root_task_id: 'old-root' }));

    expect(store.getAllAgents()).toHaveLength(0);
  });

  it('leave a task the window already holds exactly as it was', () => {
    const store = new AgentStore();
    store.registerAgent('root-done');
    store.handleWSEvent(event({ event_type: 'agent_task_result', agent_task_id: 'root-done', success: true, result: 'Finished' }));
    const before = store.getAgent('root-done');
    expect(before?.status).toBe('completed');

    store.handleWSEvent(event({ event_type: 'some_future_sidecar_update', agent_task_id: 'root-done', root_task_id: 'root-done' }));

    expect(store.getAgent('root-done')?.status).toBe('completed');
    expect(store.getAllAgents()).toHaveLength(1);
  });

  it('still let every real run event open a task this window met mid-run', () => {
    for (const eventType of ['agent_task_progress', 'agent_task_result', 'agent_task_origin', 'step_progress_update', 'agent_task_streaming']) {
      const store = new AgentStore();

      store.handleWSEvent(event({ event_type: eventType, agent_task_id: `run-${eventType}`, status: 'running' }));

      expect(store.getAgent(`run-${eventType}`), eventType).toBeDefined();
    }
  });
});
