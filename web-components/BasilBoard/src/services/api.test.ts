import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const agentTaskApiMocks = vi.hoisted(() => ({
  setBaseUrl: vi.fn(),
}));
vi.mock('@agent-task/services/api', () => agentTaskApiMocks);

import { configureApiBaseUrl, getActiveAgentTasks, getApiBaseUrl } from './api';

describe('configureApiBaseUrl', () => {
  beforeEach(() => {
    agentTaskApiMocks.setBaseUrl.mockReset();
  });

  it('configures the shared artifact revision client with the Board host port', () => {
    configureApiBaseUrl('http://127.0.0.1:9123/');

    expect(getApiBaseUrl()).toBe('http://127.0.0.1:9123');
    expect(agentTaskApiMocks.setBaseUrl).toHaveBeenCalledWith(9123);
  });
});

describe('getActiveAgentTasks', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    configureApiBaseUrl('http://127.0.0.1:8000');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('reads active unarchived chains from the shared agent task history route', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        agentTasks: [
          { id: 'root-1', status: 'awaiting_user_input', origin_type: 'todo', verification_status: 'resolved' },
          { id: 'root-2', status: 'completed', origin_type: null, verification_status: 'pending' },
        ],
      }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await getActiveAgentTasks();

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8000/api/v1/agent-tasks/history?status=active&limit=300',
      expect.any(Object),
    );
    expect(result).toEqual({
      agents: [
        { id: 'root-1', status: 'awaiting_user_input', root_task_id: 'root-1', origin_type: 'todo' },
        { id: 'root-2', status: 'processing', root_task_id: 'root-2', origin_type: null },
      ],
    });
  });
});
