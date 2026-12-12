import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  archiveAgentTask,
  getAgentTaskChainVersion,
  getAgentTaskDetail,
  getAgentTaskExecutionTimeline,
  getTodoOriginDetail,
  listAgentTasks,
  renameAgentTask,
  searchAgentTasks,
  setBaseUrl,
  submitApprovalDecision,
  unarchiveAgentTask,
} from './api';

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

describe('long task chains', () => {
  it('asks for the lean detail', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({ id: 'root' }));
    vi.stubGlobal('fetch', fetchMock);
    setBaseUrl(8123);

    await getAgentTaskDetail('root');

    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:8123/api/v1/agent-tasks/root?timeline=lean');
  });

  it('shares one round trip between overlapping requests for the same chain, then asks again afterwards', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fetchMock = vi.fn().mockImplementation(async () => {
      await gate;
      return jsonResponse({ id: 'root' });
    });
    vi.stubGlobal('fetch', fetchMock);
    setBaseUrl(8123);

    const first = getAgentTaskDetail('root');
    const second = getAgentTaskDetail('root');
    const other = getAgentTaskDetail('other');
    release();
    await Promise.all([first, second, other]);

    expect(first).toBe(second);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockClear();
    await getAgentTaskDetail('root');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('lets a failed shared request be retried', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('nope', { status: 500 }))
      .mockResolvedValueOnce(jsonResponse({ id: 'root' }));
    vi.stubGlobal('fetch', fetchMock);
    setBaseUrl(8123);

    await expect(getAgentTaskDetail('root')).rejects.toBeDefined();
    await expect(getAgentTaskDetail('root')).resolves.toEqual({ id: 'root' });
  });

  it('encodes the id when it loads one turn timeline and when it checks a chain version', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => jsonResponse({}));
    vi.stubGlobal('fetch', fetchMock);
    setBaseUrl(8123);

    await getAgentTaskExecutionTimeline('a/b');
    await getAgentTaskChainVersion('a/b');

    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      'http://localhost:8123/api/v1/agent-tasks/a%2Fb/execution-timeline',
      'http://localhost:8123/api/v1/agent-tasks/a%2Fb/chain-version',
    ]);
  });
});

describe('submitApprovalDecision', () => {
  it('posts ownership and revision to the current Agent Task approval route', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ success: true, message: 'approved' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    vi.stubGlobal('fetch', fetchMock);
    setBaseUrl(8123);

    await submitApprovalDecision({
      approval_id: 'approval-1',
      command: 'pwd',
      approved: true,
      remember_choice: false,
      agent_task_id: 'child-turn',
      expected_revision: 2,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8123/api/v1/agent-tasks/approval/decide',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"agent_task_id":"child-turn"'),
      }),
    );
  });
});

describe('getTodoOriginDetail', () => {
  it('fetches an encoded To-Do identifier and returns its source lineage', async () => {
    const payload = {
      id: 'todo/a',
      sources: [{
        source_kind: 'meeting_analysis_proposal',
        source_id: 'meeting-1:analysis.json:proposal-1',
        source_locator: { meeting_id: 'meeting-1' },
      }],
    };
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify(payload),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    vi.stubGlobal('fetch', fetchMock);
    setBaseUrl(8123);

    await expect(getTodoOriginDetail('todo/a')).resolves.toEqual(payload);
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8123/api/v1/todos/items/todo%2Fa',
      expect.objectContaining({ method: 'GET' }),
    );
  });
});

describe('archive API helpers', () => {
  function stubFetch(payload: unknown) {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(
      JSON.stringify(payload),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ));
    vi.stubGlobal('fetch', fetchMock);
    setBaseUrl(8123);
    return fetchMock;
  }

  it('omits the archived parameter by default and sends archived=true on request for history and search', async () => {
    const fetchMock = stubFetch({ agentTasks: [], total_count: 0, has_more: false });

    await listAgentTasks(25, 0);
    await listAgentTasks(25, 0, undefined, { archived: true });
    await searchAgentTasks('invoice', 25, 0);
    await searchAgentTasks('invoice', 25, 0, { archived: true });

    const urls = fetchMock.mock.calls.map(call => String(call[0]));
    expect(urls[0]).not.toContain('archived');
    expect(urls[1]).toContain('archived=true');
    expect(urls[2]).not.toContain('archived');
    expect(urls[3]).toContain('archived=true');
    expect(urls[3]).toContain('query=invoice');
  });

  it('sends the sidebar filters on both the list and the search and omits unset ones', async () => {
    const fetchMock = stubFetch({ agentTasks: [], total_count: 0, has_more: false });
    const filters = { start_date: '2026-03-01T05:00:00.000Z', source: 'scheduled', status: 'active', has_documents: false, turns: 'follow_ups', app: undefined };

    await listAgentTasks(25, 0, undefined, { filters });
    await searchAgentTasks('invoice', 25, 0, { filters });
    await listAgentTasks(25, 0, undefined, { filters: {} });

    const [listUrl, searchUrl, bareUrl] = fetchMock.mock.calls.map(call => new URL(String(call[0])));
    for (const url of [listUrl, searchUrl]) {
      expect(url.searchParams.get('start_date')).toBe('2026-03-01T05:00:00.000Z');
      expect(url.searchParams.get('source')).toBe('scheduled');
      expect(url.searchParams.get('status')).toBe('active');
      expect(url.searchParams.get('has_documents')).toBe('false');
      expect(url.searchParams.get('turns')).toBe('follow_ups');
      expect(url.searchParams.has('app')).toBe(false);
      expect(url.searchParams.has('end_date')).toBe(false);
    }
    expect(searchUrl.searchParams.get('query')).toBe('invoice');
    expect([...bareUrl.searchParams.keys()].sort()).toEqual(['limit', 'offset']);
  });

  it('posts to the archive and unarchive routes of the chain', async () => {
    const fetchMock = stubFetch({ success: true });

    await archiveAgentTask('task-1');
    await unarchiveAgentTask('task-1');

    expect(fetchMock).toHaveBeenNthCalledWith(1, 'http://localhost:8123/api/v1/agent-tasks/task-1/archive', expect.objectContaining({ method: 'POST' }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'http://localhost:8123/api/v1/agent-tasks/task-1/unarchive', expect.objectContaining({ method: 'POST' }));
  });

  it('posts the typed title to the rename route of the chain and resolves with the title the server saved', async () => {
    const fetchMock = stubFetch({ success: true, title: 'Launch checklist' });

    const saved = await renameAgentTask('task/1', 'Launch  checklist');

    expect(saved.title).toBe('Launch checklist');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8123/api/v1/agent-tasks/task%2F1/title',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ title: 'Launch  checklist' }) }),
    );
  });
});
