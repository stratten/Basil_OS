/** Session-only transcript for the Pensieve steering pane: what the user asked, what Basil did with the view, and any work handed to a full agent. Pure functions so WebSocket and HTTP updates can arrive in either order. */

export type SteeringTurnStatus = 'working' | 'reshaped' | 'answered' | 'handed_off' | 'failed';
export type HandedOffTaskStatus = 'running' | 'awaiting_input' | 'completed' | 'failed' | 'canceled';

export interface SteeringTurn {
  kind: 'turn';
  /** The client-generated agent task id submitted with the prompt. */
  id: string;
  prompt: string;
  status: SteeringTurnStatus;
  progressLabel: string | null;
  reply: string | null;
  handedOff: { agentTaskId: string; status: HandedOffTaskStatus } | null;
}

export interface SteeringNote {
  kind: 'note';
  id: string;
  text: string;
  agentTaskId: string | null;
}

export type DelegationProposalStatus = 'proposed' | 'starting' | 'started' | 'dismissed';

/** Basil's offer to start an agent for work the view cannot do. Nothing runs until the user presses Start. */
export interface SteeringDelegationProposal {
  kind: 'delegation';
  id: string;
  /** The turn whose request produced this offer. */
  turnId: string;
  /** The complete instruction the agent would receive. */
  prompt: string;
  summary: string;
  status: DelegationProposalStatus;
}

export type ReplyDraftStatus = 'drafted' | 'sent' | 'dismissed';

/** A reply Basil wrote for the user to read, edit, and send. Nothing is sent until the user presses Send on the card. */
export interface SteeringReplyDraft {
  kind: 'reply_draft';
  id: string;
  turnId: string;
  entityId: string;
  entityType: string;
  displayName: string;
  draftText: string;
  summary: string;
  status: ReplyDraftStatus;
}

export type SteeringTranscriptEntry = SteeringTurn | SteeringNote | SteeringDelegationProposal | SteeringReplyDraft;

export interface SteeringTranscriptState {
  entries: SteeringTranscriptEntry[];
  /** The turn holding the composer while Basil works on it. */
  activeTurnId: string | null;
  /** The turn whose reshaped view is still applied, so Undo and Save act on it. */
  overrideTurnId: string | null;
}

export const MAX_TRANSCRIPT_ENTRIES = 200;
export const CONTEXT_TURN_LIMIT = 4;

const TERMINAL_TASK_STATUSES: ReadonlySet<HandedOffTaskStatus> = new Set<HandedOffTaskStatus>([
  'completed',
  'failed',
  'canceled',
]);

export function createSteeringTranscript(): SteeringTranscriptState {
  return { entries: [], activeTurnId: null, overrideTurnId: null };
}

function capEntries(entries: SteeringTranscriptEntry[]): SteeringTranscriptEntry[] {
  return entries.length > MAX_TRANSCRIPT_ENTRIES ? entries.slice(entries.length - MAX_TRANSCRIPT_ENTRIES) : entries;
}

function updateTurn(
  state: SteeringTranscriptState,
  turnId: string,
  update: (turn: SteeringTurn) => SteeringTurn,
): SteeringTranscriptState {
  let changed = false;
  const entries = state.entries.map((entry) => {
    if (entry.kind !== 'turn' || entry.id !== turnId) return entry;
    const next = update(entry);
    if (next !== entry) changed = true;
    return next;
  });
  return changed ? { ...state, entries } : state;
}

function releaseActiveTurn(state: SteeringTranscriptState, turnId: string): SteeringTranscriptState {
  return state.activeTurnId === turnId ? { ...state, activeTurnId: null } : state;
}

export function startTurn(state: SteeringTranscriptState, turnId: string, prompt: string): SteeringTranscriptState {
  const turn: SteeringTurn = {
    kind: 'turn',
    id: turnId,
    prompt,
    status: 'working',
    progressLabel: null,
    reply: null,
    handedOff: null,
  };
  return { ...state, entries: capEntries([...state.entries, turn]), activeTurnId: turnId };
}

