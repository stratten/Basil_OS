import type { ChainExpansionMode } from '../../app/display/chainExpansionPreference';
import { RECENT_TURNS_SHOWN } from './turnFold';

/**
 * How many earlier turns start open, counted back from the newest. The current turn is always open, so together they are the rail's `RECENT_TURNS_SHOWN` latest turns, and everything older starts collapsed. The window trails the chain: when a follow-up or an automatic revision arrives, the turn that was current joins it and the oldest one in it collapses again.
 */
export const OPEN_EARLIER_TURNS = Math.max(0, RECENT_TURNS_SHOWN - 1);

/**
 * A reader's decision about one earlier turn, kept only where it differs from the trailing default: `open: true` for an older turn they opened, `open: false` for a recent turn they closed. Entries are in the order the decisions were made, so the last one is the most recent.
 */
export interface TurnOverride {
  id: string;
  open: boolean;
}

/** The earlier turns that start open: the newest `OPEN_EARLIER_TURNS` of the chain. */
export function recentEarlierTurnIds(priorRunIds: readonly string[]): string[] {
  return OPEN_EARLIER_TURNS === 0 ? [] : priorRunIds.slice(-OPEN_EARLIER_TURNS);
}

/** The earlier turns that are open, in chain order: each turn follows the reader's decision about it, and without one it follows the trailing default. */
export function resolveExpandedTurns(overrides: readonly TurnOverride[], priorRunIds: readonly string[]): string[] {
  const recent = new Set(recentEarlierTurnIds(priorRunIds));
  const decided = new Map(overrides.map(override => [override.id, override.open]));
  return priorRunIds.filter(id => decided.get(id) ?? recent.has(id));
}

/** Drops decisions about turns that are no longer earlier turns of the displayed task. */
export function pruneTurnOverrides(overrides: readonly TurnOverride[], priorRunIds: readonly string[]): TurnOverride[] {
  return overrides.filter(override => priorRunIds.includes(override.id));
}

function withoutDecision(overrides: readonly TurnOverride[], id: string): TurnOverride[] {
  return overrides.filter(override => override.id !== id);
}

/** Single mode lets the reader hold one older turn open at a time. The recent turns are not counted, because they start open. */
function keepOneOlderOpen(overrides: readonly TurnOverride[], priorRunIds: readonly string[], keepId: string | undefined): TurnOverride[] {
  const recent = new Set(recentEarlierTurnIds(priorRunIds));
  return overrides.filter(override => !override.open || recent.has(override.id) || override.id === keepId);
}

export function openEarlierTurn(
  overrides: readonly TurnOverride[],
  mode: ChainExpansionMode,
  priorRunIds: readonly string[],
  runId: string,
): TurnOverride[] {
  const decided = withoutDecision(overrides, runId);
  const isRecent = recentEarlierTurnIds(priorRunIds).includes(runId);
  const next = isRecent ? decided : [...decided, { id: runId, open: true }];
  return mode === 'multiple' ? next : keepOneOlderOpen(next, priorRunIds, runId);
}

export function closeEarlierTurn(overrides: readonly TurnOverride[], priorRunIds: readonly string[], runId: string): TurnOverride[] {
  const decided = withoutDecision(overrides, runId);
  return recentEarlierTurnIds(priorRunIds).includes(runId) ? [...decided, { id: runId, open: false }] : decided;
}

export function toggleEarlierTurn(
  overrides: readonly TurnOverride[],
  mode: ChainExpansionMode,
  priorRunIds: readonly string[],
  runId: string,
): TurnOverride[] {
  return resolveExpandedTurns(overrides, priorRunIds).includes(runId)
    ? closeEarlierTurn(overrides, priorRunIds, runId)
    : openEarlierTurn(overrides, mode, priorRunIds, runId);
}

/** Switching from multiple to single keeps only the older turn that was opened most recently. The recent turns are left as they are. */
export function trimTurnOverridesForMode(
  overrides: readonly TurnOverride[],
  mode: ChainExpansionMode,
  priorRunIds: readonly string[],
): TurnOverride[] {
  if (mode === 'multiple') return [...overrides];
  const recent = new Set(recentEarlierTurnIds(priorRunIds));
  const olderOpen = overrides.filter(override => override.open && !recent.has(override.id));
  if (olderOpen.length <= 1) return [...overrides];
  return keepOneOlderOpen(overrides, priorRunIds, olderOpen[olderOpen.length - 1].id);
}

/** Every earlier turn open. */
export function expandAllEarlierTurns(priorRunIds: readonly string[]): TurnOverride[] {
  const recent = new Set(recentEarlierTurnIds(priorRunIds));
  return priorRunIds.filter(id => !recent.has(id)).map(id => ({ id, open: true }));
}

/** Every earlier turn closed, including the recent ones that start open. */
export function collapseAllEarlierTurns(priorRunIds: readonly string[]): TurnOverride[] {
  return recentEarlierTurnIds(priorRunIds).map(id => ({ id, open: false }));
}

/** Whether the turn list already shows what a navigation to `runId` needs: the destination open if it is an earlier turn, and nothing at all if it is the current run. */
export function isRunRevealed(expandedIds: readonly string[], runId: string, isPriorRun: boolean): boolean {
  return !isPriorRun || expandedIds.includes(runId);
}

/** The decisions after revealing `runId`; the inverse check of `isRunRevealed`. Navigating to the current run changes nothing. */
export function revealEarlierTurn(
  overrides: readonly TurnOverride[],
  mode: ChainExpansionMode,
  priorRunIds: readonly string[],
  runId: string,
  isPriorRun: boolean,
): TurnOverride[] {
  if (!isPriorRun || resolveExpandedTurns(overrides, priorRunIds).includes(runId)) return [...overrides];
  return openEarlierTurn(overrides, mode, priorRunIds, runId);
}

/**
 * The decisions to use when the chain grows, so that nothing the reader can see closes under them. A new turn moves the trailing window forward and would close the oldest turn that was open by default. A turn that was open and would close is kept open when it is the first turn in the viewport or comes after it, because the reader is looking at it or at what sits below it. Turns above the viewport close as usual. `getFirstVisibleRunId` reads the page, so it is asked only when a turn would close, and null means the viewport is not over any earlier turn.
 */
export function keepVisibleTurnsOpen(
  overrides: readonly TurnOverride[],
  previousRunIds: readonly string[],
  nextRunIds: readonly string[],
  getFirstVisibleRunId: () => string | null,
): readonly TurnOverride[] {
  const wasOpen = resolveExpandedTurns(overrides, previousRunIds);
  const willBeOpen = new Set(resolveExpandedTurns(overrides, nextRunIds));
  const closing = wasOpen.filter(id => nextRunIds.includes(id) && !willBeOpen.has(id));
  if (closing.length === 0) return overrides;
  const firstVisibleId = getFirstVisibleRunId();
  const firstVisibleIndex = firstVisibleId === null ? -1 : nextRunIds.indexOf(firstVisibleId);
  if (firstVisibleIndex === -1) return overrides;
  const kept = closing.filter(id => nextRunIds.indexOf(id) >= firstVisibleIndex);
  if (kept.length === 0) return overrides;
  return [...overrides.filter(override => !kept.includes(override.id)), ...kept.map(id => ({ id, open: true }))];
}
