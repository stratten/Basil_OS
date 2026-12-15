import { describe, expect, it } from 'vitest';
import type { WSEvent } from '../../types';
import { AgentStore } from './websocketHandlers';

describe('surface_steering tasks are excluded from AgentTaskResult', () => {
  it('ignores every WebSocket event tagged with session_type=surface_steering regardless of event type', () => {
    const store = new AgentStore();

    const events: WSEvent[] = [
      {
        event_type: 'agent_task_progress',
        agent_task_id: 'steer-task-1',
        session_type: 'surface_steering',
        step: 'Filtering view',
      },
      {
        event_type: 'dynamic_step_updated',
        agent_task_id: 'steer-task-1',
        session_type: 'surface_steering',
        status: 'in_progress',
      },
      {
        event_type: 'agent_progress_update',
        agent_task_id: 'steer-task-1',
        session_type: 'surface_steering',
        message: 'Still working',
      },
      {
        event_type: 'execution_approval_request',
        agent_task_id: 'steer-task-1',
        session_type: 'surface_steering',
        approval_id: 'appr-1',
      },
      {
        event_type: 'agent_task_result',
        agent_task_id: 'steer-task-1',
        session_type: 'surface_steering',
        result: 'Showing contacts in table view.',
      },
    ];

    for (const event of events) {
      store.handleWSEvent(event);
    }

    expect(store.getAgent('steer-task-1')).toBeUndefined();
    expect(store.getAllAgents()).toHaveLength(0);
    expect(store.getSelectedAgentId()).toBeNull();
  });

  it('still accepts normal chain events', () => {
    const store = new AgentStore();

    store.handleWSEvent({
      event_type: 'agent_task_progress',
      agent_task_id: 'normal-task-1',
      session_type: 'chain',
      step: 'Working',
    });

    expect(store.getAgent('normal-task-1')).toBeDefined();
  });
});
