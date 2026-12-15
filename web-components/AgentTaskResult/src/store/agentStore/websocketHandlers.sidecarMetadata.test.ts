import { describe, expect, it } from 'vitest';
import type { WSEvent } from '../../types';
import { AgentStore } from './websocketHandlers';

describe('AgentStore sidecar metadata WS events', () => {
  it('ignores standing rules, checklist, entity graph, and background job updates so historical tasks do not register as phantom live runs', () => {
    const store = new AgentStore();

    for (const eventType of [
      'agent_rules_updated',
      'agent_checklist_updated',
      'entity_graph_updated',
      'background_jobs_updated',
    ]) {
      store.handleWSEvent({
        event_type: eventType,
        root_task_id: 'historical-root-1',
        agent_task_id: 'historical-root-1',
      } as unknown as WSEvent);
    }

    expect(store.getAgent('historical-root-1')).toBeUndefined();
    expect(store.getSelectedAgentId()).toBeNull();
  });

  it('does not flip a completed agent back to processing when agent_rules_updated arrives', () => {
    const store = new AgentStore();
    store.registerAgent('root-done');
    store.handleWSEvent({
      event_type: 'agent_task_result',
      agent_task_id: 'root-done',
      success: true,
      result: 'Finished',
    });
    expect(store.getAgent('root-done')?.status).toBe('completed');

    store.handleWSEvent({
      event_type: 'agent_rules_updated',
      scope: 'chain',
      root_task_id: 'root-done',
      agent_task_id: 'root-done',
    } as unknown as WSEvent);

    expect(store.getAgent('root-done')?.status).toBe('completed');
  });
});
