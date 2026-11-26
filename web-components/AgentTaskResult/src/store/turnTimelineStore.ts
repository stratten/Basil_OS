import { useSyncExternalStore } from 'react';
import * as api from '../services/api';
import type { StepDetailEntry, TimelineEntry } from '../types';
import { detailsFromTimeline } from './agentStore';

// A long task chain loads without the step-by-step activity of its older turns. This store fetches one turn's whole timeline when something on screen needs it: the reader opens that run's activity, the rail shows that run's overview, or the run map lists it.

/** The most timelines kept at once. The least recently requested one is dropped past this, and is fetched again if it is needed again. */
export const MAX_LOADED_TURN_TIMELINES = 200;
/** How many timelines are fetched at the same time, so unfolding a long stretch of turns cannot flood the backend. */
export const MAX_CONCURRENT_TIMELINE_FETCHES = 3;

export type TurnTimelineStatus = 'idle' | 'loading' | 'loaded' | 'error';

export interface TurnTimelineSnapshot {
  /** Every timeline held right now, by turn id. A new object replaces this on every change, so it works as a dependency. */
  readonly loaded: ReadonlyMap<string, TimelineEntry[]>;
  readonly loading: ReadonlySet<string>;
  readonly failed: ReadonlySet<string>;
}

const EMPTY_SNAPSHOT: TurnTimelineSnapshot = { loaded: new Map(), loading: new Set(), failed: new Set() };

let loaded = new Map<string, TimelineEntry[]>();
const loading = new Set<string>();
const failed = new Set<string>();
// Turn ids waiting for a free fetch slot, next to go first.
let queue: string[] = [];
let activeFetches = 0;
let snapshot: TurnTimelineSnapshot = EMPTY_SNAPSHOT;
// Bumped by a reset, so a fetch that was already in flight from before the reset does not put its result back or disturb the counters.
let generation = 0;
const listeners = new Set<() => void>();

function publish(): void {
  snapshot = { loaded: new Map(loaded), loading: new Set(loading), failed: new Set(failed) };
  listeners.forEach(listener => listener());
}

function remember(turnId: string, entries: TimelineEntry[]): void {
  // Deleting first moves the turn to the end, which is what makes the first key the least recently used.
  loaded.delete(turnId);
  loaded.set(turnId, entries);
  while (loaded.size > MAX_LOADED_TURN_TIMELINES) {
    const oldest = loaded.keys().next().value;
    if (oldest === undefined) break;
    loaded.delete(oldest);
  }
}

function pump(): void {
  while (activeFetches < MAX_CONCURRENT_TIMELINE_FETCHES && queue.length > 0) {
    const turnId = queue.shift() as string;
    activeFetches += 1;
    const startedInGeneration = generation;
    api.getAgentTaskExecutionTimeline(turnId)
      .then(response => {
        if (startedInGeneration !== generation) return;
        remember(turnId, response.execution_timeline ?? []);
        failed.delete(turnId);
      })
      .catch(error => {
        if (startedInGeneration !== generation) return;
        console.debug('[AgentTaskResult] Failed to load a turn timeline', { turnId, error });
        failed.add(turnId);
      })
      .finally(() => {
        // After a reset the counters belong to a new generation, so an old fetch must not touch them.
        if (startedInGeneration !== generation) return;
        activeFetches -= 1;
        loading.delete(turnId);
        publish();
        pump();
      });
  }
}

/**
 * Starts loading one turn's complete timeline unless it is already held, loading, or waiting. A turn whose last attempt failed is tried again.
 * `priority` puts the turn at the front of the line, for something the reader is looking at right now.
 */
export function requestTurnTimeline(turnId: string, options: { priority?: boolean } = {}): void {
  if (loaded.has(turnId)) {
    // Touching it keeps what is on screen from being the first thing dropped.
    remember(turnId, loaded.get(turnId) as TimelineEntry[]);
    return;
  }
  if (loading.has(turnId)) {
    if (options.priority) {
      const waiting = queue.indexOf(turnId);
      if (waiting > 0) {
        queue.splice(waiting, 1);
        queue.unshift(turnId);
      }
    }
    return;
  }
  failed.delete(turnId);
  loading.add(turnId);
  if (options.priority) queue.unshift(turnId);
  else queue.push(turnId);
  publish();
  pump();
}

const stepDetailsByTimeline = new WeakMap<TimelineEntry[], StepDetailEntry[]>();

/** The step details of a loaded timeline, worked out once per timeline however many places ask. */
export function stepDetailsForLoadedTimeline(entries: TimelineEntry[]): StepDetailEntry[] {
  let details = stepDetailsByTimeline.get(entries);
  if (!details) {
    details = detailsFromTimeline(entries);
    stepDetailsByTimeline.set(entries, details);
  }
  return details;
}

export function getTurnTimeline(turnId: string): TimelineEntry[] | undefined {
  return loaded.get(turnId);
}

export function getTurnTimelineStatus(turnId: string): TurnTimelineStatus {
  if (loaded.has(turnId)) return 'loaded';
  if (loading.has(turnId)) return 'loading';
  if (failed.has(turnId)) return 'error';
  return 'idle';
}

/** Drops the held timelines of these turns, for when the chain they belong to is known to have changed. */
export function forgetTurnTimelines(turnIds: Iterable<string>): void {
  let changed = false;
  for (const turnId of turnIds) {
    changed = loaded.delete(turnId) || changed;
  }
  if (changed) publish();
}

export function subscribeToTurnTimelines(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getTurnTimelineSnapshot(): TurnTimelineSnapshot {
  return snapshot;
}

/** Re-renders the caller whenever a turn timeline finishes loading, starts loading, or fails. */
export function useTurnTimelines(): TurnTimelineSnapshot {
  return useSyncExternalStore(subscribeToTurnTimelines, getTurnTimelineSnapshot, getTurnTimelineSnapshot);
}

/** The complete timeline of one turn once it has loaded. Only the component for that turn re-renders when it arrives, so a long chain of cards does not all redraw for each timeline. */
export function useTurnTimelineEntries(turnId: string): TimelineEntry[] | undefined {
  return useSyncExternalStore(
    subscribeToTurnTimelines,
    () => loaded.get(turnId),
    () => undefined,
  );
}

/** Where one turn's complete timeline stands, re-rendering only when that turn's status changes. */
export function useTurnTimelineStatus(turnId: string): TurnTimelineStatus {
  return useSyncExternalStore(
    subscribeToTurnTimelines,
    () => getTurnTimelineStatus(turnId),
    () => 'idle',
  );
}

/** Clears everything, including requests waiting for a slot. A fetch already on the wire finishes into nothing. */
export function resetTurnTimelinesForTests(): void {
  generation += 1;
  loaded = new Map();
  loading.clear();
  failed.clear();
  queue = [];
  activeFetches = 0;
  snapshot = EMPTY_SNAPSHOT;
}
