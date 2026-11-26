import { describe, expect, it } from 'vitest';
import type { UserInteraction, UserInteractionStatus } from '../interaction/userInteractions';
import { capRailChips, foldRailStages, isQuietRailStage, isRailFold, MAX_RAIL_CHIPS, MIN_RAIL_FOLD, railFoldTitle, type RailStage } from './railFold';

function phase(id: string, overrides: Partial<RailStage> = {}): RailStage {
  return { id, kind: 'phase', label: id, state: 'completed', startedAt: '2026-08-10T12:00:00Z', artifactCount: 0, ...overrides };
}

function exchange(id: string, status: UserInteractionStatus, kind: UserInteraction['kind'] = 'approval'): RailStage {
  const interaction = {
    id, entryId: id, kind, status, prompt: id, askedAt: '2026-08-10T12:00:00Z', responseHidden: false, options: [],
  } as UserInteraction;
  return { id, kind: 'interaction', label: 'Exchange', state: status === 'waiting' ? 'waiting' : 'completed', startedAt: '2026-08-10T12:00:00Z', artifactCount: 0, interaction };
}

const allSettled = (stages: RailStage[]) => new Set(stages.map(stage => stage.id));

describe('isQuietRailStage', () => {
  it('treats finished phases and ordinary finished exchanges as quiet', () => {
    expect(isQuietRailStage(phase('a'))).toBe(true);
    expect(isQuietRailStage(phase('a', { state: 'recorded' }))).toBe(true);
    for (const status of ['approved', 'answered', 'resolved', 'dismissed'] as const) {
      expect(isQuietRailStage(exchange('x', status))).toBe(true);
    }
  });

  it('never treats a failed, active, waiting, or document-carrying step as quiet', () => {
    expect(isQuietRailStage(phase('a', { state: 'failed' }))).toBe(false);
    expect(isQuietRailStage(phase('a', { state: 'active' }))).toBe(false);
    expect(isQuietRailStage(phase('a', { state: 'waiting' }))).toBe(false);
    expect(isQuietRailStage(phase('a', { artifactCount: 1 }))).toBe(false);
    expect(isQuietRailStage({ ...phase('o'), kind: 'outcome' })).toBe(false);
  });

  it('never treats a denied, timed out, canceled, waiting, or unrecorded exchange as quiet', () => {
    for (const status of ['denied', 'timed_out', 'canceled', 'waiting', 'unrecorded'] as const) {
      expect(isQuietRailStage(exchange('x', status))).toBe(false);
    }
  });

  it('never treats a pause, note, or lost connection as quiet, even once finished', () => {
    for (const kind of ['pause', 'guidance', 'connection_lost'] as const) {
      expect(isQuietRailStage(exchange('x', 'resolved', kind))).toBe(false);
    }
  });
});

describe('foldRailStages', () => {
  it('leaves a short stretch as separate chips', () => {
    const stages = [phase('a'), phase('b')];
    expect(stages.length).toBeLessThan(MIN_RAIL_FOLD);
    expect(foldRailStages(stages, allSettled(stages))).toEqual(stages);
  });

  it('folds a stretch of quiet steps into one chip with the step and exchange counts', () => {
    const stages = [phase('a'), exchange('b', 'approved'), phase('c'), exchange('d', 'answered'), phase('e')];
    const chips = foldRailStages(stages, allSettled(stages));
    expect(chips).toEqual([{ kind: 'fold', id: 'fold:a', count: 5, exchangeCount: 2 }]);
  });

  it('keeps the steps a reader scans for and folds the stretches between them', () => {
    const stages = [
      phase('a'), phase('b'), phase('c'),
      exchange('denied', 'denied'),
      phase('d'), phase('e'), phase('f'), phase('g'),
      phase('doc', { artifactCount: 1 }),
      phase('h'), phase('i'), phase('j'),
      { ...phase('outcome'), kind: 'outcome' as const },
    ];
    const chips = foldRailStages(stages, allSettled(stages));
    expect(chips.map(chip => (isRailFold(chip) ? `fold:${chip.count}` : chip.id))).toEqual(['fold:3', 'denied', 'fold:4', 'doc', 'fold:3', 'outcome']);
  });

  it('shows a step that has not settled as its own chip and folds it in once it settles', () => {
    const stages = [phase('a'), phase('b'), phase('c'), phase('d')];
    const beforeSettling = foldRailStages(stages, new Set(['a', 'b', 'c']));
    expect(beforeSettling.map(chip => chip.id)).toEqual(['fold:a', 'd']);
    expect(isRailFold(beforeSettling[0]) && beforeSettling[0].count).toBe(3);

    const afterSettling = foldRailStages(stages, allSettled(stages));
    expect(afterSettling).toEqual([{ kind: 'fold', id: 'fold:a', count: 4, exchangeCount: 0 }]);
  });

  it('keeps the same chip id as the stretch grows, so the chip is updated and not replaced', () => {
    const stages = [phase('a'), phase('b'), phase('c')];
    const first = foldRailStages(stages, allSettled(stages))[0];
    const grown = [...stages, phase('d'), phase('e')];
    const second = foldRailStages(grown, allSettled(grown))[0];
    expect(second.id).toBe(first.id);
  });

  it('does not fold a step until it is settled, so nothing folds on its own at arrival', () => {
    const stages = [phase('a'), phase('b'), phase('c')];
    expect(foldRailStages(stages, new Set())).toEqual(stages);
  });
});

