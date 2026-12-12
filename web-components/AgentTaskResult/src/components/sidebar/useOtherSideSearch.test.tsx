import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTaskListItem } from '../../types';
import { EMPTY_SIDEBAR_FILTERS } from './sidebarFilters';
import { useOtherSideSearch } from './useOtherSideSearch';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const apiMocks = vi.hoisted(() => ({ searchAgentTasks: vi.fn() }));
vi.mock('../../services/api', () => apiMocks);

const task = (id: string): AgentTaskListItem => ({ id, title: id }) as AgentTaskListItem;

type Hook = ReturnType<typeof useOtherSideSearch>;

function mountHook() {
  const ref: { current: Hook | null } = { current: null };
  function Probe() {
    ref.current = useOtherSideSearch();
    return null;
  }
  const container = document.createElement('div');
  const root = createRoot(container);
  act(() => { root.render(<Probe />); });
  return {
    hook: () => ref.current as Hook,
    unmount: () => act(() => { root.unmount(); }),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useOtherSideSearch', () => {
  it('starts idle with no results', () => {
    const view = mountHook();
    expect(view.hook().status).toBe('idle');
    expect(view.hook().items).toEqual([]);
    view.unmount();
  });

  it('searches the archived side from Tasks and the Tasks side from Archived, carrying the filters', async () => {
    apiMocks.searchAgentTasks.mockResolvedValue({ agentTasks: [task('a1')] });
    const view = mountHook();
    const filters = { ...EMPTY_SIDEBAR_FILTERS };

    await act(async () => { await view.hook().search('invoice', true, filters, 300); });
    expect(apiMocks.searchAgentTasks).toHaveBeenLastCalledWith('invoice', 300, 0, { archived: true });
    expect(view.hook().status).toBe('done');
    expect(view.hook().items.map(item => item.id)).toEqual(['a1']);

    await act(async () => { await view.hook().search('invoice', false, filters, 300); });
    expect(apiMocks.searchAgentTasks).toHaveBeenLastCalledWith('invoice', 300, 0, { archived: false });
    view.unmount();
  });

  it('reports a finished search with no matches as done and empty, not as an error', async () => {
    apiMocks.searchAgentTasks.mockResolvedValue({ agentTasks: [] });
    const view = mountHook();

    await act(async () => { await view.hook().search('nothing', true, EMPTY_SIDEBAR_FILTERS, 300); });

    expect(view.hook().status).toBe('done');
    expect(view.hook().items).toEqual([]);
    view.unmount();
  });

  it('reports a failed search as an error and clears stale results', async () => {
    apiMocks.searchAgentTasks.mockResolvedValueOnce({ agentTasks: [task('old')] });
    apiMocks.searchAgentTasks.mockRejectedValueOnce(new Error('offline'));
    const view = mountHook();

    await act(async () => { await view.hook().search('first', true, EMPTY_SIDEBAR_FILTERS, 300); });
    await act(async () => { await view.hook().search('second', true, EMPTY_SIDEBAR_FILTERS, 300); });

    expect(view.hook().status).toBe('error');
    expect(view.hook().items).toEqual([]);
    view.unmount();
  });

  it('shows loading while the request is in flight', async () => {
    const pending = deferred<{ agentTasks: AgentTaskListItem[] }>();
    apiMocks.searchAgentTasks.mockReturnValue(pending.promise);
    const view = mountHook();

    let running!: Promise<void>;
    act(() => { running = view.hook().search('slow', true, EMPTY_SIDEBAR_FILTERS, 300); });
    expect(view.hook().status).toBe('loading');

    await act(async () => { pending.resolve({ agentTasks: [task('late')] }); await running; });
    expect(view.hook().status).toBe('done');
    view.unmount();
  });

  it('ignores a response that arrives after a reset', async () => {
    const pending = deferred<{ agentTasks: AgentTaskListItem[] }>();
    apiMocks.searchAgentTasks.mockReturnValue(pending.promise);
    const view = mountHook();

    let running!: Promise<void>;
    act(() => { running = view.hook().search('stale', true, EMPTY_SIDEBAR_FILTERS, 300); });
    act(() => { view.hook().reset(); });
    await act(async () => { pending.resolve({ agentTasks: [task('stale-row')] }); await running; });

    expect(view.hook().status).toBe('idle');
    expect(view.hook().items).toEqual([]);
    view.unmount();
  });

  it('keeps only the newest of two overlapping searches', async () => {
    const first = deferred<{ agentTasks: AgentTaskListItem[] }>();
    const second = deferred<{ agentTasks: AgentTaskListItem[] }>();
    apiMocks.searchAgentTasks.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const view = mountHook();

    let runningFirst!: Promise<void>;
    let runningSecond!: Promise<void>;
    act(() => { runningFirst = view.hook().search('one', true, EMPTY_SIDEBAR_FILTERS, 300); });
    act(() => { runningSecond = view.hook().search('two', true, EMPTY_SIDEBAR_FILTERS, 300); });
    await act(async () => { second.resolve({ agentTasks: [task('two-row')] }); await runningSecond; });
    await act(async () => { first.resolve({ agentTasks: [task('one-row')] }); await runningFirst; });

    expect(view.hook().items.map(item => item.id)).toEqual(['two-row']);
    view.unmount();
  });

  it('drops rows that left that side, and leaves the list untouched when none match', async () => {
    apiMocks.searchAgentTasks.mockResolvedValue({ agentTasks: [task('a'), task('b'), task('c')] });
    const view = mountHook();
    await act(async () => { await view.hook().search('x', true, EMPTY_SIDEBAR_FILTERS, 300); });
    const before = view.hook().items;

    act(() => { view.hook().removeIds(new Set(['zzz'])); });
    expect(view.hook().items).toBe(before);

    act(() => { view.hook().removeIds(new Set(['a', 'c'])); });
    expect(view.hook().items.map(item => item.id)).toEqual(['b']);
    view.unmount();
  });
});
