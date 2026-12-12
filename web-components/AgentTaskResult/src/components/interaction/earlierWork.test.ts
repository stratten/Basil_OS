import { describe, expect, it } from 'vitest';
import type { ThinkingSegment } from '../../types';
import { earlierWorkCounts, summarizeEarlierWork } from './earlierWork';
import type { UserInteraction, UserInteractionKind, UserInteractionStatus } from './userInteractions';

let nextId = 0;
function interaction(kind: UserInteractionKind, status: UserInteractionStatus, extra: Partial<UserInteraction> = {}): UserInteraction {
  nextId += 1;
  return {
    id: `i-${nextId}`,
    entryId: `e-${nextId}`,
    kind,
    status,
    prompt: 'prompt',
    askedAt: '2026-12-01T10:00:00Z',
    responseHidden: false,
    options: [],
    ...extra,
  };
}

const pass = (iteration: number): ThinkingSegment => ({ iteration, text: `Thinking ${iteration}`, isComplete: true });

describe('summarizeEarlierWork', () => {
  it('counts every reasoning pass and each kind of exchange separately', () => {
    const summary = summarizeEarlierWork(
      [pass(1), pass(2), pass(3)],
      [
        interaction('approval', 'approved'),
        interaction('approval', 'approved', { automatic: true, readOnly: true }),
        interaction('provider_permission', 'approved'),
        interaction('approval', 'denied'),
        interaction('clarification', 'answered'),
        interaction('command_input', 'answered'),
        interaction('credential', 'approved'),
        interaction('guidance', 'resolved'),
        interaction('pause', 'resolved'),
      ],
    );

    expect(summary).toEqual({
      reasoningPasses: 3,
      commandsApproved: 3,
      commandsDeclined: 1,
      inputsSubmitted: 3,
      notesSent: 1,
      otherEvents: 1,
    });
  });

  it('counts a request nobody answered as another event, never as a submitted input or an approved command', () => {
    const summary = summarizeEarlierWork([], [
      interaction('approval', 'timed_out'),
      interaction('approval', 'canceled'),
      interaction('clarification', 'dismissed'),
      interaction('command_input', 'canceled'),
      interaction('clarification', 'unrecorded'),
      interaction('connection_lost', 'resolved'),
    ]);

    expect(summary).toMatchObject({ commandsApproved: 0, commandsDeclined: 0, inputsSubmitted: 0, otherEvents: 6 });
  });

  it('is all zeros for a turn with nothing to fold', () => {
    expect(summarizeEarlierWork([], [])).toEqual({
      reasoningPasses: 0,
      commandsApproved: 0,
      commandsDeclined: 0,
      inputsSubmitted: 0,
      notesSent: 0,
      otherEvents: 0,
    });
  });
});

describe('earlierWorkCounts', () => {
  it('lists only the counts that are not zero, in reading order, with singular and plural forms', () => {
    expect(earlierWorkCounts({ reasoningPasses: 1, commandsApproved: 1, commandsDeclined: 0, inputsSubmitted: 1, notesSent: 0, otherEvents: 0 }))
      .toEqual(['1 reasoning pass', '1 command approved', '1 input submitted']);
    expect(earlierWorkCounts({ reasoningPasses: 12, commandsApproved: 8, commandsDeclined: 2, inputsSubmitted: 3, notesSent: 2, otherEvents: 4 }))
      .toEqual(['12 reasoning passes', '8 commands approved', '2 commands declined', '3 inputs submitted', '2 notes sent', '4 other events']);
  });

  it('is empty when there is nothing to count', () => {
    expect(earlierWorkCounts({ reasoningPasses: 0, commandsApproved: 0, commandsDeclined: 0, inputsSubmitted: 0, notesSent: 0, otherEvents: 0 })).toEqual([]);
  });
});
