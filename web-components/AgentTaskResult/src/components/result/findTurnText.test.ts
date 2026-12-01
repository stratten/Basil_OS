import { describe, expect, it } from 'vitest';
import type { AgentTaskHistoryItem } from '../../types';
import { revealedTurnIdsForFind } from './findTurnText';

function turn(id: string, agentTaskText: string, result: string): AgentTaskHistoryItem {
  return {
    id,
    agentTaskText,
    result,
    status: 'completed',
    files: [],
    reference_paths: [],
    timestamp: '2026-09-24T12:00:00.000Z',
  } as unknown as AgentTaskHistoryItem;
}

const history = [
  turn('t1', 'Plan the Lisbon offsite', 'Here is a plan.'),
  turn('t2', 'Pick a projector', 'The EPSON model is best.'),
  turn('t3', 'Book hotels', 'Booked near LISBON harbor.'),
];

describe('revealedTurnIdsForFind', () => {
  it('returns the turns whose request or result contains the query, ignoring case', () => {
    expect(Array.from(revealedTurnIdsForFind(history, 'lisbon'))).toEqual(['t1', 't3']);
    expect(Array.from(revealedTurnIdsForFind(history, 'epson'))).toEqual(['t2']);
  });

  it('returns nothing for an empty, blank or unmatched query', () => {
    expect(revealedTurnIdsForFind(history, '').size).toBe(0);
    expect(revealedTurnIdsForFind(history, '   ').size).toBe(0);
    expect(revealedTurnIdsForFind(history, 'madrid').size).toBe(0);
  });

  it('treats regular-expression characters as plain text', () => {
    expect(revealedTurnIdsForFind([turn('t1', 'cost (est.) $5', 'ok')], '(est.)').size).toBe(1);
  });
});
