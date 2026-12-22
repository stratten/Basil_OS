import { describe, expect, it } from 'vitest';
import type { MeetingActionProposalDTO } from '../bridge/types';
import { isCombinable, isSplittable, MAX_COMBINED_PROPOSALS, suggestedCombinations } from './combinableProposals';

function proposal(id: string, overrides: Partial<MeetingActionProposalDTO> = {}): MeetingActionProposalDTO {
  return {
    id,
    sourceActionItemIndex: null,
    sourceTask: id,
    sourceContext: null,
    sourceTimestamp: null,
    sourceSpeaker: null,
    suggestedAgentTask: id,
    capabilityType: 'todo',
    confidence: 0.9,
    whyBasilCanHelp: '',
    missingInformation: [],
    requiresUserConfirmation: false,
    workspaceSource: 'meeting-1',
    executionStatus: 'proposed',
    submittedAgentTaskId: null,
    todoId: null,
    todoStatus: null,
    lastError: null,
    isEditingDraft: false,
    draftPrompt: id,
    liveAgentStatus: null,
    ...overrides,
  };
}

describe('isCombinable', () => {
  it('accepts an untouched proposal', () => {
    expect(isCombinable(proposal('a'))).toBe(true);
  });

  it.each([
    ['dismissed', { executionStatus: 'dismissed' }],
    ['added to To-Dos', { executionStatus: 'added_to_todos' }],
    ['failed', { executionStatus: 'failed' }],
    ['with a To-Do', { todoId: 'todo-1' }],
    ['with a task', { submittedAgentTaskId: 'task-1' }],
    ['already combined', { combinedIntoId: 'combined-1' }],
    ['a combination', { combinedFromIds: ['x', 'y'] }],
  ] as Array<[string, Partial<MeetingActionProposalDTO>]>)('rejects a proposal that is %s', (_label, overrides) => {
    expect(isCombinable(proposal('a', overrides))).toBe(false);
  });
});

describe('isSplittable', () => {
  it('allows an untouched or failed combination without work attached', () => {
    expect(isSplittable(proposal('c', { combinedFromIds: ['a', 'b'] }))).toBe(true);
    expect(isSplittable(proposal('c', { combinedFromIds: ['a', 'b'], executionStatus: 'failed' }))).toBe(true);
  });

  it('refuses an ordinary proposal and a combination with a To-Do, a task, or a finished status', () => {
    expect(isSplittable(proposal('a'))).toBe(false);
    expect(isSplittable(proposal('c', { combinedFromIds: ['a', 'b'], todoId: 'todo-1' }))).toBe(false);
    expect(isSplittable(proposal('c', { combinedFromIds: ['a', 'b'], submittedAgentTaskId: 'task-1' }))).toBe(false);
    expect(isSplittable(proposal('c', { combinedFromIds: ['a', 'b'], executionStatus: 'dismissed' }))).toBe(false);
  });
});

describe('suggestedCombinations', () => {
  it('groups case-insensitively, ignores lone labels, blanks, and handled proposals', () => {
    const groups = suggestedCombinations([
      proposal('a', { relatedGroupLabel: 'Acme' }),
      proposal('b', { relatedGroupLabel: ' acme ' }),
      proposal('c', { relatedGroupLabel: 'Alone' }),
      proposal('d', { relatedGroupLabel: '  ' }),
      proposal('e', { relatedGroupLabel: 'Beta' }),
      proposal('f', { relatedGroupLabel: 'Beta', executionStatus: 'dismissed' }),
    ]);
    expect(groups).toEqual([{ label: 'Acme', proposalIds: ['a', 'b'] }]);
  });

  it('caps a group at the combination limit', () => {
    const many = Array.from({ length: MAX_COMBINED_PROPOSALS + 3 }, (_, index) => proposal(`p${index}`, { relatedGroupLabel: 'Big' }));
    expect(suggestedCombinations(many)[0].proposalIds).toHaveLength(MAX_COMBINED_PROPOSALS);
  });
});
