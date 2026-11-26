import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearHistoryResultCache, loadHistoryResult, MAX_CACHED_HISTORY_CHAINS } from './loadHistoryResult';
import { getTurnTimelineStatus, requestTurnTimeline, resetTurnTimelinesForTests } from '../../store/turnTimelineStore';

const { getAgentTaskDetail, getAgentTaskSearchMatches, getAgentTaskChainVersion, getAgentTaskExecutionTimeline } = vi.hoisted(() => ({
  getAgentTaskDetail: vi.fn(),
  getAgentTaskSearchMatches: vi.fn(),
  getAgentTaskChainVersion: vi.fn(),
  getAgentTaskExecutionTimeline: vi.fn(),
}));

vi.mock('../../services/api', () => ({
  getAgentTaskDetail,
  getAgentTaskSearchMatches,
  getAgentTaskChainVersion,
  getAgentTaskExecutionTimeline,
}));

const detail = {
  id: 'root',
  original_prompt: 'Plan the Lisbon trip',
  transcribed_prompt: 'Plan the Lisbon trip',
  timestamp: '2026-09-24T12:00:00.000Z',
  status: 'completed',
  files: [],
  reference_paths: [],
  follow_ups: [],
};

describe('loadHistoryResult', () => {
  beforeEach(() => {
    clearHistoryResultCache();
    resetTurnTimelinesForTests();
    getAgentTaskDetail.mockReset().mockResolvedValue(detail);
    getAgentTaskSearchMatches.mockReset();
    getAgentTaskChainVersion.mockReset();
    getAgentTaskExecutionTimeline.mockReset();
  });

  it('asks only for the detail when the search box is empty', async () => {
    const result = await loadHistoryResult('root', '   ');
    expect(getAgentTaskSearchMatches).not.toHaveBeenCalled();
    expect(result.focus).toBeNull();
    expect(result.displayable.agentTaskId).toBe('root');
  });

  it('builds a focus from the matching turns, using the trimmed query', async () => {
    getAgentTaskSearchMatches.mockResolvedValue({ tokens: ['lisbon'], matched_turn_ids: ['root'] });
    const result = await loadHistoryResult('root', '  Lisbon ');
    expect(getAgentTaskSearchMatches).toHaveBeenCalledWith('root', 'Lisbon');
    expect(result.focus).toEqual({ scopeId: 'root', query: 'Lisbon', tokens: ['lisbon'], matchedIds: ['root'] });
  });

  it('opens the task without a focus when no turn matched', async () => {
    getAgentTaskSearchMatches.mockResolvedValue({ tokens: ['zebra'], matched_turn_ids: [] });
    expect((await loadHistoryResult('root', 'zebra')).focus).toBeNull();
  });

  it('opens the task normally when the match lookup fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getAgentTaskSearchMatches.mockRejectedValue(new Error('404'));
    const result = await loadHistoryResult('root', 'lisbon');
    expect(result.focus).toBeNull();
    expect(result.displayable.agentTaskId).toBe('root');
    warn.mockRestore();
  });

  it('still fails when the detail itself cannot be loaded', async () => {
    getAgentTaskDetail.mockRejectedValue(new Error('boom'));
    getAgentTaskSearchMatches.mockResolvedValue({ tokens: ['lisbon'], matched_turn_ids: ['root'] });
    await expect(loadHistoryResult('root', 'lisbon')).rejects.toThrow('boom');
  });
});

