import * as api from '../../services/api';
import { agentStore } from '../../store/agentStore';
import { holdNoteForFollowUp, trackSentNote, type NoteForRun } from '../../store/lateNoteStore';
import { addQueuedNote } from '../../store/queuedNotesStore';
import type { DisplayableAgentTask } from '../../types';
import { submitFollowUpTurn } from './submitFollowUpTurn';

/** What the backend answers when the run a note was meant for has already ended. */
const RUN_NOT_WORKING_STATUS = 'run_not_working';

export interface NoteToSend {
  text: string;
  referencePaths: string[];
  /** The conversation the note belongs to (its chain key). */
  rootId: string;
  /** The turn that is, or was last, running. */
  turnTaskId: string;
  /** The reader pressed a button to send this, as with checklist decisions, so a task that ended in failure or was stopped is still continued with it instead of the words being put back in the follow-up box. */
  explicit?: boolean;
  /** The checklist items whose decisions this note carries. Taking the note back returns them to staged. */
  decisionItemIds?: string[];
}

export type NoteOutcome = 'queued' | 'held_for_follow_up';

/**
 * Sends a note to the running turn. A note accepted just as the run ended is watched and becomes a follow-up if it was not read, and a note for a run that had already ended is held and sent as the next follow-up once the task has finished. The note box and the checklist decisions both deliver through here.
 */
export async function sendNoteToRun({ text, referencePaths, rootId, turnTaskId, explicit, decisionItemIds }: NoteToSend): Promise<NoteOutcome> {
  const carriedItemIds = decisionItemIds && decisionItemIds.length > 0 ? [...decisionItemIds] : undefined;
  const response = carriedItemIds
    ? await api.sendRunMessage(turnTaskId, text, referencePaths, carriedItemIds)
    : await api.sendRunMessage(turnTaskId, text, referencePaths);
  const agent = agentStore.getAgent(rootId);
  const noteForRun: NoteForRun = {
    text,
    referencePaths: [...referencePaths],
    modelId: agent?.selectedModelId || agent?.originalModelId || agent?.modelUsed || undefined,
    ...(explicit ? { explicit: true } : {}),
    ...(carriedItemIds ? { decisionItemIds: carriedItemIds } : {}),
  };
  if (response.status === RUN_NOT_WORKING_STATUS) {
    holdNoteForFollowUp(rootId, turnTaskId, noteForRun);
    return 'held_for_follow_up';
  }
  const noteId = response.message_id || `local_${Date.now()}`;
  if (response.message_id) trackSentNote(noteId, rootId, turnTaskId, noteForRun);
  addQueuedNote(turnTaskId, { id: noteId, text, attachmentCount: referencePaths.length });
  return 'queued';
}

export interface DecisionDelivery {
  text: string;
  rootId: string;
  /** The task the checklist window was opened on. */
  agentTaskId: string;
  /** The checklist items whose decisions `text` carries. */
  itemIds?: string[];
  /** The task as it is on screen when it was reopened from history and has no live entry yet. */
  displaySource?: DisplayableAgentTask;
}

export type DecisionOutcome = NoteOutcome | 'follow_up_started';

/** Delivers one message of decisions: as a note when the conversation is live in this window, otherwise as a follow-up turn on the chain. Rejects when the message could not be handed over. */
export async function deliverDecisionMessage({ text, rootId, agentTaskId, itemIds, displaySource }: DecisionDelivery): Promise<DecisionOutcome> {
  if (agentStore.getAgent(rootId)) {
    return sendNoteToRun({ text, referencePaths: [], rootId, turnTaskId: agentStore.getCurrentTurnTaskId(rootId), explicit: true, decisionItemIds: itemIds });
  }
  submitFollowUpTurn({ content: text, displayPromptMarkdown: text, referencePaths: [], rootId, agentTaskId, displaySource });
  return 'follow_up_started';
}
