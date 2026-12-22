import { describe, expect, it } from 'vitest';
import {
  MAX_TRANSCRIPT_ENTRIES,
  appendDelegationProposal,
  appendNote,
  appendReplyDraft,
  clearOverrideTurn,
  completeTurnAnswered,
  completeTurnReshaped,
  createSteeringTranscript,
  failTurn,
  findDelegationProposal,
  findHandedOffTaskId,
  findLatestTurnId,
  findTurnIdForTask,
  markTurnHandedOff,
  recentTurnsForContext,
  setDelegationProposalStatus,
  setHandedOffTaskStatus,
  setReplyDraftStatus,
  setTurnProgress,
  startTurn,
  type SteeringTurn,
} from '../pensieveSteeringTranscript';

function turnAt(state: ReturnType<typeof createSteeringTranscript>, index: number): SteeringTurn {
  const entry = state.entries[index];
  if (entry.kind !== 'turn') throw new Error('expected a turn');
  return entry;
}

describe('pensieveSteeringTranscript', () => {
  it('starts a working turn that holds the composer and accepts progress only while working', () => {
    let state = startTurn(createSteeringTranscript(), 't1', 'focus on Miriam');
    expect(state.activeTurnId).toBe('t1');
    state = setTurnProgress(state, 't1', 'Querying work ledger...');
    expect(turnAt(state, 0).progressLabel).toBe('Querying work ledger...');
    expect(setTurnProgress(state, 't1', 'Querying work ledger...')).toBe(state);
    state = completeTurnAnswered(state, 't1', 'Miriam has three open items.');
    expect(state.activeTurnId).toBeNull();
    expect(setTurnProgress(state, 't1', 'late progress')).toBe(state);
  });

  it('marks a reshaped turn as the override and never downgrades it to answered', () => {
    let state = startTurn(createSteeringTranscript(), 't1', 'only open items');
    state = completeTurnReshaped(state, 't1', 'Filtered to open items.');
    expect(state.overrideTurnId).toBe('t1');
    expect(state.activeTurnId).toBeNull();
    state = completeTurnAnswered(state, 't1', 'Done');
    expect(turnAt(state, 0).status).toBe('reshaped');
    expect(turnAt(state, 0).reply).toBe('Filtered to open items.');
    state = clearOverrideTurn(state);
    expect(state.overrideTurnId).toBeNull();
    expect(clearOverrideTurn(state)).toBe(state);
  });

  it('keeps the first reply when the HTTP response and the result event both arrive', () => {
    let state = startTurn(createSteeringTranscript(), 't1', 'what is overdue?');
    state = completeTurnAnswered(state, 't1', 'Two items are overdue.');
    state = completeTurnAnswered(state, 't1', 'Finished.');
    expect(turnAt(state, 0).reply).toBe('Two items are overdue.');
  });

  it('hands a turn off to the agent, releases the composer, and ignores later failures', () => {
    let state = startTurn(createSteeringTranscript(), 't1', 'start an agent for overdue work');
    state = markTurnHandedOff(state, 't1', 't1');
    expect(state.activeTurnId).toBeNull();
    expect(turnAt(state, 0).status).toBe('handed_off');
    expect(turnAt(state, 0).handedOff).toEqual({ agentTaskId: 't1', status: 'running' });
    expect(markTurnHandedOff(state, 't1', 't1')).toBe(state);
    expect(failTurn(state, 't1', 'Network error')).toBe(state);
    state = completeTurnAnswered(state, 't1', 'Started an agent.');
    expect(turnAt(state, 0).status).toBe('handed_off');
    expect(turnAt(state, 0).reply).toBe('Started an agent.');
  });

  it('turns an answered or failed turn into a handed-off turn when the promotion arrives late', () => {
    let state = startTurn(createSteeringTranscript(), 't1', 'archive stale items');
    state = completeTurnAnswered(state, 't1', 'Working on it.');
    state = markTurnHandedOff(state, 't1', 't1');
    expect(turnAt(state, 0).status).toBe('handed_off');
    let failed = startTurn(createSteeringTranscript(), 't2', 'archive stale items');
    failed = failTurn(failed, 't2', 'Timed out');
    failed = markTurnHandedOff(failed, 't2', 't2');
    expect(turnAt(failed, 0).status).toBe('handed_off');
    let reshaped = startTurn(createSteeringTranscript(), 't3', 'focus and start work');
    reshaped = completeTurnReshaped(reshaped, 't3', 'Focused.');
    reshaped = markTurnHandedOff(reshaped, 't3', 't3');
    expect(turnAt(reshaped, 0).status).toBe('reshaped');
    expect(turnAt(reshaped, 0).handedOff?.status).toBe('running');
  });

  it('fails a working turn but leaves a reshaped turn alone', () => {
    let state = startTurn(createSteeringTranscript(), 't1', 'bad request');
    state = failTurn(state, 't1', 'Could not process request.');
    expect(turnAt(state, 0).status).toBe('failed');
    expect(state.activeTurnId).toBeNull();
    let reshaped = startTurn(createSteeringTranscript(), 't2', 'focus');
    reshaped = completeTurnReshaped(reshaped, 't2', 'Focused.');
    expect(failTurn(reshaped, 't2', 'late error')).toBe(reshaped);
  });

  it('tracks handed-off status and does not revive a finished agent on late progress', () => {
    let state = markTurnHandedOff(startTurn(createSteeringTranscript(), 't1', 'do it'), 't1', 't1');
    state = setHandedOffTaskStatus(state, 't1', 'awaiting_input');
    expect(turnAt(state, 0).handedOff?.status).toBe('awaiting_input');
    state = setHandedOffTaskStatus(state, 't1', 'completed', 'Created 3 follow-ups.');
    expect(turnAt(state, 0).handedOff?.status).toBe('completed');
    expect(turnAt(state, 0).reply).toBe('Created 3 follow-ups.');
    expect(setHandedOffTaskStatus(state, 't1', 'running')).toBe(state);
    state = setHandedOffTaskStatus(state, 't1', 'running', null, true);
    expect(turnAt(state, 0).handedOff?.status).toBe('running');
    expect(setHandedOffTaskStatus(state, 'unknown', 'failed')).toBe(state);
  });

  it('finds turns and handed-off tasks by agent id or root id', () => {
    let state = startTurn(createSteeringTranscript(), 't1', 'first');
    state = markTurnHandedOff(state, 't1', 't1');
    state = startTurn(state, 't2', 'second');
    expect(findTurnIdForTask(state, 't2', '')).toBe('t2');
    expect(findTurnIdForTask(state, 'child-task', 't1')).toBe('t1');
    expect(findTurnIdForTask(state, 'other', '')).toBeNull();
    expect(findHandedOffTaskId(state, 'child-task', 't1')).toBe('t1');
    expect(findHandedOffTaskId(state, 't2', '')).toBeNull();
    expect(findLatestTurnId(state)).toBe('t2');
    expect(findLatestTurnId(appendNote(createSteeringTranscript(), 'n1', 'Saved view.'))).toBeNull();
  });

  it('passes only the last four replied turns back as context and skips failures', () => {
    let state = createSteeringTranscript();
    for (let i = 1; i <= 6; i += 1) {
      state = completeTurnAnswered(startTurn(state, `t${i}`, `prompt ${i}`), `t${i}`, `reply ${i}`);
    }
    state = failTurn(startTurn(state, 'bad', 'broken'), 'bad', 'error');
    state = startTurn(state, 'pending', 'still working');
    expect(recentTurnsForContext(state)).toEqual([
      { prompt: 'prompt 3', reply: 'reply 3' },
      { prompt: 'prompt 4', reply: 'reply 4' },
      { prompt: 'prompt 5', reply: 'reply 5' },
      { prompt: 'prompt 6', reply: 'reply 6' },
    ]);
  });

  it('caps the session transcript at the newest entries', () => {
    let state = createSteeringTranscript();
    for (let i = 0; i < MAX_TRANSCRIPT_ENTRIES + 5; i += 1) {
      state = appendNote(state, `n${i}`, `note ${i}`, i === 0 ? 'task-0' : null);
    }
    expect(state.entries).toHaveLength(MAX_TRANSCRIPT_ENTRIES);
    expect(state.entries[0].id).toBe('n5');
    expect(state.entries[state.entries.length - 1].id).toBe(`n${MAX_TRANSCRIPT_ENTRIES + 4}`);
  });

  it('tracks a delegation proposal without letting it count as a turn', () => {
    let state = completeTurnAnswered(startTurn(createSteeringTranscript(), 't1', 'email the team'), 't1', 'I can have an agent do that.');
    state = appendDelegationProposal(state, 'p1', 't1', 'Email the team.', 'Needs an agent.');
    expect(appendDelegationProposal(state, 'p1', 't1', 'Email the team.', 'Needs an agent.')).toBe(state);
    expect(findDelegationProposal(state, 'p1')?.status).toBe('proposed');
    expect(recentTurnsForContext(state)).toEqual([{ prompt: 'email the team', reply: 'I can have an agent do that.' }]);
    expect(findLatestTurnId(state)).toBe('t1');
    state = setDelegationProposalStatus(state, 'p1', 'starting');
    expect(findDelegationProposal(state, 'p1')?.status).toBe('starting');
    expect(setDelegationProposalStatus(state, 'p1', 'starting')).toBe(state);
    expect(setDelegationProposalStatus(state, 'missing', 'dismissed')).toBe(state);
    expect(findDelegationProposal(state, 'missing')).toBeNull();
  });

  it('keeps an assistant-drafted reply as a card until the user sends or dismisses it', () => {
    const draft = { entityId: 'e1', entityType: 'agent_task', displayName: 'Vendor follow-up', draftText: 'Yes, approve it.', summary: 'Approves the invoice.' };
    let state = completeTurnAnswered(startTurn(createSteeringTranscript(), 't1', 'reply to the vendor'), 't1', 'Drafted a reply.');
    state = appendReplyDraft(state, 'd1', 't1', draft);
    expect(appendReplyDraft(state, 'd1', 't1', draft)).toBe(state);
    expect(state.entries[state.entries.length - 1]).toMatchObject({ kind: 'reply_draft', status: 'drafted', draftText: 'Yes, approve it.' });
    expect(recentTurnsForContext(state)).toHaveLength(1);
    state = setReplyDraftStatus(state, 'd1', 'sent');
    expect(state.entries[state.entries.length - 1]).toMatchObject({ status: 'sent' });
    expect(setReplyDraftStatus(state, 'd1', 'sent')).toBe(state);
    expect(setReplyDraftStatus(state, 'missing', 'dismissed')).toBe(state);
  });
});
