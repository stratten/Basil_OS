import { describe, expect, it } from 'vitest';
import type { ConstellationEdge, ConstellationNode } from '../constellation/constellationTypes';
import { evaluateRenderRules } from '../constellation/constellationRenderRules';
import { describeFieldFilter, fieldMatches, type FieldFilterSubject } from '../fieldFilterMatch';
import type { GraphViewFieldFilter } from '../pensieveApi';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const DAY = 86_400_000;

function subject(overrides: Partial<FieldFilterSubject> = {}): FieldFilterSubject {
  return {
    displayName: 'Quarterly Ledger',
    lastActivityMs: NOW - 70 * DAY,
    createdMs: NOW - 90 * DAY,
    priorityNum: 3,
    severityNum: null,
    effortNum: 5,
    dueAt: '2026-11-01T09:00:00Z',
    attributes: { region: 'EMEA', review_on: '2026-03-01', score: 7 },
    ...overrides,
  };
}

const matches = (filter: GraphViewFieldFilter, who: FieldFilterSubject = subject()) => fieldMatches(who, filter, NOW);

describe('fieldMatches', () => {
  it('keeps an item untouched for at least the given days and drops one touched since', () => {
    expect(matches({ field: 'activity', op: 'older_than_days', value: 60 })).toBe(true);
    expect(matches({ field: 'activity', op: 'older_than_days', value: 80 })).toBe(false);
    expect(matches({ field: 'activity', op: 'within_days', value: 80 })).toBe(true);
    expect(matches({ field: 'activity', op: 'within_days', value: 60 })).toBe(false);
  });

  it('compares dates by calendar day or by timestamp', () => {
    expect(matches({ field: 'due', op: 'lte', value: '2026-11-01' })).toBe(true);
    expect(matches({ field: 'due', op: 'lt', value: '2026-11-01' })).toBe(false);
    expect(matches({ field: 'due', op: 'gt', value: '2026-11-01T08:00:00Z' })).toBe(true);
    expect(matches({ field: 'created', op: 'gte', value: '2026-09-01' })).toBe(true);
    expect(matches({ field: 'attr:review_on', op: 'lt', value: '2026-06-01' })).toBe(true);
  });

  it('compares numbers and text', () => {
    expect(matches({ field: 'priority', op: 'gte', value: 3 })).toBe(true);
    expect(matches({ field: 'priority', op: 'gt', value: 3 })).toBe(false);
    expect(matches({ field: 'effort', op: 'in', value: [1, 5] })).toBe(true);
    expect(matches({ field: 'name', op: 'contains', value: 'LEDGER' })).toBe(true);
    expect(matches({ field: 'name', op: 'neq', value: 'quarterly ledger' })).toBe(false);
    expect(matches({ field: 'attr:region', op: 'eq', value: 'emea' })).toBe(true);
    expect(matches({ field: 'attr:score', op: 'gt', value: 5 })).toBe(true);
  });

  it('fails a missing value unless include_missing is set, and answers missing and exists directly', () => {
    expect(matches({ field: 'severity', op: 'gte', value: 1 })).toBe(false);
    expect(matches({ field: 'severity', op: 'gte', value: 1, include_missing: true })).toBe(true);
    expect(matches({ field: 'severity', op: 'missing' })).toBe(true);
    expect(matches({ field: 'severity', op: 'exists' })).toBe(false);
    expect(matches({ field: 'attr:nope', op: 'exists' })).toBe(false);
    expect(matches({ field: 'activity', op: 'older_than_days', value: 1 }, subject({ lastActivityMs: null }))).toBe(false);
  });

  it('describes each condition in plain words', () => {
    expect(describeFieldFilter({ field: 'activity', op: 'older_than_days', value: 60 })).toBe('Last activity: nothing newer than 60 days ago');
    expect(describeFieldFilter({ field: 'created', op: 'within_days', value: 1 })).toBe('Created: in the last 1 day');
    expect(describeFieldFilter({ field: 'due', op: 'lt', value: '2026-11-01' })).toBe('Due date before 2026-11-01');
    expect(describeFieldFilter({ field: 'priority', op: 'gte', value: 3 })).toBe('Priority 3 or above');
    expect(describeFieldFilter({ field: 'attr:region', op: 'in', value: ['emea', 'apac'], include_missing: true }, () => 'Region')).toBe('Region is emea, apac or not set');
  });
});

function node(id: string, overrides: Partial<ConstellationNode>): ConstellationNode {
  return {
    id, entityType: 'agent_task', displayName: id, waitingOnUser: false, priorityNum: null, severityNum: null, effortNum: null, dueAt: null,
    summary: '', degree: 0, ring: 2, radius: 14, tone: 'default', form: 'orb', isFinished: false, x: 0, y: 0, x3d: 0, y3d: 0, z3d: 0,
    isFocal: false, isVirtualHub: false, attributes: {}, ...overrides,
  } as unknown as ConstellationNode;
}

describe('render rules with field_matches', () => {
  it('styles only the items whose fields match', () => {
    const stale = node('stale', { lastActivityMs: Date.now() - 90 * DAY });
    const fresh = node('fresh', { lastActivityMs: Date.now() - 2 * DAY });
    const legend = evaluateRenderRules([stale, fresh], [] as ConstellationEdge[], null, [
      { id: 'quiet', label: 'Quiet for two months', when: { field_matches: [{ field: 'activity', op: 'older_than_days', value: 60 }] }, style: { opacity: 0.4 } },
    ]);
    expect(stale.renderStyle?.opacity).toBe(0.4);
    expect(fresh.renderStyle?.opacity ?? 1).toBe(1);
    expect(legend.map((item) => item.label)).toEqual(['Quiet for two months']);
  });
});