describe('loadHistoryResult reopening a finished chain', () => {
  const settledDetail = (id: string, version: string | null = 'v1') => ({
    ...detail,
    id,
    chain_version: version,
    follow_ups: [{
      id: `${id}-follow-up`,
      original_prompt: 'Next',
      timestamp: '2026-09-24T12:05:00.000Z',
      status: 'completed',
      files: [],
      reference_paths: [],
      chain_sequence_number: 1,
    }],
  });
  const unchanged = (version = 'v1') => ({ agent_task_id: 'root', chain_version: version, settled: true });

  beforeEach(() => {
    clearHistoryResultCache();
    resetTurnTimelinesForTests();
    getAgentTaskDetail.mockReset().mockResolvedValue(settledDetail('root'));
    getAgentTaskSearchMatches.mockReset();
    getAgentTaskChainVersion.mockReset().mockResolvedValue(unchanged());
    getAgentTaskExecutionTimeline.mockReset().mockResolvedValue({ agent_task_id: 'x', execution_timeline: [] });
  });

  it('loads the chain the first time and from memory after one version check the second time', async () => {
    const first = await loadHistoryResult('root', '');
    expect(getAgentTaskChainVersion).not.toHaveBeenCalled();

    const second = await loadHistoryResult('root', '');
    expect(getAgentTaskChainVersion).toHaveBeenCalledWith('root');
    expect(getAgentTaskDetail).toHaveBeenCalledTimes(1);
    expect(second.displayable.agentTaskHistory.map(item => item.id)).toEqual(first.displayable.agentTaskHistory.map(item => item.id));
  });

  it('hands out a separate history list each time so a caller cannot change what is kept', async () => {
    await loadHistoryResult('root', '');
    const second = await loadHistoryResult('root', '');
    second.displayable.agentTaskHistory.pop();
    const third = await loadHistoryResult('root', '');
    expect(third.displayable.agentTaskHistory.length).toBe(1);
  });

  it('still applies the search jump to a copy served from memory', async () => {
    await loadHistoryResult('root', '');
    getAgentTaskSearchMatches.mockResolvedValue({ tokens: ['next'], matched_turn_ids: ['root-follow-up'] });
    const result = await loadHistoryResult('root', 'next');
    expect(getAgentTaskDetail).toHaveBeenCalledTimes(1);
    expect(result.focus?.matchedIds).toEqual(['root-follow-up']);
  });

  it('reloads when the chain has changed, and forgets the timelines it had fetched for it', async () => {
    await loadHistoryResult('root', '');
    requestTurnTimeline('root-follow-up');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(getTurnTimelineStatus('root-follow-up')).toBe('loaded');

    getAgentTaskChainVersion.mockResolvedValue(unchanged('v2'));
    getAgentTaskDetail.mockResolvedValue(settledDetail('root', 'v2'));
    await loadHistoryResult('root', '');

    expect(getAgentTaskDetail).toHaveBeenCalledTimes(2);
    expect(getTurnTimelineStatus('root-follow-up')).toBe('idle');
  });

  it('reloads when the server says the chain has not settled', async () => {
    await loadHistoryResult('root', '');
    getAgentTaskChainVersion.mockResolvedValue({ agent_task_id: 'root', chain_version: 'v1', settled: false });
    await loadHistoryResult('root', '');
    expect(getAgentTaskDetail).toHaveBeenCalledTimes(2);
  });

  it('reloads when the version check fails', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    await loadHistoryResult('root', '');
    getAgentTaskChainVersion.mockRejectedValue(new Error('404'));
    const result = await loadHistoryResult('root', '');
    expect(getAgentTaskDetail).toHaveBeenCalledTimes(2);
    expect(result.displayable.agentTaskId).toBe('root-follow-up');
    debug.mockRestore();
  });

  it('keeps nothing for a chain the server has not versioned', async () => {
    getAgentTaskDetail.mockResolvedValue(settledDetail('root', null));
    await loadHistoryResult('root', '');
    await loadHistoryResult('root', '');
    expect(getAgentTaskChainVersion).not.toHaveBeenCalled();
    expect(getAgentTaskDetail).toHaveBeenCalledTimes(2);
  });

  it('keeps only the most recently opened chains', async () => {
    getAgentTaskDetail.mockImplementation(async (id: string) => settledDetail(id));
    getAgentTaskChainVersion.mockImplementation(async (id: string) => ({ agent_task_id: id, chain_version: 'v1', settled: true }));
    const ids = Array.from({ length: MAX_CACHED_HISTORY_CHAINS + 1 }, (_, index) => `chain-${index}`);
    for (const id of ids) await loadHistoryResult(id, '');
    getAgentTaskDetail.mockClear();

    await loadHistoryResult(ids[ids.length - 1], '');
    expect(getAgentTaskDetail).not.toHaveBeenCalled();
    await loadHistoryResult(ids[0], '');
    expect(getAgentTaskDetail).toHaveBeenCalledTimes(1);
  });

  it('does not keep a chain whose load failed', async () => {
    getAgentTaskDetail.mockRejectedValueOnce(new Error('boom'));
    await expect(loadHistoryResult('root', '')).rejects.toThrow('boom');
    await loadHistoryResult('root', '');
    expect(getAgentTaskChainVersion).not.toHaveBeenCalled();
    expect(getAgentTaskDetail).toHaveBeenCalledTimes(2);
  });
});
