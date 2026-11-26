import { presentRunStatus, type RunStatusTone } from './agentRunMapPresentation';
import type { AgentTaskRunFocusSummary } from './agentTaskRunFocus';

/** How many of the latest turns always keep a badge of their own in the rail. */
export const RECENT_TURNS_SHOWN = 3;

/** A stretch of earlier turns shorter than this stays as separate badges, because a chip that stands for two turns saves nothing. */
export const MIN_TURN_FOLD = 3;

/** A turn that is live or waiting on the reader is never folded away, because it is what the reader came to the rail to find. A finished turn is history, even a failed one: the chip over a stretch takes the color of the worst outcome inside it, so a failure is still visible without a badge of its own. */
const PINNED_TONES: ReadonlySet<RunStatusTone> = new Set(['processing', 'waiting', 'paused']);

/** From least to most notable, so the chip over a stretch can show the one that matters most. */
const TONE_RANK: Record<RunStatusTone, number> = { completed: 0, note: 1, partial: 2, paused: 3, waiting: 4, processing: 5, failed: 6 };

export interface TurnBadge {
  kind: 'turn';
  run: AgentTaskRunFocusSummary;
  /** Where the turn is in the whole chain, which is what the rail's expanded turn and keys are matched against. */
  index: number;
}

/** One chip standing for a stretch of earlier turns. Its id comes from the first turn it covers, so it keeps its identity as the stretch grows and only its count changes. */
export interface TurnFold {
  kind: 'fold';
  id: string;
  count: number;
  tone: RunStatusTone;
  /** True when the stretch is open, so its turns follow the chip and pressing the chip folds them again. */
  open: boolean;
}

export type TurnEntry = TurnBadge | TurnFold;

function isFoldable(run: AgentTaskRunFocusSummary, index: number, firstRecent: number, pinnedIds: ReadonlySet<string | undefined>): boolean {
  return index < firstRecent && !pinnedIds.has(run.id) && !PINNED_TONES.has(presentRunStatus(run).tone);
}

function worstTone(runs: readonly AgentTaskRunFocusSummary[]): RunStatusTone {
  return runs.reduce<RunStatusTone>((worst, run) => {
    const tone = presentRunStatus(run).tone;
    return TONE_RANK[tone] > TONE_RANK[worst] ? tone : worst;
  }, 'completed');
}

/**
 * The rail's list of turns with the earlier ones folded away. The latest `RECENT_TURNS_SHOWN` turns, the turn the reader is on or has expanded (`pinnedIds`), and any turn that is live or waiting keep a badge. Every other stretch of `MIN_TURN_FOLD` or more turns becomes one chip with a count. When `open` is true the turns stay, and the first stretch keeps its chip ahead of them as the way to fold them again.
 */
export function foldEarlierTurns(
  runs: readonly AgentTaskRunFocusSummary[],
  pinnedIds: ReadonlySet<string | undefined>,
  open: boolean,
): TurnEntry[] {
  const firstRecent = Math.max(0, runs.length - RECENT_TURNS_SHOWN);
  const entries: TurnEntry[] = [];
  let stretch: TurnBadge[] = [];
  let chipShown = false;
  const closeStretch = () => {
    if (stretch.length >= MIN_TURN_FOLD) {
      if (!open || !chipShown) {
        entries.push({ kind: 'fold', id: `fold:${stretch[0].run.id}:${stretch[0].index}`, count: stretch.length, tone: worstTone(stretch.map(badge => badge.run)), open });
        chipShown = true;
      }
      if (open) entries.push(...stretch);
    } else {
      entries.push(...stretch);
    }
    stretch = [];
  };
  runs.forEach((run, index) => {
    const badge: TurnBadge = { kind: 'turn', run, index };
    if (isFoldable(run, index, firstRecent, pinnedIds)) {
      stretch.push(badge);
      return;
    }
    closeStretch();
    entries.push(badge);
  });
  closeStretch();
  return entries;
}
