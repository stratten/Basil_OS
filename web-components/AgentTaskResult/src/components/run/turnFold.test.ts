import { describe, expect, it } from 'vitest';
import type { AgentTaskRunFocusSummary } from './agentTaskRunFocus';
import { MIN_TURN_FOLD, RECENT_TURNS_SHOWN, foldEarlierTurns, type TurnEntry } from './turnFold';

function run(number: number, overrides: Partial<AgentTaskRunFocusSummary> = {}): AgentTaskRunFocusSummary {
  return {
    id: `run-${number}`,
    kind: 'follow_up',
    ordinal: number,
    displayNumber: String(number),
    label: `Follow-up ${number}`,
    requestText: '',
    resultText: '',
    timestamp: '2026-11-03T09:00:00Z',
    taskStatus: 'completed',
    isProcessing: false,
    documentCount: 0,
    structuredFiles: [],
    executionTimeline: [],
    ...overrides,
  };
}

const runs = (count: number, overrides: Record<number, Partial<AgentTaskRunFocusSummary>> = {}) =>
  Array.from({ length: count }, (_, index) => run(index + 1, overrides[index + 1]));
const shape = (entries: TurnEntry[]) => entries.map(entry => (entry.kind === 'fold' ? `fold(${entry.count})` : entry.run.displayNumber));
const none = new Set<string | undefined>();

describe('foldEarlierTurns', () => {
  it('keeps every turn when there are few', () => {
    expect(shape(foldEarlierTurns(runs(RECENT_TURNS_SHOWN + MIN_TURN_FOLD - 1), none, false))).toEqual(['1', '2', '3', '4', '5']);
  });

  it('folds everything but the latest three into one count', () => {
    const entries = foldEarlierTurns(runs(111), none, false);

    expect(shape(entries)).toEqual(['fold(108)', '109', '110', '111']);
    expect(entries[0]).toMatchObject({ kind: 'fold', open: false, tone: 'completed' });
  });

  it('keeps the fold id steady as the stretch grows, so only its count changes', () => {
    const before = foldEarlierTurns(runs(10), none, false)[0];
    const after = foldEarlierTurns(runs(11), none, false)[0];

    expect(before.kind === 'fold' && after.kind === 'fold' && before.id === after.id).toBe(true);
  });

  it('never folds away the turn the reader is on or has expanded', () => {
    const entries = foldEarlierTurns(runs(20), new Set(['run-8', 'run-3']), false);

    expect(shape(entries)).toEqual(['1', '2', '3', 'fold(4)', '8', 'fold(9)', '18', '19', '20']);
  });

  it('keeps a stretch shorter than the minimum as separate badges', () => {
    const entries = foldEarlierTurns(runs(12), new Set(['run-3']), false);

    expect(shape(entries)).toEqual(['1', '2', '3', 'fold(6)', '10', '11', '12']);
  });

  it('never folds a turn that is live, waiting for the reader, or paused', () => {
    const entries = foldEarlierTurns(runs(12, { 5: { taskStatus: 'awaitingInput' }, 7: { isProcessing: true }, 2: { taskStatus: 'paused' } }), none, false);

    expect(shape(entries)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12']);
  });

  it('shows the worst outcome inside a stretch as the chip color', () => {
    expect(foldEarlierTurns(runs(12, { 4: { taskStatus: 'failed' } }), none, false)[0]).toMatchObject({ kind: 'fold', tone: 'failed' });
    expect(foldEarlierTurns(runs(12, { 4: { taskStatus: 'canceled' } }), none, false)[0]).toMatchObject({ kind: 'fold', tone: 'failed' });
    expect(foldEarlierTurns(runs(12, { 4: { outcome: 'partial' } }), none, false)[0]).toMatchObject({ kind: 'fold', tone: 'partial' });
  });

  it('keeps the turns after the chip when open, and one chip to fold them again', () => {
    const entries = foldEarlierTurns(runs(9), none, true);

    expect(shape(entries)).toEqual(['fold(6)', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(entries[0]).toMatchObject({ kind: 'fold', open: true });
  });

  it('leaves each turn its position in the whole chain', () => {
    const entries = foldEarlierTurns(runs(9), none, false);

    expect(entries.filter(entry => entry.kind === 'turn').map(entry => entry.kind === 'turn' && entry.index)).toEqual([6, 7, 8]);
  });
});