export function setTurnProgress(state: SteeringTranscriptState, turnId: string, label: string): SteeringTranscriptState {
  return updateTurn(state, turnId, (turn) =>
    turn.status === 'working' && turn.progressLabel !== label ? { ...turn, progressLabel: label } : turn,
  );
}

/** The run left read-only steering and continues as a visible agent task, so the composer is released while it works. A reshaped turn keeps its view outcome; any other outcome yields to the agent's status. */
export function markTurnHandedOff(
  state: SteeringTranscriptState,
  turnId: string,
  agentTaskId: string,
): SteeringTranscriptState {
  const next = updateTurn(state, turnId, (turn) => {
    if (turn.handedOff) return turn;
    return {
      ...turn,
      status: turn.status === 'reshaped' ? 'reshaped' : 'handed_off',
      progressLabel: null,
      handedOff: { agentTaskId, status: 'running' },
    };
  });
  return releaseActiveTurn(next, turnId);
}

/** Matches a task event to the turn that submitted it, whether or not that turn still holds the composer. */
export function findTurnIdForTask(
  state: SteeringTranscriptState,
  agentTaskId: string,
  rootTaskId: string,
): string | null {
  for (const entry of state.entries) {
    if (entry.kind !== 'turn') continue;
    if ((agentTaskId && entry.id === agentTaskId) || (rootTaskId && entry.id === rootTaskId)) return entry.id;
  }
  return null;
}

export function completeTurnReshaped(state: SteeringTranscriptState, turnId: string, reply: string): SteeringTranscriptState {
  const next = updateTurn(state, turnId, (turn) =>
    turn.status === 'reshaped' && turn.reply === reply ? turn : { ...turn, status: 'reshaped', progressLabel: null, reply },
  );
  const released = releaseActiveTurn(next, turnId);
  return released.overrideTurnId === turnId ? released : { ...released, overrideTurnId: turnId };
}

/** Records Basil's reply. A reshaped or failed turn keeps its outcome, and an existing reply is never overwritten. */
export function completeTurnAnswered(
  state: SteeringTranscriptState,
  turnId: string,
  reply: string | null,
): SteeringTranscriptState {
  const next = updateTurn(state, turnId, (turn) => {
    if (turn.status === 'reshaped' || turn.status === 'failed') return turn;
    const nextReply = turn.reply ?? reply;
    const nextStatus: SteeringTurnStatus = turn.handedOff ? 'handed_off' : 'answered';
    if (turn.status === nextStatus && turn.reply === nextReply && turn.progressLabel === null) return turn;
    return { ...turn, status: nextStatus, progressLabel: null, reply: nextReply };
  });
  return releaseActiveTurn(next, turnId);
}

/** A handed-off turn keeps its agent status as the authority, so a late transport error does not mask a running agent. */
export function failTurn(state: SteeringTranscriptState, turnId: string, message: string): SteeringTranscriptState {
  const next = updateTurn(state, turnId, (turn) =>
    turn.status === 'reshaped' || turn.handedOff ? turn : { ...turn, status: 'failed', progressLabel: null, reply: message },
  );
  return releaseActiveTurn(next, turnId);
}

/** Late progress events never revive a finished agent; only a follow-up run on the same chain does. */
export function setHandedOffTaskStatus(
  state: SteeringTranscriptState,
  agentTaskId: string,
  status: HandedOffTaskStatus,
  reply: string | null = null,
  allowRestart = false,
): SteeringTranscriptState {
  let changed = false;
  const entries = state.entries.map((entry) => {
    if (entry.kind !== 'turn' || !entry.handedOff || entry.handedOff.agentTaskId !== agentTaskId) return entry;
    const current = entry.handedOff.status;
    if (status === 'running' && TERMINAL_TASK_STATUSES.has(current) && !allowRestart) return entry;
    const nextReply = entry.reply ?? reply;
    if (current === status && nextReply === entry.reply) return entry;
    changed = true;
    return { ...entry, reply: nextReply, handedOff: { agentTaskId, status } };
  });
  return changed ? { ...state, entries } : state;
}

