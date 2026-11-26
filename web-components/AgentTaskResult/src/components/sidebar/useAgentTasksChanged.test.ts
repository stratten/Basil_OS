import { describe, expect, it } from 'vitest';
import type { WSEvent } from '../../types';
import { parseAgentTasksChange } from './useAgentTasksChanged';

const event = (fields: Record<string, unknown>) => ({ event_type: 'agent_tasks_changed', ...fields }) as unknown as WSEvent;

describe('parseAgentTasksChange', () => {
  it('reads the action, the chains and the tasks', () => {
    expect(parseAgentTasksChange(event({ action: 'delete', root_task_ids: ['r1'], task_ids: ['r1', 't2'] }))).toEqual({
      action: 'delete',
      rootTaskIds: ['r1'],
      taskIds: ['r1', 't2'],
    });
  });

  it('ignores other events, unknown actions, events that name nothing, and entries that are not ids', () => {
    expect(parseAgentTasksChange({ event_type: 'agent_task_canceled' } as WSEvent)).toBeNull();
    expect(parseAgentTasksChange(event({ action: 'explode', root_task_ids: ['r1'], task_ids: [] }))).toBeNull();
    expect(parseAgentTasksChange(event({ action: 'archive', root_task_ids: [], task_ids: [] }))).toBeNull();
    expect(parseAgentTasksChange(event({ action: 'archive' }))).toBeNull();
    expect(parseAgentTasksChange(event({ action: 'archive', root_task_ids: ['r1', 4, '', null], task_ids: 'r1' }))).toEqual({
      action: 'archive',
      rootTaskIds: ['r1'],
      taskIds: [],
    });
  });
});
