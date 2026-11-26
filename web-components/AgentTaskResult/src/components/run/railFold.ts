import type { AgentRunOverviewPresentation } from './agentRunPresentation';
import { runControlTone, type UserInteractionStatus } from '../interaction/userInteractions';

export type RailStage = AgentRunOverviewPresentation['stages'][number];

/** One chip standing in for a stretch of uneventful steps. Its id comes from the first step it covers, so the chip keeps its identity as later steps join it and only its count changes. */
export interface RailFold {
  kind: 'fold';
  id: string;
  /** How many steps the chip covers. */
  count: number;
  /** How many of those steps were an exchange with the reader, such as an approval or a question. A command approved by a setting is a processing step, not an exchange. */
  exchangeCount: number;
  /** How many documents the covered steps produced. Only set when a chip was folded by the cap, because a step that carries a document is never part of a quiet stretch. */
  documentCount?: number;
}

export type RailChip = RailStage | RailFold;

/** A stretch shorter than this stays as separate chips, because a chip that covers two steps saves nothing. */
export const MIN_RAIL_FOLD = 3;

/** A run shows at most this many chips, apart from the steps a reader scans for. A longer run folds its oldest finished steps into a count, so the rail keeps showing where the run is now. */
export const MAX_RAIL_CHIPS = 12;

/** An exchange that ended the ordinary way. Denied, timed out, and canceled exchanges are what a reader scans for, so they never fold. */
const QUIET_EXCHANGE_STATUSES: ReadonlySet<UserInteractionStatus> = new Set(['approved', 'answered', 'resolved', 'dismissed']);

export function isRailFold(chip: RailChip): chip is RailFold {
  return chip.kind === 'fold';
}

/** A step that finished without anything for the reader to notice. Anything failed, waiting, in progress, carrying a document, ending the run, or running as a pause or note is never quiet. */
export function isQuietRailStage(stage: RailStage): boolean {
  if (stage.artifactCount > 0) return false;
  if (stage.kind === 'phase') return stage.state === 'completed' || stage.state === 'recorded';
  if (stage.kind === 'interaction') {
    const interaction = stage.interaction;
    return stage.state === 'completed'
      && interaction !== undefined
      && runControlTone(interaction) === null
      && QUIET_EXCHANGE_STATUSES.has(interaction.status);
  }
  return false;
}

/**
 * Folds each stretch of quiet steps into one chip. A quiet step joins a stretch only once its id is in `settledIds`: a step that has just arrived stays a chip of its own until the caller settles it, which is what lets the reader see each new step land before the count above it grows.
 */
export function foldRailStages(stages: readonly RailStage[], settledIds: ReadonlySet<string>): RailChip[] {
  const chips: RailChip[] = [];
  let stretch: RailStage[] = [];
  const closeStretch = () => {
    if (stretch.length >= MIN_RAIL_FOLD) {
      chips.push({
        kind: 'fold',
        id: `fold:${stretch[0].id}`,
        count: stretch.length,
        exchangeCount: stretch.filter(stage => stage.kind === 'interaction' && !stage.interaction?.automatic).length,
      });
    } else {
      chips.push(...stretch);
    }
    stretch = [];
  };
  for (const stage of stages) {
    if (isQuietRailStage(stage) && settledIds.has(stage.id)) {
      stretch.push(stage);
    } else {
      closeStretch();
      chips.push(stage);
    }
  }
  closeStretch();
  return chips;
}

/** A finished step that may be folded away to keep a long run short. Unlike a quiet step it may carry documents, which the fold then counts. The steps a reader scans for stay: anything failed, waiting or active, a denied, timed out or canceled exchange, a pause or note, and the outcome. */
function isFoldableForCap(chip: RailChip): boolean {
  if (isRailFold(chip)) return true;
  if (chip.kind === 'outcome') return false;
  if (chip.kind === 'phase') return chip.state === 'completed' || chip.state === 'recorded';
  if (chip.kind === 'interaction') {
    const interaction = chip.interaction;
    return chip.state === 'completed'
      && interaction !== undefined
      && runControlTone(interaction) === null
      && QUIET_EXCHANGE_STATUSES.has(interaction.status);
  }
  return false;
}

/** Merges one stretch of foldable chips into a single fold, or leaves a lone chip as it is. A fold that starts the stretch keeps its id, so the chip keeps its identity as more steps join it. */
function mergeStretch(stretch: readonly RailChip[]): RailChip[] {
  if (stretch.length === 1) return [...stretch];
  let count = 0;
  let exchangeCount = 0;
  let documentCount = 0;
  for (const chip of stretch) {
    if (isRailFold(chip)) {
      count += chip.count;
      exchangeCount += chip.exchangeCount;
      documentCount += chip.documentCount ?? 0;
    } else {
      count += 1;
      if (chip.kind === 'interaction' && !chip.interaction?.automatic) exchangeCount += 1;
      documentCount += chip.artifactCount;
    }
  }
  const first = stretch[0];
  return [{
    kind: 'fold',
    id: isRailFold(first) ? first.id : `fold:${first.id}`,
    count,
    exchangeCount,
    ...(documentCount > 0 ? { documentCount } : {}),
  }];
}

/** Folds the first `cut` chips: each stretch of foldable chips becomes one fold, and a chip a reader scans for stays where it is. */
function foldOldest(chips: readonly RailChip[], cut: number): RailChip[] {
  const result: RailChip[] = [];
  let stretch: RailChip[] = [];
  const closeStretch = () => {
    if (stretch.length > 0) result.push(...mergeStretch(stretch));
    stretch = [];
  };
  chips.slice(0, cut).forEach(chip => {
    if (isFoldableForCap(chip)) {
      stretch.push(chip);
    } else {
      closeStretch();
      result.push(chip);
    }
  });
  closeStretch();
  result.push(...chips.slice(cut));
  return result;
}

/**
 * Keeps a long run's rail short. Quiet stretches fold on their own, but a run that keeps producing documents has few of them, so past `max` chips the oldest finished steps, documents included, fold into a count. The cut moves one chip at a time as steps arrive, so the count of the leading fold ticks up as the run advances, and the newest chips are never folded.
 */
export function capRailChips(chips: readonly RailChip[], max: number = MAX_RAIL_CHIPS): RailChip[] {
  if (chips.length <= max) return [...chips];
  let best: RailChip[] = [...chips];
  // Folding `cut` chips can shorten the list by at most `cut - 1`, so no smaller cut can reach the limit.
  for (let cut = chips.length - max + 1; cut < chips.length; cut += 1) {
    best = foldOldest(chips, cut);
    if (best.length <= max) return best;
  }
  return best;
}

/** The tooltip for a fold chip, which says what the number counts and how it splits. */
export function railFoldTitle(fold: RailFold): string {
  const exchanges = fold.exchangeCount === 1 ? '1 exchange' : `${fold.exchangeCount} exchanges`;
  const processing = fold.count - fold.exchangeCount;
  const steps = processing === 1 ? '1 processing step' : `${processing} processing steps`;
  const documents = fold.documentCount ? ` with ${fold.documentCount === 1 ? '1 document' : `${fold.documentCount} documents`}` : '';
  return `${fold.count} steps${documents}, all completed: ${steps} and ${exchanges} with you. Select the rail to see every step.`;
}