export function findHandedOffTaskId(
  state: SteeringTranscriptState,
  agentTaskId: string,
  rootTaskId: string,
): string | null {
  for (const entry of state.entries) {
    if (entry.kind !== 'turn' || !entry.handedOff) continue;
    const tracked = entry.handedOff.agentTaskId;
    if ((agentTaskId && tracked === agentTaskId) || (rootTaskId && tracked === rootTaskId)) return tracked;
  }
  return null;
}

export function findLatestTurnId(state: SteeringTranscriptState): string | null {
  for (let i = state.entries.length - 1; i >= 0; i -= 1) {
    const entry = state.entries[i];
    if (entry.kind === 'turn') return entry.id;
  }
  return null;
}

export function clearOverrideTurn(state: SteeringTranscriptState): SteeringTranscriptState {
  return state.overrideTurnId === null ? state : { ...state, overrideTurnId: null };
}

export function appendNote(
  state: SteeringTranscriptState,
  noteId: string,
  text: string,
  agentTaskId: string | null = null,
): SteeringTranscriptState {
  const note: SteeringNote = { kind: 'note', id: noteId, text, agentTaskId };
  return { ...state, entries: capEntries([...state.entries, note]) };
}

/** Prior exchanges passed back to the steering model as conversational context. */
export function recentTurnsForContext(state: SteeringTranscriptState): Array<{ prompt: string; reply: string }> {
  const turns: Array<{ prompt: string; reply: string }> = [];
  for (const entry of state.entries) {
    if (entry.kind !== 'turn' || !entry.reply) continue;
    if (entry.status === 'reshaped' || entry.status === 'answered' || entry.status === 'handed_off') {
      turns.push({ prompt: entry.prompt, reply: entry.reply });
    }
  }
  return turns.slice(-CONTEXT_TURN_LIMIT);
}

export function appendDelegationProposal(
  state: SteeringTranscriptState,
  proposalId: string,
  turnId: string,
  prompt: string,
  summary: string,
): SteeringTranscriptState {
  if (state.entries.some((entry) => entry.kind === 'delegation' && entry.id === proposalId)) return state;
  const proposal: SteeringDelegationProposal = { kind: 'delegation', id: proposalId, turnId, prompt, summary, status: 'proposed' };
  return { ...state, entries: capEntries([...state.entries, proposal]) };
}

export function setDelegationProposalStatus(
  state: SteeringTranscriptState,
  proposalId: string,
  status: DelegationProposalStatus,
): SteeringTranscriptState {
  let changed = false;
  const entries = state.entries.map((entry) => {
    if (entry.kind !== 'delegation' || entry.id !== proposalId || entry.status === status) return entry;
    changed = true;
    return { ...entry, status };
  });
  return changed ? { ...state, entries } : state;
}

export function findDelegationProposal(state: SteeringTranscriptState, proposalId: string): SteeringDelegationProposal | null {
  for (const entry of state.entries) {
    if (entry.kind === 'delegation' && entry.id === proposalId) return entry;
  }
  return null;
}

export function appendReplyDraft(
  state: SteeringTranscriptState,
  draftId: string,
  turnId: string,
  draft: Pick<SteeringReplyDraft, 'entityId' | 'entityType' | 'displayName' | 'draftText' | 'summary'>,
): SteeringTranscriptState {
  if (state.entries.some((entry) => entry.kind === 'reply_draft' && entry.id === draftId)) return state;
  const entry: SteeringReplyDraft = { kind: 'reply_draft', id: draftId, turnId, ...draft, status: 'drafted' };
  return { ...state, entries: capEntries([...state.entries, entry]) };
}

export function setReplyDraftStatus(
  state: SteeringTranscriptState,
  draftId: string,
  status: ReplyDraftStatus,
): SteeringTranscriptState {
  let changed = false;
  const entries = state.entries.map((entry) => {
    if (entry.kind !== 'reply_draft' || entry.id !== draftId || entry.status === status) return entry;
    changed = true;
    return { ...entry, status };
  });
  return changed ? { ...state, entries } : state;
}
