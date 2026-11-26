// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineEntry } from '../types';

const { getAgentTaskExecutionTimeline } = vi.hoisted(() => ({ getAgentTaskExecutionTimeline: vi.fn() }));
vi.mock('../services/api', () => ({ getAgentTaskExecutionTimeline }));

import {
  forgetTurnTimelines,
  getTurnTimeline,
  getTurnTimelineSnapshot,
  getTurnTimelineStatus,
  MAX_CONCURRENT_TIMELINE_FETCHES,
  MAX_LOADED_TURN_TIMELINES,
  requestTurnTimeline,
  resetTurnTimelinesForTests,
  stepDetailsForLoadedTimeline,
  subscribeToTurnTimelines,
} from './turnTimelineStore';

interface Deferred {
  turnId: string;
  resolve: (entries?: TimelineEntry[]) => void;
  reject: (error: Error) => void;
}

let pending: Deferred[];

function entry(id: string): TimelineEntry {
  return { id, type: 'step', timestamp: '2026-11-25T12:00:00Z', content: `Step ${id}` };
}

async function settle() {
  // Lets the resolved fetch's then, catch and finally handlers all run.
  await new Promise(resolve => setTimeout(resolve, 0));
}

beforeEach(() => {
  resetTurnTimelinesForTests();
  pending = [];
  getAgentTaskExecutionTimeline.mockReset().mockImplementation((turnId: string) => new Promise((resolve, reject) => {
    pending.push({
      turnId,
      resolve: (entries = [entry(turnId)]) => resolve({ agent_task_id: turnId, execution_timeline: entries }),
      reject,
    });
  }));
});

describe('turnTimelineStore', () => {
  it('loads a turn once and then serves it from memory', async () => {
    requestTurnTimeline('t1');
    expect(getTurnTimelineStatus('t1')).toBe('loading');
    pending[0].resolve();
    await settle();

    expect(getTurnTimelineStatus('t1')).toBe('loaded');
    expect(getTurnTimeline('t1')?.[0].id).toBe('t1');
    requestTurnTimeline('t1');
    expect(getAgentTaskExecutionTimeline).toHaveBeenCalledTimes(1);
  });

  it('does not fetch a turn twice while it is loading or waiting', () => {
    requestTurnTimeline('t1');
    requestTurnTimeline('t1');
    requestTurnTimeline('t1', { priority: true });
    expect(getAgentTaskExecutionTimeline).toHaveBeenCalledTimes(1);
  });

  it('never has more fetches in flight than the limit, and starts a waiting turn as a slot frees', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    ids.forEach(id => requestTurnTimeline(id));
    expect(getAgentTaskExecutionTimeline).toHaveBeenCalledTimes(MAX_CONCURRENT_TIMELINE_FETCHES);
    expect(getTurnTimelineStatus('d')).toBe('loading');

    pending[0].resolve();
    await settle();
    expect(getAgentTaskExecutionTimeline).toHaveBeenCalledTimes(MAX_CONCURRENT_TIMELINE_FETCHES + 1);
    expect(getAgentTaskExecutionTimeline).toHaveBeenLastCalledWith('d');
  });

  it('starts a priority turn ahead of turns already waiting', async () => {
    ['a', 'b', 'c', 'd', 'e'].forEach(id => requestTurnTimeline(id));
    requestTurnTimeline('urgent', { priority: true });
    pending[0].resolve();
    await settle();
    expect(getAgentTaskExecutionTimeline).toHaveBeenLastCalledWith('urgent');
  });

  it('moves a turn that is already waiting to the front when it becomes urgent', async () => {
    ['a', 'b', 'c', 'd', 'e'].forEach(id => requestTurnTimeline(id));
    requestTurnTimeline('e', { priority: true });
    pending[0].resolve();
    await settle();
    expect(getAgentTaskExecutionTimeline).toHaveBeenLastCalledWith('e');
  });

  it('reports a failure, keeps going, and tries the turn again when asked', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    requestTurnTimeline('t1');
    pending[0].reject(new Error('503'));
    await settle();
    expect(getTurnTimelineStatus('t1')).toBe('error');
    expect(getTurnTimelineSnapshot().failed.has('t1')).toBe(true);

    requestTurnTimeline('t1');
    expect(getTurnTimelineStatus('t1')).toBe('loading');
    pending[1].resolve();
    await settle();
    expect(getTurnTimelineStatus('t1')).toBe('loaded');
    expect(getTurnTimelineSnapshot().failed.has('t1')).toBe(false);
    debug.mockRestore();
  });

  it('keeps an empty timeline as loaded rather than asking again', async () => {
    requestTurnTimeline('t1');
    pending[0].resolve([]);
    await settle();
    expect(getTurnTimelineStatus('t1')).toBe('loaded');
    expect(getTurnTimeline('t1')).toEqual([]);
  });

  it('drops the least recently requested timeline past the limit, and a request keeps one safe', async () => {
    for (let index = 0; index < MAX_LOADED_TURN_TIMELINES; index += 1) {
      requestTurnTimeline(`turn-${index}`);
      pending[pending.length - 1].resolve();
      await settle();
    }
    expect(getTurnTimelineStatus('turn-0')).toBe('loaded');

    // Touching the oldest turn makes the next one the least recently used.
    requestTurnTimeline('turn-0');
    requestTurnTimeline('newest');
    pending[pending.length - 1].resolve();
    await settle();

    expect(getTurnTimelineStatus('turn-0')).toBe('loaded');
    expect(getTurnTimelineStatus('turn-1')).toBe('idle');
    expect(getTurnTimelineSnapshot().loaded.size).toBe(MAX_LOADED_TURN_TIMELINES);
  });

  it('forgets the timelines of a changed chain', async () => {
    requestTurnTimeline('t1');
    pending[0].resolve();
    await settle();
    forgetTurnTimelines(['t1', 'never-loaded']);
    expect(getTurnTimelineStatus('t1')).toBe('idle');
    expect(getTurnTimelineSnapshot().loaded.has('t1')).toBe(false);
  });

  it('tells subscribers when a load starts and when it ends, with a new snapshot each time', async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToTurnTimelines(listener);
    const before = getTurnTimelineSnapshot();
    requestTurnTimeline('t1');
    const during = getTurnTimelineSnapshot();
    pending[0].resolve();
    await settle();
    const after = getTurnTimelineSnapshot();

    expect(listener.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(new Set([before, during, after]).size).toBe(3);
    expect(during.loading.has('t1')).toBe(true);
    expect(after.loaded.has('t1')).toBe(true);

    unsubscribe();
    listener.mockClear();
    requestTurnTimeline('t2');
    expect(listener).not.toHaveBeenCalled();
  });

  it('ignores a fetch that finishes after a reset', async () => {
    requestTurnTimeline('t1');
    resetTurnTimelinesForTests();
    pending[0].resolve();
    await settle();
    expect(getTurnTimelineStatus('t1')).toBe('idle');

    requestTurnTimeline('t2');
    expect(getAgentTaskExecutionTimeline).toHaveBeenCalledTimes(2);
  });

  it('works out step details once for a loaded timeline', () => {
    const timeline = [entry('x')];
    expect(stepDetailsForLoadedTimeline(timeline)).toBe(stepDetailsForLoadedTimeline(timeline));
  });
});
