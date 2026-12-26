import { describe, expect, it } from 'vitest';
import { describeHighlightStyle, removeUserFilterChip, userFilterChips } from '../userFilterChips';
import { EMPTY_USER_CONTROLS, EMPTY_USER_SCOPE, type HighlightRuleDraft, type UserViewControls } from '../viewFilters';

function draft(overrides: Partial<HighlightRuleDraft> = {}): HighlightRuleDraft {
  return { id: 'h1', condition: 'priority_gte', threshold: 3, ring: 'soft', color: null, fade: false, ...overrides };
}

const FULL: UserViewControls = {
  scope: {
    workStates: ['waiting_user', 'in_progress'],
    waitingOnUserOnly: true,
    decisionPendingOnly: true,
    minPriority: 3,
    minSeverity: 2,
    activeWithinDays: 1,
    keepFinishedOnOpenTasks: false,
    attributeFilters: [],
  },
  highlights: [draft({ color: 'danger', fade: true })],
};

describe('userFilterChips', () => {
  it('has no chips when nothing is on', () => {
    expect(userFilterChips(EMPTY_USER_CONTROLS)).toEqual([]);
  });

  it('describes every filter and highlight in a fixed order', () => {
    expect(userFilterChips(FULL)).toEqual([
      { id: 'workStates', label: 'States: Waiting on you, In progress' },
      { id: 'waitingOnUserOnly', label: 'Only items waiting on you' },
      { id: 'decisionPendingOnly', label: 'Only items with an open decision' },
      { id: 'minPriority', label: 'Priority 3 or above' },
      { id: 'minSeverity', label: 'Severity 2 or above' },
      { id: 'activeWithinDays', label: 'Active in the last day' },
      { id: 'highlight:h1', label: 'Highlight: Priority 3 or above, steady ring, red, faded' },
    ]);
  });

  it('adds a chip for each field choice, between the filters and the highlights, and removes just that one', () => {
    const controls: UserViewControls = {
      scope: {
        ...EMPTY_USER_SCOPE,
        minPriority: 3,
        attributeFilters: [
          { key: 'region', label: 'Region', values: [{ value: 'emea', label: 'EMEA' }], includeMissing: true },
          { key: 'project', label: 'Project', values: [{ value: 'p1', label: 'Apollo' }], includeMissing: false },
        ],
      },
      highlights: [draft()],
    };
    expect(userFilterChips(controls).map((chip) => chip.label)).toEqual([
      'Priority 3 or above',
      'Region: EMEA, No value',
      'Project: Apollo',
      'Highlight: Priority 3 or above, steady ring',
    ]);
    const removed = removeUserFilterChip(controls, 'attr:region');
    expect(removed.scope.attributeFilters.map((item) => item.key)).toEqual(['project']);
    expect(removed.scope.minPriority).toBe(3);
    expect(removeUserFilterChip(controls, 'attr:missing')).toBe(controls);
  });

  it('uses the plural for more than one day', () => {
    const chips = userFilterChips({ scope: { ...EMPTY_USER_SCOPE, activeWithinDays: 7 }, highlights: [] });
    expect(chips[0].label).toBe('Active in the last 7 days');
  });

  it('says so when a highlight styles nothing yet', () => {
    expect(describeHighlightStyle(draft({ ring: 'none' }))).toBe('no style yet');
    expect(describeHighlightStyle(draft({ ring: 'pulse' }))).toBe('pulsing ring');
  });
});

describe('removeUserFilterChip', () => {
  it('removes exactly the filter behind each scope chip and leaves the rest', () => {
    for (const chip of userFilterChips(FULL).filter((candidate) => !candidate.id.startsWith('highlight:'))) {
      const next = removeUserFilterChip(FULL, chip.id);
      const remaining = userFilterChips(next).map((candidate) => candidate.id);
      expect(remaining).not.toContain(chip.id);
      expect(remaining).toHaveLength(userFilterChips(FULL).length - 1);
      expect(next.highlights).toEqual(FULL.highlights);
    }
  });

  it('removes one highlight and keeps the others', () => {
    const controls: UserViewControls = { scope: EMPTY_USER_SCOPE, highlights: [draft({ id: 'a' }), draft({ id: 'b' })] };
    expect(removeUserFilterChip(controls, 'highlight:a').highlights.map((rule) => rule.id)).toEqual(['b']);
  });

  it('does not change the controls it was given', () => {
    const before = JSON.stringify(FULL);
    removeUserFilterChip(FULL, 'minPriority');
    removeUserFilterChip(FULL, 'highlight:h1');
    expect(JSON.stringify(FULL)).toBe(before);
  });

  it('returns the same object for an id that matches nothing', () => {
    expect(removeUserFilterChip(FULL, 'nonsense')).toBe(FULL);
    expect(removeUserFilterChip(FULL, 'highlight:missing')).toBe(FULL);
  });
});