describe('automatically approved commands in the rail', () => {
  function automatic(id: string): RailStage {
    const stage = exchange(id, 'approved');
    return { ...stage, interaction: { ...(stage.interaction as UserInteraction), automatic: true } };
  }

  it('folds quietly with the other finished steps and counts as a processing step, not an exchange with the reader', () => {
    const stages = [phase('a'), automatic('b'), automatic('c'), exchange('d', 'approved')];
    const chips = foldRailStages(stages, allSettled(stages));

    expect(isQuietRailStage(automatic('x'))).toBe(true);
    expect(chips).toEqual([{ kind: 'fold', id: 'fold:a', count: 4, exchangeCount: 1 }]);
  });
});

describe('railFoldTitle', () => {
  it('says what the number counts and how it splits', () => {
    expect(railFoldTitle({ kind: 'fold', id: 'fold:a', count: 12, exchangeCount: 5 })).toBe('12 steps, all completed: 7 processing steps and 5 exchanges with you. Select the rail to see every step.');
  });

  it('uses the singular for one of either', () => {
    expect(railFoldTitle({ kind: 'fold', id: 'fold:a', count: 2, exchangeCount: 1 })).toBe('2 steps, all completed: 1 processing step and 1 exchange with you. Select the rail to see every step.');
  });
});

describe('capRailChips', () => {
  const withDocument = (id: string) => phase(id, { artifactCount: 1 });
  const label = (chip: ReturnType<typeof capRailChips>[number]) => (isRailFold(chip) ? `fold:${chip.count}` : chip.id);

  it('leaves a run alone while it fits', () => {
    const stages = Array.from({ length: MAX_RAIL_CHIPS }, (_, index) => withDocument(`d${index}`));
    expect(capRailChips(stages)).toEqual(stages);
  });

  it('folds the oldest steps of a run that keeps producing documents, counting the documents and keeping the newest chips', () => {
    const stages = Array.from({ length: 40 }, (_, index) => withDocument(`d${index}`));
    const chips = capRailChips(foldRailStages(stages, allSettled(stages)));

    expect(chips.length).toBeLessThanOrEqual(MAX_RAIL_CHIPS);
    expect(chips.slice(1).map(label)).toEqual(stages.slice(stages.length - (chips.length - 1)).map(stage => stage.id));
    const [leading] = chips;
    expect(isRailFold(leading) && leading.count).toBe(stages.length - (chips.length - 1));
    expect(isRailFold(leading) && leading.documentCount).toBe(stages.length - (chips.length - 1));
    expect(isRailFold(leading) && leading.id).toBe('fold:d0');
  });

  it('keeps the chip id as the run grows, so the count ticks and the chip is not replaced', () => {
    const stages = Array.from({ length: 20 }, (_, index) => withDocument(`d${index}`));
    const first = capRailChips(stages)[0];
    const second = capRailChips([...stages, withDocument('d20'), withDocument('d21')])[0];
    expect(second.id).toBe(first.id);
    expect(isRailFold(first) && isRailFold(second) && second.count - first.count).toBe(2);
  });

  it('never folds a step a reader scans for, and folds the finished stretches around it', () => {
    const stages = [
      ...Array.from({ length: 8 }, (_, index) => withDocument(`a${index}`)),
      exchange('denied', 'denied'),
      phase('failed', { state: 'failed' }),
      ...Array.from({ length: 8 }, (_, index) => withDocument(`b${index}`)),
      phase('now', { state: 'active' }),
    ];
    const chips = capRailChips(stages);

    expect(chips.map(label)).toContain('denied');
    expect(chips.map(label)).toContain('failed');
    expect(chips.map(label)).toContain('now');
    expect(chips.length).toBeLessThanOrEqual(MAX_RAIL_CHIPS);
    expect(isRailFold(chips[0])).toBe(true);
  });

  it('merges an existing quiet fold into the capped fold, adding its steps', () => {
    const quiet = foldRailStages([phase('q1'), phase('q2'), phase('q3'), phase('q4')], new Set(['q1', 'q2', 'q3', 'q4']));
    const documents = Array.from({ length: 14 }, (_, index) => withDocument(`d${index}`));
    const chips = capRailChips([...quiet, ...documents]);
    const [leading] = chips;

    expect(isRailFold(leading) && leading.id).toBe('fold:q1');
    expect(isRailFold(leading) && leading.count).toBe(4 + (documents.length - (chips.length - 1)));
    expect(chips.length).toBeLessThanOrEqual(MAX_RAIL_CHIPS);
  });

  it('does what it can when too many steps need attention, and never drops one', () => {
    const stages = Array.from({ length: 20 }, (_, index) => phase(`f${index}`, { state: 'failed' }));
    expect(capRailChips(stages)).toEqual(stages);
  });
});

describe('railFoldTitle with documents', () => {
  it('names the documents a capped fold covers', () => {
    expect(railFoldTitle({ kind: 'fold', id: 'fold:a', count: 30, exchangeCount: 2, documentCount: 9 })).toBe('30 steps with 9 documents, all completed: 28 processing steps and 2 exchanges with you. Select the rail to see every step.');
    expect(railFoldTitle({ kind: 'fold', id: 'fold:a', count: 4, exchangeCount: 0, documentCount: 1 })).toBe('4 steps with 1 document, all completed: 4 processing steps and 0 exchanges with you. Select the rail to see every step.');
  });
});
