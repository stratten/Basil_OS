import { useEffect, useRef, useState } from 'react';
import type { DisplayableAgentTask, TimelineEntry } from '../../types';
import { timelineEntryTime } from './timelineEntryTime';
import { formatTimeOfDayForDisplay } from '@shared/format/timestampDisplay';
import { getDateDisplayPreferences } from '@shared/format/dateDisplayStore';

/** Silence shorter than this is normal model latency and is not worth calling out. */
export const QUIET_NOTICE_AFTER_SECONDS = 30;

/** Changes whenever anything a person could watch changes: a new step, more result text, more reasoning. */
export function activitySignature(agentTask: DisplayableAgentTask): string {
  const timeline = agentTask.executionTimeline ?? [];
  const lastEntry = timeline[timeline.length - 1];
  const reasoningLength = (agentTask.thinkingSegments ?? []).reduce((total, segment) => total + (segment.text?.length ?? 0), 0)
    + (agentTask.thinking?.length ?? 0);
  return [
    timeline.length,
    lastEntry?.id ?? '',
    agentTask.progressSteps?.length ?? 0,
    agentTask.currentStep ?? '',
    agentTask.result?.length ?? 0,
    reasoningLength,
  ].join('|');
}

/** "No new activity for 45s" or "No new activity for 2m 05s". */
export function formatQuietNotice(quietSeconds: number): string {
  const whole = Math.max(0, Math.floor(quietSeconds));
  if (whole < 60) return `No new activity for ${whole}s`;
  const minutes = Math.floor(whole / 60);
  const seconds = String(whole % 60).padStart(2, '0');
  return `No new activity for ${minutes}m ${seconds}s`;
}

/**
 * Whole seconds since the signature last changed while `active`, or 0 until the silence is long enough to mention.
 * State only changes once the threshold is crossed, so a healthy run does not re-render every second.
 */
export function useQuietSeconds(active: boolean, signature: string): number {
  const [quietSeconds, setQuietSeconds] = useState(0);
  const lastChangeAtMs = useRef(Date.now());

  useEffect(() => {
    lastChangeAtMs.current = Date.now();
    setQuietSeconds(0);
  }, [signature, active]);

  useEffect(() => {
    if (!active) return undefined;
    const interval = setInterval(() => {
      const quiet = Math.floor((Date.now() - lastChangeAtMs.current) / 1000);
      setQuietSeconds(quiet >= QUIET_NOTICE_AFTER_SECONDS ? quiet : 0);
    }, 1000);
    return () => clearInterval(interval);
  }, [active]);

  return active ? quietSeconds : 0;
}

/** A run that has delivered no tool result for this long is worth saying so, because the person cannot otherwise tell a patient run from a stuck one. */
export const LAST_RESULT_NOTICE_AFTER_SECONDS = 120;

/** Epoch milliseconds of the newest tool result in the timeline, or null when no tool has returned yet. Heartbeats and status repeats are not results, so they never move this. */
export function lastToolResultAtMs(timeline: TimelineEntry[] | undefined): number | null {
  let latest: number | null = null;
  for (const entry of timeline ?? []) {
    if (entry.type !== 'tool_complete' && entry.detail_kind !== 'tool_result') continue;
    const at = timelineEntryTime(entry.timestamp);
    if (Number.isFinite(at) && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

/** "4m", "1h 05m", or "45s" for the age of the last result. */
export function formatAge(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}

/** "Last result 4m ago", or undefined while the last result is recent enough to need no mention. */
export function formatLastResultNotice(ageSeconds: number | null): string | undefined {
  if (ageSeconds === null || ageSeconds < LAST_RESULT_NOTICE_AFTER_SECONDS) return undefined;
  return `Last result ${formatAge(ageSeconds)} ago`;
}

/** The clock time of an instant in the user's chosen time format, such as "12:49 PM". */
export function formatClockTime(epochMs: number): string {
  return formatTimeOfDayForDisplay(epochMs, getDateDisplayPreferences());
}

/**
 * Whole seconds since the newest tool result while `active`, or null when none has returned. It follows the result's own timestamp rather than the activity signature, so heartbeat repeats of an unchanged status cannot make a silent run look fresh.
 * The clock ticks every 15 seconds, which keeps minutes accurate without re-rendering the card every second.
 */
export function useLastResultAgeSeconds(active: boolean, timeline: TimelineEntry[] | undefined): number | null {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const lastAt = lastToolResultAtMs(timeline);

  useEffect(() => {
    setNowMs(Date.now());
    if (!active) return undefined;
    const interval = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(interval);
  }, [active, lastAt]);

  return active && lastAt !== null ? Math.max(0, Math.floor((nowMs - lastAt) / 1000)) : null;
}
